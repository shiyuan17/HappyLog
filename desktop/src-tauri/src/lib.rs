mod analysis;
mod clusters;
mod document;
mod export;
pub use export::{ExportPlan, ExportRequest, ExportStatus};
mod privacy;
pub use privacy::masked;
mod filter;
mod live;
mod parse;
mod query;
mod workspace;
use encoding_rs::{Encoding, GB18030, UTF_8, UTF_16BE, UTF_16LE};
use happylog_probe::Control;
use parse::Parser;
pub use parse::{Event, Rule};
pub use query::Query;
use serde_json::{Value, json};
use std::{
    fs::{File, Metadata},
    io::{BufRead, BufReader, Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, atomic::Ordering::Relaxed},
};

const STEP: usize = 256;
const LIMIT: u64 = 1024 * 1024;
const PAGE: usize = 64;
const TRUNCATED: &str = "… [超过 1 MiB，仅显示前缀]";
type Result<T> = std::result::Result<T, String>;

#[derive(Clone, Copy)]
struct Mark {
    offset: u64,
    line: u64,
}

#[derive(Default)]
struct Progress {
    count: usize,
    marks: Vec<Mark>,
    cache: Option<Vec<Event>>,
    done: bool,
    running: bool,
    error: Option<String>,
}

pub struct Source {
    snapshot: Option<live::Snapshot>,
    id: u32,
    path: PathBuf,
    meta: Option<Metadata>,
    document: std::sync::OnceLock<Result<document::Document>>,
    encoding: &'static Encoding,
    bom: u64,
    parser: Parser,
    ctl: Control,
    progress: Mutex<Progress>,
}

impl Source {
    pub fn open(id: u32, path: PathBuf, mut rule: Rule) -> Result<Self> {
        let meta = path.metadata().map_err(|e| e.to_string())?;
        if !meta.is_file() {
            return Err("请打开普通文件".into());
        }
        let mut f = File::open(&path).map_err(|e| e.to_string())?;
        let mut head = [0; 4096];
        let n = f.read(&mut head).map_err(|e| e.to_string())?;
        let (guessed, bom) = Encoding::for_bom(&head[..n]).unwrap_or((UTF_8, 0));
        let extension = path
            .extension()
            .unwrap_or_default()
            .to_string_lossy()
            .to_lowercase();
        if head.starts_with(b"ElfFile\0") || extension == "evtx" {
            rule.format = "evtx".into()
        } else if rule.format.is_empty() {
            let leading = String::from_utf8_lossy(&head[bom..n]);
            if extension == "xml" || leading.trim_start().starts_with("<?xml") {
                rule.format = "xml".into()
            } else if extension == "json" && leading.trim_start().starts_with('[') {
                rule.format = "array".into()
            }
        }
        let parser = Parser::new(rule)?;
        let encoding = match parser.rule.encoding.as_str() {
            "" => guessed,
            "gb18030" => GB18030,
            "utf8" => UTF_8,
            "utf16le" => UTF_16LE,
            "utf16be" => UTF_16BE,
            _ => return Err("不支持此编码".into()),
        };
        if parser.rule.format != "evtx"
            && encoding != UTF_16LE
            && encoding != UTF_16BE
            && head[..n].contains(&0)
        {
            return Err("检测到二进制内容，请选择文本或 JSONL 文件".into());
        }
        Ok(Self {
            id,
            path,
            meta: Some(meta),
            snapshot: None,
            document: Default::default(),
            encoding,
            bom: bom as u64,
            parser,
            ctl: Control::default(),
            progress: Mutex::default(),
        })
    }
    fn size(&self) -> u64 {
        self.meta.as_ref().map_or_else(
            || self.snapshot.as_ref().map_or(0, |rows| rows.len() as u64),
            Metadata::len,
        )
    }
    fn structured(&self) -> bool {
        matches!(self.parser.rule.format.as_str(), "array" | "xml" | "evtx")
    }
    fn check(&self) -> Result<()> {
        let Some(meta) = &self.meta else {
            return Ok(());
        };
        let current = self.path.metadata().map_err(|e| e.to_string())?;
        #[cfg(unix)]
        let replaced = {
            use std::os::unix::fs::MetadataExt;
            (current.dev(), current.ino()) != (meta.dev(), meta.ino())
        };
        #[cfg(not(unix))]
        let replaced = current.created().ok() != meta.created().ok();
        if replaced
            || current.len() != meta.len()
            || current.modified().ok() != meta.modified().ok()
        {
            return Err("文件已变化，请重新载入".into());
        }
        Ok(())
    }
    fn first(&self) -> Mark {
        Mark {
            offset: if self.structured() { 0 } else { self.bom },
            line: 1,
        }
    }

    fn walk(
        &self,
        start: Mark,
        background: bool,
        mut accept: impl FnMut(Mark, u64, &str, bool) -> bool,
    ) -> Result<()> {
        self.check()?;
        if let Some(rows) = &self.snapshot {
            for (index, row) in rows.iter().enumerate().skip(start.offset as usize) {
                if !accept(
                    Mark {
                        offset: index as u64,
                        line: row.line,
                    },
                    row.end,
                    &row.raw,
                    row.malformed,
                ) {
                    break;
                }
            }
            return Ok(());
        }
        if self.structured() {
            let document = self
                .document
                .get_or_init(|| document::Document::build(self))
                .as_ref()
                .map_err(Clone::clone)?;
            return document.walk(self, start, background, accept);
        }
        let mut f = File::open(&self.path).map_err(|e| e.to_string())?;
        f.seek(SeekFrom::Start(start.offset))
            .map_err(|e| e.to_string())?;
        let mut reader = BufReader::with_capacity(128 * 1024, f.take(self.size() - start.offset));
        let (mut pos, mut mark) = (start, start);
        let mut data = Vec::new();
        let mut raw = String::new();
        let mut bad = false;
        let wide = self.encoding == UTF_16LE || self.encoding == UTF_16BE;
        let mut truncated = false;
        let mut newline = "";
        while pos.offset < self.size() {
            if background && self.ctl.cancel.load(Relaxed) {
                return Ok(());
            }
            data.clear();
            let mut skipped = 0u64;
            loop {
                let n = reader
                    .by_ref()
                    .take(LIMIT + 1 - data.len() as u64)
                    .read_until(b'\n', &mut data)
                    .map_err(|e| e.to_string())?;
                if data.len() as u64 > LIMIT {
                    let prefix = 8192;
                    let mut bytes = data.len() as u64;
                    if !wide {
                        if !data.ends_with(b"\n") {
                            bytes += reader
                                .skip_until(b'\n')
                                .map_err(|error| error.to_string())?
                                as u64;
                        }
                    } else {
                        let mut pair = [data[data.len() - 1], 0];
                        reader
                            .read_exact(&mut pair[1..])
                            .map_err(|error| error.to_string())?;
                        bytes += 1;
                        let newline = if self.encoding == UTF_16LE {
                            [10, 0]
                        } else {
                            [0, 10]
                        };
                        while pair != newline && pos.offset + bytes + 2 <= self.size() {
                            reader
                                .read_exact(&mut pair)
                                .map_err(|error| error.to_string())?;
                            bytes += 2;
                        }
                    }
                    skipped = bytes - prefix as u64;
                    data.truncate(prefix);
                    break;
                }
                if n == 0 {
                    return Err("文件在读取时被截断".into());
                }
                if !wide || pos.offset + data.len() as u64 == self.size() {
                    break;
                }
                if data.last() == Some(&10) {
                    if data.len() % 2 == 1 {
                        let mut unit = [0];
                        reader.read_exact(&mut unit).map_err(|e| e.to_string())?;
                        data.push(unit[0]);
                    }
                    let ending = if self.encoding == UTF_16LE {
                        [10, 0]
                    } else {
                        [0, 10]
                    };
                    if data.ends_with(&ending) || pos.offset + data.len() as u64 == self.size() {
                        break;
                    }
                }
            }
            let (decoded, malformed) = self.encoding.decode_without_bom_handling(&data);
            let line = decoded
                .strip_suffix("\r\n")
                .or_else(|| decoded.strip_suffix('\n'))
                .unwrap_or(&decoded);
            let join = pos.line > mark.line
                && self.parser.continuation(line)
                && !(mark.line == 1
                    && self
                        .parser
                        .start
                        .as_ref()
                        .is_some_and(|re| !re.is_match(raw.lines().next().unwrap_or(""))));
            if !join && pos.line > mark.line {
                if !accept(mark, pos.line - 1, &raw, bad) {
                    return Ok(());
                }
                mark = pos;
                raw.clear();
                truncated = false;
                bad = false;
            }
            if !truncated {
                if join {
                    raw.push_str(newline)
                }
                raw.push_str(line);
                if skipped > 0 || raw.len() > LIMIT as usize {
                    let mut boundary = 8192.min(raw.len());
                    while !raw.is_char_boundary(boundary) {
                        boundary -= 1
                    }
                    raw.truncate(boundary);
                    raw.push_str(TRUNCATED);
                    truncated = true;
                    bad = true;
                }
            }
            bad |= malformed;
            newline = if decoded.ends_with("\r\n") {
                "\r\n"
            } else {
                "\n"
            };
            pos.line += 1;
            pos.offset += data.len() as u64 + skipped;
        }
        if pos.line > mark.line {
            accept(mark, pos.line - 1, &raw, bad);
        }
        self.check()
    }

    fn parse(&self, m: Mark, end: u64, raw: &str, bad: bool) -> Event {
        let mut event = self
            .parser
            .event(self.id, m.line, end, m.offset, raw.into());
        if bad && raw.ends_with(TRUNCATED) {
            event.issue = TRUNCATED.into()
        } else if bad {
            event.issue = "解码异常，请检查编码".into()
        }
        event
    }

    pub fn preview(&self) -> Result<Value> {
        let mut events = vec![];
        self.walk(self.first(), false, |m, e, s, b| {
            events.push(self.parse(m, e, s, b));
            events.len() < 12 && e < 200
        })?;
        Ok(json!(events))
    }

    pub fn index(&self, cache: bool) {
        self.progress.lock().unwrap().running = true;
        let mut count = 0;
        let mut small = cache.then(Vec::new);
        let result = self.walk(self.first(), true, |m, e, s, b| {
            if b && s.ends_with(TRUNCATED) {
                self.progress.lock().unwrap().error = Some(format!(
                    "第 {} 行起超过 1 MiB，仅显示前缀，已继续读取",
                    m.line
                ));
            }
            if count % STEP == 0 || count == PAGE {
                let mut p = self.progress.lock().unwrap();
                if count % STEP == 0 {
                    p.marks.push(m)
                }
                p.count = count;
                self.ctl.bytes.store(m.offset, Relaxed);
            }
            if count >= 5000 {
                small = None
            }
            if let Some(list) = &mut small {
                list.push(self.parse(m, e, s, b))
            }
            count += 1;
            true
        });
        let mut p = self.progress.lock().unwrap();
        p.count = count;
        p.running = false;
        if let Err(error) = result {
            p.error = Some(error)
        } else if !self.ctl.cancel.load(Relaxed) {
            self.ctl.bytes.store(self.size(), Relaxed);
            p.done = true;
            p.cache = small;
        }
    }
    fn page(&self, begin: usize, limit: usize) -> Result<Vec<Event>> {
        let block = begin / STEP;
        let start = *self
            .progress
            .lock()
            .unwrap()
            .marks
            .get(block)
            .ok_or("位置未就绪")?;
        let mut row = block * STEP;
        let mut events = Vec::new();
        self.walk(start, false, |m, e, s, b| {
            if row >= begin {
                events.push(self.parse(m, e, s, b));
            }
            row += 1;
            events.len() < limit
        })?;
        Ok(events)
    }
    fn info(&self) -> Value {
        let p = self.progress.lock().unwrap();
        json!({"id":self.id,"path":self.path,"name":self.path.file_name().unwrap_or_default().to_string_lossy(),
            "size":self.size(),"read":self.ctl.bytes.load(Relaxed).min(self.size()),"encoding":self.encoding.name(),
            "count":p.count,"running":p.running,"done":p.done,"cancelled":self.ctl.cancel.load(Relaxed),"issue":p.error,
            "rule":self.parser.rule,"cached":p.cache.is_some()})
    }
}

pub struct Library {
    workspace: Option<PathBuf>,
    streams: live::Streams,
    queries: [query::Queries; 3],
    sources: Vec<Arc<Source>>,
    serial: u32,
    warnings: Vec<String>,
    queue: std::sync::mpsc::Sender<(Arc<Source>, bool)>,
}

impl Default for Library {
    fn default() -> Self {
        let (queue, rx) = std::sync::mpsc::channel::<(Arc<Source>, bool)>();
        let rx = Arc::new(Mutex::new(rx));
        for _ in 0..2 {
            let work = rx.clone();
            std::thread::spawn(move || {
                loop {
                    let task = work.lock().unwrap().recv();
                    let Ok((item, cache)) = task else { break };
                    if !item.ctl.cancel.load(Relaxed) {
                        item.index(cache)
                    }
                }
            });
        }
        Self {
            queries: Default::default(),
            workspace: None,
            streams: Default::default(),
            sources: vec![],
            serial: 0,
            warnings: vec![],
            queue,
        }
    }
}
fn log_extension(path: &Path) -> String {
    let suffix = path.extension().unwrap_or_default().to_string_lossy();
    if !suffix.is_empty() && suffix.bytes().all(|byte| byte.is_ascii_digit()) {
        return Path::new(path.file_stem().unwrap_or_default())
            .extension()
            .unwrap_or_default()
            .to_string_lossy()
            .to_ascii_lowercase();
    }
    suffix.to_ascii_lowercase()
}

#[derive(Default)]
pub struct LogPaths {
    files: Vec<PathBuf>,
    warnings: Vec<String>,
}

impl LogPaths {
    pub fn scan(paths: Vec<PathBuf>) -> Self {
        let mut result = Self::default();
        for path in paths {
            if !path.is_dir() {
                result.files.push(path);
                continue;
            }
            let from = result.files.len();
            let mut pending = vec![path.clone()];
            while let Some(dir) = pending.pop() {
                let entries = match dir.read_dir() {
                    Ok(entries) => entries,
                    Err(error) => {
                        result.warnings.push(format!("{} · {error}", dir.display()));
                        continue;
                    }
                };
                for entry in entries {
                    match entry.and_then(|item| Ok((item.path(), item.file_type()?))) {
                        Ok((child, kind)) if kind.is_dir() => pending.push(child),
                        Ok((child, kind)) if kind.is_file() => {
                            if matches!(
                                log_extension(&child).as_str(),
                                "txt" | "log" | "json" | "jsonl" | "ndjson" | "xml" | "evtx"
                            ) {
                                result.files.push(child);
                            }
                        }
                        Ok(_) => {}
                        Err(error) => result.warnings.push(format!("{} · {error}", dir.display())),
                    }
                }
            }
            if from == result.files.len() {
                result.warnings.push(format!(
                    "{} · 未找到支持的日志文件（含子文件夹）",
                    path.display()
                ));
            }
            result.files[from..].sort();
        }
        result
    }
}

impl Library {
    pub fn add(&mut self, paths: Vec<PathBuf>) -> Vec<u32> {
        self.add_scanned(LogPaths::scan(paths))
    }

    pub fn add_scanned(&mut self, paths: LogPaths) -> Vec<u32> {
        self.warnings.extend(paths.warnings);
        let mut added = Vec::new();
        for path in paths.files {
            let open = || -> Result<PathBuf> { path.canonicalize().map_err(|e| e.to_string()) };
            match open().and_then(|canonical| {
                if let Some(existing) = self.sources.iter().find(|s| s.path == canonical) {
                    return Ok(existing.id);
                }
                self.serial += 1;
                let mut rule = Rule::default();
                if matches!(log_extension(&canonical).as_str(), "jsonl" | "ndjson") {
                    rule.format = "jsonl".into()
                }
                let s = Arc::new(Source::open(self.serial, canonical, rule)?);
                self.sources.push(s);
                self.launch(self.sources.len() - 1);
                Ok(self.serial)
            }) {
                Ok(id) => added.push(id),
                Err(e) => self.warnings.push(format!("{} · {e}", path.display())),
            }
        }
        added
    }

    fn launch(&self, index: usize) {
        let item = self.sources[index].clone();
        let cache = item.size() <= 2_000_000 && index < 8;
        self.queue.send((item, cache)).unwrap();
    }

    fn find(&self, id: u32) -> Result<usize> {
        self.sources
            .iter()
            .position(|s| s.id == id)
            .ok_or("来源已关闭".into())
    }
    pub fn preview(&self, id: u32, rule: Rule) -> Result<Value> {
        Source::open(id, self.sources[self.find(id)?].path.clone(), rule)?.preview()
    }
    pub fn update(&mut self, id: u32, action: &str, rule: Option<Rule>) -> Result<()> {
        let n = self.find(id)?;
        if self.sources[n].snapshot.is_some() {
            if action != "remove" {
                return Err("实时读取时请先移除来源，再重新打开".into());
            }
            self.stream_action(id, "detach", None)?;
        }
        let old = &self.sources[n];
        match action {
            "remove" => {
                for query in &mut self.queries {
                    query.invalidate_source(id);
                }
                old.ctl.cancel.store(true, Relaxed);
                self.sources.remove(n);
            }
            "cancel" => {
                old.ctl.cancel.store(true, Relaxed);
            }
            "reload" => {
                let item = Source::open(
                    id,
                    old.path.clone(),
                    rule.unwrap_or_else(|| old.parser.rule.clone()),
                )?;
                old.ctl.cancel.store(true, Relaxed);
                self.queries.iter_mut().for_each(query::Queries::clear);
                self.sources[n] = Arc::new(item);
                self.launch(n)
            }
            _ => return Err("未知操作".into()),
        }
        Ok(())
    }
    pub fn status(&mut self) -> Value {
        json!({"files":self.live_status(),"warnings":std::mem::take(&mut self.warnings)})
    }

    pub fn view(&self, ids: &[u32], start: usize, chronological: bool) -> Result<Value> {
        let mut sources: Vec<_> = self
            .sources
            .iter()
            .filter(|s| ids.contains(&s.id))
            .cloned()
            .collect();
        let mut unavailable = None;
        sources.retain(|source| {
            if let Err(error) = source.check() {
                let mut progress = source.progress.lock().unwrap();
                progress.error = Some(error.clone());
                progress.done = false;
                progress.count = 0;
                progress.cache = None;
                unavailable = Some(format!("{} · {error}", source.path.display()));
                return false;
            }
            true
        });
        if sources.is_empty()
            && let Some(error) = unavailable
        {
            return Err(error);
        }
        if chronological {
            let locks: Vec<_> = sources.iter().map(|s| s.progress.lock().unwrap()).collect();
            if locks.iter().all(|p| p.cache.is_some()) {
                let mut merged: Vec<_> = locks
                    .iter()
                    .flat_map(|p| p.cache.iter().flatten())
                    .collect();
                merged.sort_by_key(|e| (e.order.is_none(), e.order, e.id, e.offset));
                return Ok(json!(
                    merged
                        .into_iter()
                        .skip(start)
                        .take(PAGE)
                        .collect::<Vec<_>>()
                ));
            }
        }
        let (mut skip, mut rows) = (start, Vec::new());
        for source in sources {
            let n = source.progress.lock().unwrap().count;
            if skip < n {
                let take = (n - skip).min(PAGE - rows.len());
                rows.extend(source.page(skip, take)?);
                if rows.len() == PAGE {
                    break;
                }
            }
            skip = skip.saturating_sub(n);
        }
        Ok(json!(rows))
    }
    pub fn context(&self, id: u32, line: u64) -> Result<Value> {
        self.context_radius(id, line, 3)
    }
    pub fn context_radius(&self, id: u32, line: u64, radius: usize) -> Result<Value> {
        let radius = radius.min(100);
        let s = &self.sources[self.find(id)?];
        let p = s.progress.lock().unwrap();
        let i = p
            .marks
            .partition_point(|m| m.line <= line)
            .saturating_sub(1);
        let start = i * STEP;
        let take = (p.count - start).min(STEP + radius + 1);
        drop(p);
        let rows = s.page(start.saturating_sub(radius), take + start.min(radius))?;
        let n = rows
            .iter()
            .position(|e| e.line == line)
            .ok_or("记录已变化")?;
        Ok(json!(
            &rows[n.saturating_sub(radius)..(n + radius + 1).min(rows.len())]
        ))
    }
}
