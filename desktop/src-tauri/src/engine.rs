use crate::{Mark, Query, Result, Source};
use memchr::{memchr_iter, memchr2_iter, memmem::Finder};
use std::{
    fs::File,
    io::{BufRead, BufReader, Read, Seek, SeekFrom},
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicUsize, Ordering::Relaxed},
        mpsc::sync_channel,
    },
};

pub(crate) struct Literal<'a> {
    finder: Finder<'a>,
    sensitive: bool,
}

impl<'a> Literal<'a> {
    pub fn new(query: &'a Query) -> Option<Self> {
        (!query.text.is_empty()
            && !query.regex
            && !query.find
            && query.field.is_empty()
            && query.analysis.is_none())
        .then(|| Self {
            finder: Finder::new(query.text.as_bytes()),
            sensitive: query.sensitive,
        })
    }

    pub fn possible(&self, bytes: &[u8]) -> bool {
        let needle = self.finder.needle();
        if self.sensitive {
            return self.finder.find(bytes).is_some();
        }
        if !needle.is_ascii() || !bytes.is_ascii() {
            return true;
        }
        let first = needle[0];
        memchr2_iter(
            first.to_ascii_lowercase(),
            first.to_ascii_uppercase(),
            bytes,
        )
        .any(|index| {
            bytes[index..]
                .get(..needle.len())
                .is_some_and(|part| part.eq_ignore_ascii_case(needle))
        })
    }
}

#[derive(Clone, Copy)]
pub(crate) struct Block {
    pub index: usize,
    pub start: Mark,
    pub until: u64,
}

fn blocks(sources: &[Arc<Source>], cancelled: &AtomicBool) -> Result<Vec<Block>> {
    let mut work = Vec::new();
    for (index, source) in sources.iter().enumerate() {
        let mut start = source.first();
        let splittable = source.size() >= 2 * crate::LIMIT
            && source.snapshot.is_none()
            && source.encoding == crate::UTF_8
            && !source.structured()
            && source.check().is_ok();
        let indexed = if splittable {
            let progress = source.progress.lock().unwrap();
            if progress.done {
                for &mark in &progress.marks {
                    if cancelled.load(Relaxed) {
                        return Err("已取消".into());
                    }
                    if mark.offset - start.offset >= 4 * crate::LIMIT {
                        work.push(Block {
                            index,
                            start,
                            until: mark.offset,
                        });
                        start = mark;
                    }
                }
            }
            progress.done
        } else {
            false
        };
        if splittable && !indexed && source.parser.single_line() {
            let mut input = File::open(&source.path).map_err(|e| e.to_string())?;
            input
                .seek(SeekFrom::Start(start.offset))
                .map_err(|e| e.to_string())?;
            let mut input =
                BufReader::with_capacity(256 * 1024, input.take(source.size() - start.offset));
            let mut pos = start;
            loop {
                if cancelled.load(Relaxed) {
                    return Err("已取消".into());
                }
                let bytes = input.fill_buf().map_err(|e| e.to_string())?;
                if bytes.is_empty() {
                    break;
                }
                for newline in memchr_iter(b'\n', bytes) {
                    pos.line += 1;
                    let until = pos.offset + newline as u64 + 1;
                    if until - start.offset >= 4 * crate::LIMIT && until < source.size() {
                        work.push(Block {
                            index,
                            start,
                            until,
                        });
                        start = Mark {
                            line: pos.line,
                            offset: until,
                        };
                    }
                }
                let len = bytes.len();
                pos.offset += len as u64;
                input.consume(len);
            }
        }
        work.push(Block {
            index,
            start,
            until: u64::MAX,
        });
    }
    Ok(work)
}

pub(crate) fn ordered<T: Send>(
    sources: &[Arc<Source>],
    cancelled: &AtomicBool,
    scan: impl Fn(Block, &mut dyn FnMut(T) -> bool) + Sync + Send,
    mut write: impl FnMut(T) -> crate::query::Fallible<()>,
) -> crate::query::Fallible<()> {
    let work = blocks(sources, cancelled)?;
    let workers = rayon::current_num_threads().min(work.len()).clamp(1, 8);
    if workers == 1 {
        for block in work {
            let mut result = Ok(());
            scan(block, &mut |items| {
                result = write(items);
                result.is_ok()
            });
            result?;
        }
        return Ok(());
    }

    let cursor = AtomicUsize::new(0);
    let progress = (std::sync::Mutex::new(0usize), std::sync::Condvar::new());
    let stopped = AtomicBool::new(false);
    let (send, receive) = sync_channel(workers * 2);
    std::thread::scope(|scope| {
        for _ in 0..workers {
            let send = send.clone();
            let (cursor, progress, stopped, work, scan) =
                (&cursor, &progress, &stopped, &work, &scan);
            scope.spawn(move || {
                loop {
                    let index = cursor.fetch_add(1, Relaxed);
                    let Some(&block) = work.get(index) else { break };
                    let active = || !cancelled.load(Relaxed) && !stopped.load(Relaxed);
                    let wait = |ahead: usize| {
                        let mut next = progress.0.lock().unwrap();
                        while active() && index > *next + ahead {
                            next = progress
                                .1
                                .wait_timeout(next, std::time::Duration::from_millis(10))
                                .unwrap()
                                .0;
                        }
                        active()
                    };
                    if !wait(workers * 2) {
                        break;
                    }
                    let mut batches = 0;
                    scan(block, &mut |batch| {
                        batches += 1;
                        wait(if batches <= 4 { workers * 2 } else { 0 })
                            && send.send((index, Some(batch))).is_ok()
                    });
                    if !active() || send.send((index, None)).is_err() {
                        break;
                    }
                }
            });
        }
        drop(send);
        let result = (|| {
            let mut pending = std::collections::BTreeMap::<usize, Vec<T>>::new();
            let mut completed = std::collections::BTreeSet::new();
            let mut next = 0;
            while next < work.len() {
                let (index, batch) = receive.recv().map_err(|_| "扫描已停止")?;
                if cancelled.load(Relaxed) {
                    return Err("已取消".into());
                }
                if let Some(batch) = batch {
                    if index == next {
                        write(batch)?
                    } else {
                        pending.entry(index).or_default().push(batch)
                    }
                } else {
                    completed.insert(index);
                    while completed.remove(&next) {
                        for batch in pending.remove(&next).unwrap_or_default() {
                            write(batch)?
                        }
                        next += 1;
                        *progress.0.lock().unwrap() = next;
                        progress.1.notify_all();
                        if let Some(batches) = pending.remove(&next) {
                            for batch in batches {
                                write(batch)?
                            }
                        }
                    }
                }
            }
            Ok(())
        })();
        stopped.store(true, Relaxed);
        progress.1.notify_all();
        drop(receive);
        result
    })
}

impl Literal<'_> {
    pub fn scan(
        &self,
        source: &Source,
        block: Block,
        cancel: &AtomicBool,
        mut accept: impl FnMut(Mark, u64, &str, bool) -> bool,
    ) -> Result<()> {
        source.check()?;
        let mut pos = block.start;
        let until = block.until.min(source.size());
        let mut file = File::open(&source.path).map_err(|err| err.to_string())?;
        let mut chunk = vec![0; crate::LIMIT as usize];
        while pos.offset < until && !cancel.load(Relaxed) {
            let size = (until - pos.offset).min(crate::LIMIT) as usize;
            file.seek(SeekFrom::Start(pos.offset))
                .and_then(|_| file.read_exact(&mut chunk[..size]))
                .map_err(|err| err.to_string())?;
            let len = if pos.offset + size as u64 == until {
                size
            } else if let Some(last) = memchr::memrchr(b'\n', &chunk[..size]) {
                last + 1
            } else {
                return source.walk_text(pos, false, until, |mark, end, raw, bad, _| {
                    accept(mark, end, raw, bad)
                });
            };
            let bytes = &chunk[..len];
            let needle = self.finder.needle();
            let exact = self.sensitive || !needle.iter().any(u8::is_ascii_alphabetic);
            let safe = memchr::memchr(b'\x1b', bytes).is_none()
                && !needle.contains(&b'\n')
                && (if self.sensitive {
                    !needle.windows(3).any(|part| part == "�".as_bytes())
                } else {
                    bytes.is_ascii() && needle.is_ascii()
                });
            let mut cursor = 0;
            while cursor < len {
                let tail = &bytes[cursor..];
                let hit = if !safe {
                    Some(0)
                } else if exact {
                    self.finder.find(tail)
                } else {
                    memchr2_iter(
                        needle[0].to_ascii_lowercase(),
                        needle[0].to_ascii_uppercase(),
                        tail,
                    )
                    .find(|&index| {
                        tail[index..]
                            .get(..needle.len())
                            .is_some_and(|part| part.eq_ignore_ascii_case(needle))
                    })
                };
                let Some(hit) = hit else {
                    pos.line += memchr_iter(b'\n', tail).count() as u64;
                    break;
                };
                let start = memchr::memrchr(b'\n', &tail[..hit]).map_or(0, |index| index + 1);
                pos.line += memchr_iter(b'\n', &tail[..start]).count() as u64;
                let end =
                    memchr::memchr(b'\n', &tail[hit..]).map_or(tail.len(), |index| hit + index + 1);
                let (line, bad) = source
                    .encoding
                    .decode_without_bom_handling(&tail[start..end]);
                let raw = line
                    .strip_suffix("\r\n")
                    .or_else(|| line.strip_suffix('\n'))
                    .unwrap_or(&line);
                if !accept(
                    Mark {
                        line: pos.line,
                        offset: pos.offset + (cursor + start) as u64,
                    },
                    pos.line,
                    raw,
                    bad,
                ) {
                    return Ok(());
                }
                pos.line += 1;
                cursor += end;
            }
            pos.offset += len as u64;
        }
        source.check()
    }
}
