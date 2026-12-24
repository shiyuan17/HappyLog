use crate::{Mark, Query, Result, Source};
use memchr::{memchr_iter, memchr2_iter, memmem::Finder};
use std::{
    fs::File,
    io::{BufRead, BufReader, Seek, SeekFrom},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering::Relaxed},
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
                    if mark.offset - start.offset >= crate::LIMIT / 2 {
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
            let mut input = BufReader::with_capacity(
                256 * 1024,
                File::open(&source.path).map_err(|e| e.to_string())?,
            );
            input
                .seek(SeekFrom::Start(start.offset))
                .map_err(|e| e.to_string())?;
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
                    if until - start.offset >= crate::LIMIT / 2 && until < source.size() {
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
    let pool = rayon::ThreadPoolBuilder::new()
        .num_threads(workers)
        .build()?;
    let (senders, receivers): (Vec<_>, Vec<_>) = (0..workers).map(|_| sync_channel(1)).unzip();
    std::thread::scope(|scope| {
        let tasks = &work;
        scope.spawn(move || {
            pool.broadcast(|ctx| {
                let lane = ctx.index();
                let sender = &senders[lane];
                for &block in tasks.iter().skip(lane).step_by(workers) {
                    if cancelled.load(Relaxed) {
                        break;
                    }
                    scan(block, &mut |batch| sender.send(Some(batch)).is_ok());
                    if sender.send(None).is_err() {
                        break;
                    }
                }
            });
        });
        let result = (|| {
            for receiver in receivers.iter().cycle().take(work.len()) {
                while let Some(batch) = receiver.recv().map_err(|_| "扫描已停止")? {
                    write(batch)?;
                }
            }
            Ok(())
        })();
        drop(receivers);
        result
    })
}
