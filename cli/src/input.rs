use crate::Args;
use anyhow::{Context, Result, bail};
use std::{
    fs::{self, File},
    io::{self, BufRead, BufReader, Read, Seek, SeekFrom},
    os::unix::fs::MetadataExt,
    path::{Path, PathBuf},
    sync::mpsc::{self, Receiver, SyncSender},
    thread,
    time::Duration,
};

pub const MAX_LINE: usize = 1024 * 1024;
const BLOCK: usize = 64 * 1024;

pub struct Line {
    pub source: usize,
    pub number: u64,
    pub offset: u64,
    pub length: usize,
    pub text: String,
}

pub struct Sources {
    pub names: Vec<String>,
    pub stream: bool,
    pub files: Vec<File>,
    paths: Vec<PathBuf>,
    lines: Option<usize>,
}

fn collect(path: &Path, paths: &mut Vec<PathBuf>) -> Result<()> {
    if path.is_file() {
        paths.push(path.to_owned());
        return Ok(());
    }
    if !path.is_dir() {
        bail!("not a regular file or directory: {}", path.display())
    }
    let mut entries = fs::read_dir(path)?.collect::<io::Result<Vec<_>>>()?;
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        let kind = entry.file_type()?;
        let name = entry.path();
        if kind.is_dir()
            || kind.is_file()
                && name.extension().is_some_and(|ext| {
                    ["log", "txt", "jsonl", "ndjson"]
                        .iter()
                        .any(|suffix| ext.eq_ignore_ascii_case(suffix))
                })
        {
            collect(&name, paths)?
        }
    }
    Ok(())
}

impl Sources {
    pub fn open(args: &Args) -> Result<Self> {
        if args.paths.is_empty() || args.paths == [Path::new("-")] {
            if args.lines.is_some() {
                bail!("use tail -n N before piping into happylog")
            }
            return Ok(Self {
                names: vec!["stdin".into()],
                files: vec![],
                paths: vec![],
                stream: true,
                lines: None,
            });
        }
        let mut paths = Vec::new();
        for path in &args.paths {
            collect(path, &mut paths)?
        }
        if paths.is_empty() {
            bail!("no log files found")
        }
        let names = paths
            .iter()
            .map(|path| path.display().to_string())
            .collect();
        let files = paths
            .iter()
            .map(|path| File::open(path).with_context(|| path.display().to_string()))
            .collect::<Result<_>>()?;
        Ok(Self {
            names,
            paths,
            files,
            stream: args.follow,
            lines: args.lines.or(args.follow.then_some(200)),
        })
    }

    pub fn start(&self) -> Result<Receiver<Result<Line>>> {
        let (sender, receiver) = mpsc::sync_channel(32);
        let lines = self.lines;
        let follow = self.stream;
        let mut readers = Vec::new();
        for (source, path) in self.paths.iter().enumerate() {
            readers.push((source, path.clone(), self.files[source].try_clone()?))
        }
        thread::Builder::new()
            .name("log-input".into())
            .spawn(move || {
                let process = || -> Result<()> {
                    if readers.is_empty() {
                        let mut stdin = io::stdin().lock();
                        let mut cursor = Cursor::default();
                        while cursor.consume(&mut stdin, 0, &sender, false)? {}
                        return Ok(());
                    }
                    for (source, path, file) in readers {
                        if follow {
                            let tx = sender.clone();
                            thread::Builder::new()
                                .name(format!("follow-{source}"))
                                .spawn(move || {
                                    if let Err(error) =
                                        read_file(source, &path, file, lines, true, &tx)
                                    {
                                        let _ =
                                            tx.send(Err(error.context(path.display().to_string())));
                                    }
                                })?;
                        } else {
                            read_file(source, &path, file, lines, false, &sender)
                                .with_context(|| path.display().to_string())?;
                        }
                    }
                    Ok(())
                };
                if let Err(error) = process() {
                    let _ = sender.send(Err(error));
                }
            })?;
        Ok(receiver)
    }
}

fn tail_start(file: &mut File, lines: usize) -> io::Result<u64> {
    let end = file.seek(SeekFrom::End(0))?;
    if lines == 0 {
        return Ok(end);
    }
    let mut pos = end;
    let mut left = lines;
    let mut bytes = [0u8; BLOCK];
    while pos > 0 {
        let size = pos.min(BLOCK as u64) as usize;
        pos -= size as u64;
        file.seek(SeekFrom::Start(pos))?;
        file.read_exact(&mut bytes[..size])?;
        for index in (0..size).rev() {
            let offset = pos + index as u64;
            if bytes[index] == b'\n' && offset + 1 != end {
                left -= 1;
                if left == 0 {
                    return Ok(offset + 1);
                }
            }
        }
    }
    Ok(0)
}

#[derive(Default)]
struct Cursor {
    bytes: Vec<u8>,
    pos: u64,
    start: u64,
    number: u64,
}

impl Cursor {
    fn emit(&mut self, source: usize, tx: &SyncSender<Result<Line>>) -> Result<()> {
        self.number += 1;
        if self.bytes.last() == Some(&b'\r') {
            self.bytes.pop();
        }
        let text = String::from_utf8_lossy(&self.bytes).into_owned();
        tx.send(Ok(Line {
            source,
            number: self.number,
            offset: self.start,
            text,
            length: self.bytes.len(),
        }))
        .map_err(|_| anyhow::anyhow!("reader closed"))?;
        self.bytes.clear();
        self.start = self.pos;
        Ok(())
    }
    fn consume(
        &mut self,
        reader: &mut impl BufRead,
        source: usize,
        tx: &SyncSender<Result<Line>>,
        follow: bool,
    ) -> Result<bool> {
        let chunk = reader.fill_buf()?;
        if chunk.is_empty() {
            if !follow && !self.bytes.is_empty() {
                self.emit(source, tx)?
            }
            return Ok(false);
        }
        let end = chunk.iter().position(|byte| *byte == b'\n');
        let size = end.unwrap_or(chunk.len());
        if self.bytes.len() + size > MAX_LINE {
            bail!("line {} exceeds 1 MiB", self.number + 1)
        }
        self.bytes.extend_from_slice(&chunk[..size]);
        let consumed = size + usize::from(end.is_some());
        self.pos += consumed as u64;
        reader.consume(consumed);
        if end.is_some() {
            self.emit(source, tx)?
        }
        Ok(true)
    }
}

fn read_file(
    source: usize,
    path: &Path,
    mut file: File,
    lines: Option<usize>,
    follow: bool,
    tx: &SyncSender<Result<Line>>,
) -> Result<()> {
    let start = if let Some(count) = lines {
        tail_start(&mut file, count)?
    } else {
        0
    };
    file.seek(SeekFrom::Start(start))?;
    let mut reader = BufReader::with_capacity(BLOCK, file);
    let mut cursor = Cursor {
        start,
        pos: start,
        ..Default::default()
    };
    loop {
        if cursor.consume(&mut reader, source, tx, follow)? {
            continue;
        }
        if !follow {
            return Ok(());
        }
        let current = reader.get_ref().metadata()?;
        if current.len() < cursor.pos {
            reader.rewind()?;
            cursor = Cursor {
                number: cursor.number,
                ..Default::default()
            };
            continue;
        }
        if current.len() > cursor.pos {
            continue;
        }
        match fs::metadata(path) {
            Ok(next) if (current.dev(), current.ino()) != (next.dev(), next.ino()) => {
                match File::open(path) {
                    Ok(new_file) => {
                        if reader.get_ref().metadata()?.len() > cursor.pos {
                            continue;
                        }
                        if !cursor.bytes.is_empty() {
                            cursor.emit(source, tx)?
                        }
                        cursor = Cursor {
                            number: cursor.number,
                            ..Default::default()
                        };
                        reader = BufReader::with_capacity(BLOCK, new_file);
                        continue;
                    }
                    Err(err) if err.kind() == io::ErrorKind::NotFound => (),
                    Err(err) => return Err(err.into()),
                }
            }
            Err(err) if err.kind() != io::ErrorKind::NotFound => return Err(err.into()),
            _ => (),
        }
        thread::sleep(Duration::from_millis(120))
    }
}
