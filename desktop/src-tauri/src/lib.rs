pub mod ai;
mod api_log;
pub mod providers;
pub mod session;
pub mod settings;
pub use session::SessionManager;
mod analysis;
mod clusters;
mod document;
mod encoding;
mod engine;
mod export;
pub use export::{Bookmark, ExportPlan, ExportRequest, ExportStatus, ReportRequest};
pub use export::{Evidence, EvidenceRequest};
mod archive;
pub mod presets;
pub mod privacy;
pub use privacy::{PrivacyConfig, masked, privacy_config, strip_ansi};
mod compare;
pub mod filter;
mod incident;
mod metrics;
pub use compare::CompareRequest;
pub use metrics::MetricsPlan;
mod live;
mod parse;
mod query;
mod reading;
pub use reading::RawWindow;
mod waterfall;
mod workspace;
use encoding_rs::{Encoding, GB18030, UTF_8, UTF_16BE, UTF_16LE};
use happylog_probe::Control;
pub use parse::{Event, Parser, Rule};
pub use query::Query;
#[cfg(feature = "storage-lab")]
pub use query::lab;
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

#[derive(Default, Clone, Copy, serde::Serialize, serde::Deserialize)]
struct Mark {
    offset: u64,
    line: u64,
}

#[derive(Default)]
struct Progress {
    columns: Option<Arc<query::columnar::FileIndex>>,
    count: usize,
    marks: Vec<Mark>,
    cache: Option<Vec<Event>>,
    deferred: bool,
    span: Option<(u64, u64)>,
    done: bool,
    running: bool,
    error: Option<String>,
}

pub struct Source {
    identity: Option<query::columnar::cache::Identity>,
    managed: Option<archive::Managed>,
    snapshot: Option<live::Snapshot>,
    watermark: (u64, u64, u64),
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
    fn detect_encoding(head: &[u8]) -> &'static Encoding {
        use std::hash::{BuildHasher, RandomState};
        use std::sync::LazyLock;
        static HASH: LazyLock<RandomState> = LazyLock::new(RandomState::new);
        static CACHE: Mutex<Vec<(u64, &'static Encoding)>> = Mutex::new(Vec::new());
        let key = HASH.hash_one(head);
        if let Some((_, encoding)) = CACHE.lock().unwrap().iter().find(|entry| entry.0 == key) {
            return encoding;
        }
        let guess = encoding::detect_legacy(head);
        let mut cache = CACHE.lock().unwrap();
        if cache.len() == 2048 {
            cache.clear();
        }
        cache.push((key, guess));
        guess
    }

    pub fn open(id: u32, path: PathBuf, rule: Rule) -> Result<Self> {
        Self::read(id, path, rule, None, None)
    }
    fn read(
        id: u32,
        path: PathBuf,
        mut rule: Rule,
        managed: Option<archive::Managed>,
        default_zone: Option<&str>,
    ) -> Result<Self> {
        let meta = path.metadata().map_err(|e| e.to_string())?;
        if !meta.is_file() {
            return Err("请打开普通文件".into());
        }
        let mut f = File::open(&path).map_err(|e| e.to_string())?;
        let mut head = vec![0; meta.len().min(65536) as usize];
        let n = f.read(&mut head).map_err(|e| e.to_string())?;
        let (guessed, bom) = Encoding::for_bom(&head[..n]).unwrap_or_else(|| {
            if !rule.encoding.is_empty()
                || std::str::from_utf8(&head[..n])
                    .err()
                    .is_none_or(|error| error.error_len().is_none() && meta.len() > n as u64)
            {
                return (UTF_8, 0);
            }
            (Self::detect_encoding(&head[..n]), 0)
        });
        let encoding = match rule.encoding.as_str() {
            "" => guessed,
            "gb18030" | "gbk" => GB18030,
            "euc-kr" | "euc_kr" | "cp949" => encoding_rs::EUC_KR,
            "big5" => encoding_rs::BIG5,
            "shift_jis" | "shift-jis" | "sjis" => encoding_rs::SHIFT_JIS,
            "windows-1252" | "windows1252" => encoding_rs::WINDOWS_1252,
            "utf8" => UTF_8,
            "utf16le" | "utf-16le" => UTF_16LE,
            "utf16be" | "utf-16be" => UTF_16BE,
            _ => return Err("不支持此编码".into()),
        };
        let logical = managed
            .as_ref()
            .map_or(path.as_path(), |item| Path::new(&item.logical));
        let extension = log_extension(logical);
        let (leading, _) = encoding.decode_without_bom_handling(&head[bom..n]);
        let sample = strip_ansi(&leading);
        if head.starts_with(b"ElfFile\0") || extension == "evtx" {
            rule.format = "evtx".into()
        } else if rule.format.is_empty() && rule.pattern.is_empty() && rule.start.is_empty() {
            rule.format = match extension.as_str() {
                "xml" => "xml".into(),
                "json" if sample.trim_start().starts_with('[') => "array".into(),
                "jsonl" | "ndjson" => "jsonl".into(),
                "csv" | "tsv" => extension,
                _ if sample.trim_start().starts_with("<?xml") => "xml".into(),
                _ => presets::detect(&sample),
            }
        }
        let modified = if managed.is_none() {
            meta.modified().ok()
        } else {
            None
        };
        let mut parser = Parser::new_with_context(rule, default_zone, modified)?;
        parser.header = presets::header(&parser.rule.format, &sample);
        if parser.rule.format != "evtx"
            && encoding != UTF_16LE
            && encoding != UTF_16BE
            && head[..n].contains(&0)
        {
            return Err("检测到二进制内容，请选择文本或 JSONL 文件".into());
        }
        let mut source = Self {
            identity: None,
            id,
            path,
            managed,
            meta: Some(meta),
            snapshot: None,
            watermark: Default::default(),
            document: Default::default(),
            encoding,
            bom: bom as u64,
            parser,
            ctl: Control::default(),
            progress: Mutex::default(),
        };
        source.identity = query::columnar::cache::identify(&source);
        if let Some(progress) = query::columnar::cache::load(&source) {
            source.ctl.bytes.store(source.size(), Relaxed);
            source.progress = Mutex::new(progress);
        }
        Ok(source)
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
    fn current_metadata(&self, meta: &Metadata) -> Result<Metadata> {
        let current = self.path.metadata().map_err(|_| "文件已变化，请重新载入")?;
        #[cfg(unix)]
        let replaced = {
            use std::os::unix::fs::MetadataExt;
            (current.dev(), current.ino()) != (meta.dev(), meta.ino())
        };
        #[cfg(not(unix))]
        let replaced = current.created().ok() != meta.created().ok();
        if replaced || current.len() < meta.len() {
            return Err("文件已变化，请重新载入".into());
        }
        Ok(current)
    }
    fn check(&self) -> Result<()> {
        if let Some(meta) = &self.meta {
            self.current_metadata(meta)?;
        }
        Ok(())
    }
    fn check_exact(&self) -> Result<()> {
        if let Some(meta) = &self.meta {
            let current = self.current_metadata(meta)?;
            if current.len() != meta.len() || current.modified().ok() != meta.modified().ok() {
                return Err("文件已变化，请重新载入".into());
            }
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
        if background && self.byte_lines() {
            return self.walk_lines(start, self.size(), background, |mark, end, raw, bad, _| {
                accept(mark, end, raw, bad)
            });
        }
        self.walk_text(start, background, self.size(), |mark, end, raw, bad, _| {
            accept(mark, end, raw, bad)
        })
    }

    fn byte_lines(&self) -> bool {
        self.encoding == UTF_8
            && self.parser.single_line()
            && self.parser.header.is_empty()
            && self.parser.rule.format != "iis_w3c"
            && self.snapshot.is_none()
    }
    fn walk_lines(
        &self,
        mut mark: Mark,
        until: u64,
        background: bool,
        mut accept: impl FnMut(Mark, u64, &str, bool, u64) -> bool,
    ) -> Result<()> {
        let mut file = File::open(&self.path).map_err(|error| error.to_string())?;
        let mut buffer = vec![0; LIMIT.min(until - mark.offset) as usize];
        while mark.offset < until {
            if background && self.ctl.cancel.load(Relaxed) {
                return Ok(());
            }
            let size = LIMIT.min(until - mark.offset) as usize;
            file.seek(SeekFrom::Start(mark.offset))
                .and_then(|_| file.read_exact(&mut buffer[..size]))
                .map_err(|error| error.to_string())?;
            let mut cursor = 0;
            let final_chunk = mark.offset + size as u64 == until;
            for end in memchr::memchr_iter(b'\n', &buffer[..size])
                .map(|index| index + 1)
                .chain(final_chunk.then_some(size))
            {
                if cursor == end {
                    break;
                }
                let bytes = &buffer[cursor..end];
                let (raw, bad) = self.encoding.decode_without_bom_handling(bytes);
                if raw.len() > LIMIT as usize {
                    return self.walk_text(mark, background, until, accept);
                }
                let line = raw
                    .strip_suffix("\r\n")
                    .or_else(|| raw.strip_suffix('\n'))
                    .unwrap_or(&raw);
                if !accept(mark, mark.line, line, bad, bytes.len() as u64) {
                    return Ok(());
                }
                mark.line += 1;
                mark.offset += bytes.len() as u64;
                cursor = end;
            }
            if cursor == 0 {
                return self.walk_text(mark, background, until, accept);
            }
        }
        self.check()
    }
    fn walk_text(
        &self,
        start: Mark,
        background: bool,
        until: u64,
        accept: impl FnMut(Mark, u64, &str, bool, u64) -> bool,
    ) -> Result<()> {
        let mut f = File::open(&self.path).map_err(|e| e.to_string())?;
        f.seek(SeekFrom::Start(start.offset))
            .map_err(|e| e.to_string())?;
        let reader = BufReader::with_capacity(128 * 1024, f.take(until - start.offset));
        self.read_text(reader, start, background, until, accept)
    }

    fn read_text(
        &self,
        mut reader: impl BufRead,
        start: Mark,
        background: bool,
        until: u64,
        mut accept: impl FnMut(Mark, u64, &str, bool, u64) -> bool,
    ) -> Result<()> {
        let (mut pos, mut mark) = (start, start);
        let mut data = Vec::new();
        let mut raw = String::new();
        let mut bad = false;
        let wide = self.encoding == UTF_16LE || self.encoding == UTF_16BE;
        let mut truncated = false;
        let mut newline = "";
        while pos.offset < until {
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
            let metadata = if self.parser.rule.format == "iis_w3c" {
                line.starts_with('#') || line.trim().is_empty()
            } else {
                pos.line == 1 && !self.parser.header.is_empty()
            };
            let join = !metadata
                && pos.line > mark.line
                && self.parser.joins(line, &raw)
                && !(mark.line == 1
                    && self
                        .parser
                        .start
                        .as_ref()
                        .is_some_and(|re| !re.is_match(raw.lines().next().unwrap_or(""))));
            if !join && pos.line > mark.line {
                if !accept(mark, pos.line - 1, &raw, bad, pos.offset - mark.offset) {
                    return Ok(());
                }
                mark = pos;
                raw.clear();
                truncated = false;
                bad = false;
            }
            if metadata {
                pos.line += 1;
                pos.offset += data.len() as u64 + skipped;
                mark = pos;
                continue;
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
            accept(mark, pos.line - 1, &raw, bad, pos.offset - mark.offset);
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
        {
            let mut progress = self.progress.lock().unwrap();
            if progress.done || progress.running {
                return;
            }
            progress.running = true;
        }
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
    fn ensure_small_cache(&self) -> Result<()> {
        let progress = self.progress.lock().unwrap();
        if !progress.deferred {
            return Ok(());
        }
        let count = progress.count;
        drop(progress);
        let events = if count == 0 {
            vec![]
        } else {
            self.page(0, count)?
        };
        let mut progress = self.progress.lock().unwrap();
        progress.cache = Some(events);
        progress.deferred = false;
        Ok(())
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
    fn display_path(&self) -> String {
        self.managed.as_ref().map_or_else(
            || self.path.to_string_lossy().into_owned(),
            |item| item.name.clone(),
        )
    }
    fn info(&self) -> Value {
        let current = self
            .meta
            .as_ref()
            .filter(|_| self.managed.is_none())
            .map(|meta| self.current_metadata(meta));
        let metadata = current.as_ref().and_then(|result| result.as_ref().ok());
        let appended = metadata.map_or(0, |meta| meta.len() - self.size());
        let modified = metadata.and_then(|meta| meta.modified().ok());
        let changed = current.is_some_and(|result| result.is_err())
            || appended == 0
                && modified.is_some()
                && modified != self.meta.as_ref().and_then(|meta| meta.modified().ok());
        let p = self.progress.lock().unwrap();
        json!({"id":self.id,"path":self.display_path(),"temporary":self.managed.is_some()||self.snapshot.is_some(),"name":self.managed.as_ref().map_or_else(||self.path.file_name().unwrap_or_default().to_string_lossy().into_owned(),|item|item.name.clone()),
            "modified":modified.and_then(|time|time.duration_since(std::time::UNIX_EPOCH).ok()).map(|duration|duration.as_millis() as u64),"changed":changed,
            "size":self.size(),"read":self.ctl.bytes.load(Relaxed).min(self.size()),"encoding":self.encoding.name(),
            "count":p.count,"running":p.running,"done":p.done,"cancelled":self.ctl.cancel.load(Relaxed),"issue":p.error,
            "rule":self.parser.rule,"effectiveZone":self.parser.effective_zone(),"appended":appended,"cached":p.cache.is_some()||p.deferred})
    }
}

pub struct Library {
    raw_index: Mutex<Option<Arc<reading::Index>>>,
    instance: Arc<()>,
    track_recent: bool,
    default_parse_zone: Option<String>,
    workspace: Option<PathBuf>,
    streams: live::Streams,
    limits: live::Limits,
    base: Option<query::Base>,
    queries: [query::Queries; 6],
    sources: Vec<Arc<Source>>,
    serial: u32,
    warnings: Vec<String>,
    queue: std::sync::mpsc::Sender<(Arc<Source>, bool)>,
}

impl Default for Library {
    fn default() -> Self {
        let (queue, rx) = std::sync::mpsc::channel::<(Arc<Source>, bool)>();
        let rx = Arc::new(Mutex::new(rx));
        let workers = std::thread::available_parallelism()
            .map_or(2, usize::from)
            .clamp(2, 8);
        for _ in 0..workers {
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
            raw_index: Mutex::default(),
            instance: Arc::default(),
            track_recent: std::env::var_os("HAPPYLOG_CONFIG_DIR").is_some(),
            default_parse_zone: None,
            base: None,
            limits: Default::default(),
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
fn strip_rotation(mut path: &Path) -> &Path {
    while let Some(suffix) = path.extension() {
        let bytes = suffix.as_encoded_bytes();
        let digits = bytes.iter().filter(|byte| byte.is_ascii_digit()).count();
        let numeric = digits > 0 && digits == bytes.len();
        let date = digits >= 6
            && bytes
                .iter()
                .all(|byte| byte.is_ascii_digit() || matches!(byte, b'-' | b'_'));
        if !numeric && !date {
            break;
        }
        path = Path::new(path.file_stem().unwrap_or_default());
    }
    path
}

fn log_extension(path: &Path) -> String {
    strip_rotation(path)
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase()
}

fn is_log(path: &Path) -> bool {
    let base = strip_rotation(path);
    if base.extension().is_none() {
        return matches!(
            base.file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .to_ascii_lowercase()
                .as_str(),
            "messages"
                | "syslog"
                | "dmesg"
                | "secure"
                | "cron"
                | "maillog"
                | "kern"
                | "auth"
                | "daemon"
        );
    }
    matches!(
        base.extension()
            .unwrap_or_default()
            .to_string_lossy()
            .to_ascii_lowercase()
            .as_str(),
        "txt"
            | "log"
            | "json"
            | "jsonl"
            | "ndjson"
            | "xml"
            | "evtx"
            | "csv"
            | "tsv"
            | "out"
            | "err"
            | "trc"
    )
}
fn compressed(path: &Path) -> bool {
    matches!(
        log_extension(path).as_str(),
        "gz" | "zst" | "zip" | "tar" | "tgz"
    )
}
#[derive(Default)]
pub struct LogPaths {
    prepared: std::collections::HashMap<PathBuf, Result<Source>>,
    files: Vec<PathBuf>,
    warnings: Vec<String>,
}

impl LogPaths {
    fn prepare(&mut self, rules: &[presets::RuleTemplate], default_zone: Option<&str>) {
        use rayon::prelude::*;
        self.prepared = self
            .files
            .par_iter()
            .filter_map(|path| {
                let canonical = path.canonicalize().ok()?;
                if compressed(&canonical) {
                    return None;
                }
                let rule = presets::matching(rules, &canonical);
                let source = Source::read(0, canonical.clone(), rule, None, default_zone);
                Some((canonical, source))
            })
            .collect();
    }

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
                            if is_log(&child) || compressed(&child) {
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
    pub fn set_default_parse_zone(&mut self, zone: Option<String>) {
        self.default_parse_zone = zone;
    }

    pub fn add(&mut self, paths: Vec<PathBuf>) -> Vec<u32> {
        self.add_scanned(LogPaths::scan(paths))
    }

    pub fn add_scanned(&mut self, mut paths: LogPaths) -> Vec<u32> {
        let templates = presets::list_rule_templates().unwrap_or_else(|error| {
            self.warnings.push(error);
            vec![]
        });
        if paths.files.len() <= 1 {
            return self.add_batch(paths, &templates);
        }
        self.warnings.append(&mut paths.warnings);
        let mut added = Vec::new();
        for files in paths.files.chunks(96) {
            let mut batch = LogPaths {
                files: files.to_vec(),
                ..Default::default()
            };
            batch.prepare(&templates, self.default_parse_zone.as_deref());
            added.extend(self.add_batch(batch, &templates));
        }
        added
    }

    fn add_batch(&mut self, mut paths: LogPaths, templates: &[presets::RuleTemplate]) -> Vec<u32> {
        self.warnings.extend(paths.warnings);
        let mut added = Vec::new();
        let mut recent = vec![];
        for path in paths.files {
            let canonical = match path.canonicalize() {
                Ok(value) => value,
                Err(error) => {
                    self.warnings.push(format!("{} · {error}", path.display()));
                    continue;
                }
            };
            let existing: Vec<_> = self
                .sources
                .iter()
                .filter(|source| {
                    source.path == canonical
                        || source
                            .managed
                            .as_ref()
                            .and_then(|item| item.origin.as_ref())
                            == Some(&canonical)
                })
                .map(|source| source.id)
                .collect();
            if !existing.is_empty() {
                recent.push(path);
                added.extend(existing);
                continue;
            }
            if let Some(prepared) = paths.prepared.remove(&canonical) {
                match prepared {
                    Ok(source) => {
                        added.push(self.register(source));
                        recent.push(path);
                    }
                    Err(error) => self.warnings.push(format!("{} · {error}", path.display())),
                }
                continue;
            }
            let entries = if compressed(&canonical) {
                match archive::expand(&canonical, &mut self.warnings) {
                    Ok(items) => items.into_iter().map(Some).collect(),
                    Err(error) => {
                        self.warnings.push(format!("{} · {error}", path.display()));
                        continue;
                    }
                }
            } else {
                vec![None]
            };
            let before = added.len();
            for item in entries {
                let logical = item
                    .as_ref()
                    .map_or(canonical.as_path(), |entry| Path::new(&entry.logical));
                let rule = presets::matching(templates, logical);
                let origin = item
                    .as_ref()
                    .map_or(canonical.as_path(), |entry| entry.file.path())
                    .to_owned();
                match self.insert(origin, rule, item) {
                    Ok(id) => added.push(id),
                    Err(error) => self.warnings.push(format!("{} · {error}", path.display())),
                }
            }
            if added.len() > before {
                recent.push(path)
            }
        }
        if self.track_recent
            && let Err(error) = settings::remember(&recent, "file")
        {
            self.warnings.push(error)
        }
        added
    }
    fn insert(&mut self, path: PathBuf, rule: Rule, item: Option<archive::Managed>) -> Result<u32> {
        let source = Source::read(0, path, rule, item, self.default_parse_zone.as_deref())?;
        Ok(self.register(source))
    }
    fn register(&mut self, mut source: Source) -> u32 {
        self.serial += 1;
        source.id = self.serial;
        self.sources.push(Arc::new(source));
        self.launch(self.sources.len() - 1);
        self.serial
    }
    pub fn add_paste(&mut self, title: Option<String>, content: String) -> Result<u32> {
        if content.trim().is_empty() {
            return Err("粘贴内容为空".into());
        }
        let item = archive::paste(title, content).map_err(|error| error.to_string())?;
        self.insert(item.file.path().to_owned(), Rule::default(), Some(item))
    }
    pub fn reveal_event(&self, id: u32, line: u64) -> Result<Value> {
        let mut row = self.context_radius(id, line, 0)?[0].take();
        let raw = privacy::sanitize(row["raw"].as_str().unwrap_or_default());
        let mut fields = row["fields"].take();
        if let Some(values) = fields.as_object_mut() {
            for value in values.values_mut() {
                *value = json!(privacy::sanitize(value.as_str().unwrap_or_default()));
            }
        }
        Ok(json!({"raw":raw,"fields":fields}))
    }

    fn launch(&self, index: usize) {
        let item = self.sources[index].clone();
        let cache = item.size() <= 2_000_000 && index < 8;
        let mut progress = item.progress.lock().unwrap();
        if progress.done {
            progress.deferred = cache && progress.count <= 5000;
            return;
        }
        drop(progress);
        self.queue.send((item, cache)).unwrap();
    }

    fn find(&self, id: u32) -> Result<usize> {
        self.sources
            .iter()
            .position(|s| s.id == id)
            .ok_or("来源已关闭".into())
    }
    pub fn preview(&self, id: u32, rule: Rule) -> Result<Value> {
        let source = &self.sources[self.find(id)?];
        Source::read(
            id,
            source.path.clone(),
            rule,
            source.managed.clone(),
            self.default_parse_zone.as_deref(),
        )?
        .preview()
    }
    pub fn update(&mut self, id: u32, action: &str, rule: Option<Rule>) -> Result<()> {
        let n = self.find(id)?;
        if action == "reencode" {
            return self.reencode_follow(id, rule.ok_or("请选择编码")?.encoding);
        }
        if self.sources[n].snapshot.is_some() {
            if action != "remove" {
                return Err("实时读取时请先移除来源，再重新打开".into());
            }
            self.stream_action(id, "detach", None)?;
            if self.streams.len() == 0 {
                self.streams = Default::default();
            }
        }
        let old = &self.sources[n];
        if matches!(action, "remove" | "reload") {
            self.base = None;
            self.raw_index.get_mut().unwrap().take();
        }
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
                query::columnar::cache::clear(old);
                let item = Source::read(
                    id,
                    old.path.clone(),
                    rule.unwrap_or_else(|| old.parser.rule.clone()),
                    old.managed.clone(),
                    self.default_parse_zone.as_deref(),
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
    pub fn source_directory(&self, id: u32) -> Result<PathBuf> {
        let source = &self.sources[self.find(id)?];
        if source.managed.is_some() || (source.snapshot.is_some() && !self.is_file_follow(id)) {
            return Err("临时来源没有可打开的目录".into());
        }
        source
            .path
            .parent()
            .map(Path::to_owned)
            .ok_or_else(|| "找不到来源目录".into())
    }

    pub fn status(&mut self) -> Value {
        self.check_reading_sources();
        json!({"files":self.live_status(),"discovering":self.discovering(),"warnings":std::mem::take(&mut self.warnings)})
    }

    pub fn page(&self, ids: &[u32], start: usize, chronological: bool) -> Result<Value> {
        self.view(ids, start, chronological)
    }

    pub fn view(&self, ids: &[u32], start: usize, chronological: bool) -> Result<Value> {
        self.view_window(ids, start, PAGE, chronological)
    }

    pub fn buffered_view(
        &self,
        ids: &[u32],
        start: usize,
        limit: usize,
        chronological: bool,
        reuse: Option<(u64, u64)>,
    ) -> Result<Value> {
        let epoch = privacy::generation();
        let selected: std::collections::HashSet<_> = ids.iter().copied().collect();
        let mut sources = self
            .sources
            .iter()
            .filter(|source| selected.contains(&source.id));
        let stable = sources.clone().count() == ids.len()
            && sources.all(|source| {
                source.snapshot.is_none()
                    && source.progress.lock().unwrap().done
                    && source.check().is_ok()
            });
        if stable && reuse == Some((0, epoch)) && epoch == privacy::generation() {
            return Ok(json!({"reuse":true}));
        }
        let rows = masked(self.view_window(ids, start, limit, chronological)?);
        if epoch != privacy::generation() {
            return Err("隐私设置已更新，请重新查询".into());
        }
        let mut page = json!({"start":start});
        page["rows"] = rows;
        if stable {
            page["pageEpoch"] = json!([0, epoch]);
        }
        Ok(page)
    }
    pub fn view_window(
        &self,
        ids: &[u32],
        start: usize,
        limit: usize,
        chronological: bool,
    ) -> Result<Value> {
        Self::view_sources(self.selected_sources(ids), start, limit, chronological)
    }

    fn selected_sources(&self, ids: &[u32]) -> Vec<Arc<Source>> {
        let ids: std::collections::HashSet<_> = ids.iter().copied().collect();
        self.sources
            .iter()
            .filter(|s| ids.contains(&s.id))
            .cloned()
            .collect()
    }

    fn view_sources(
        mut sources: Vec<Arc<Source>>,
        start: usize,
        limit: usize,
        chronological: bool,
    ) -> Result<Value> {
        let limit = limit.clamp(1, 512);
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
        if !chronological
            && sources.len() > 1
            && sources.iter().all(|source| source.snapshot.is_some())
        {
            return live::arrival_page(&sources, start, limit);
        }
        if chronological {
            for source in &sources {
                source.ensure_small_cache()?
            }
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
                        .take(limit)
                        .collect::<Vec<_>>()
                ));
            }
        }
        let (mut skip, mut rows) = (start, Vec::new());
        for source in sources {
            let n = source.progress.lock().unwrap().count;
            if skip < n {
                let take = (n - skip).min(limit - rows.len());
                rows.extend(source.page(skip, take)?);
                if rows.len() == limit {
                    break;
                }
            }
            skip = skip.saturating_sub(n);
        }
        Ok(json!(rows))
    }

    pub fn tail_preview(&self, id: u32, limit: usize) -> Result<Value> {
        self.tail_rows(id, limit).map(masked)
    }

    pub fn tail_rows(&self, id: u32, limit: usize) -> Result<Value> {
        let source = &self.sources[self.find(id)?];
        source.check()?;
        let limit = limit.clamp(1, 512);
        let mut start = source.first();
        if let Some(rows) = &source.snapshot {
            start.offset = rows.len().saturating_sub(limit) as u64;
        } else if source.structured() {
            let progress = source.progress.lock().unwrap();
            if progress.done && progress.count > 0 {
                let begin = progress.count.saturating_sub(limit);
                drop(progress);
                return Ok(json!(source.page(begin, limit)?));
            }
        } else if source.size() > 256 * 1024 {
            let mut file = File::open(&source.path).map_err(|e| e.to_string())?;
            let wide = source.encoding == UTF_16LE || source.encoding == UTF_16BE;
            let mut offset = source.size() - 256 * 1024;
            if wide {
                offset -= offset % 2
            }
            file.seek(SeekFrom::Start(offset))
                .map_err(|e| e.to_string())?;
            let mut bytes = Vec::new();
            file.take(source.size() - offset)
                .read_to_end(&mut bytes)
                .map_err(|e| e.to_string())?;
            let skip = if wide {
                let newline = if source.encoding == UTF_16LE {
                    [10, 0]
                } else {
                    [0, 10]
                };
                bytes
                    .chunks_exact(2)
                    .position(|unit| unit == newline)
                    .map(|index| 2 * index + 2)
            } else {
                memchr::memchr(b'\n', &bytes).map(|index| index + 1)
            };
            let Some(skip) = skip else {
                return Ok(json!([]));
            };
            start.offset = offset + skip as u64;
            start.line = 2;
        }
        let mut tail = std::collections::VecDeque::with_capacity(limit);
        source.walk(start, false, |mark, end, raw, bad| {
            if tail.len() == limit {
                tail.pop_front();
            }
            tail.push_back(source.parse(mark, end, &strip_ansi(raw), bad));
            true
        })?;
        Ok(json!(tail))
    }

    pub fn read_raw_slice(
        &self,
        id: u32,
        offset: u64,
        byte_start: u64,
        byte_len: usize,
        reveal: bool,
    ) -> Result<Value> {
        let source = &self.sources[self.find(id)?];
        source.check()?;
        if source.snapshot.is_some()
            || source.structured()
            || offset < source.bom
            || offset >= source.size()
        {
            return Err("无效的静态文本记录".into());
        }
        let cached = source.progress.lock().unwrap().span;
        let total = if let Some((_, length)) = cached.filter(|(pos, _)| *pos == offset) {
            length
        } else {
            let start = {
                let progress = source.progress.lock().unwrap();
                let index = progress.marks.partition_point(|mark| mark.offset <= offset);
                index
                    .checked_sub(1)
                    .map_or_else(|| source.first(), |index| progress.marks[index])
            };
            let mut length = None;
            source.walk_text(start, false, source.size(), |mark, _, _, _, bytes| {
                if mark.offset == offset {
                    length = Some(bytes)
                }
                mark.offset < offset
            })?;
            let length = length.ok_or("记录位置无效")?;
            source.progress.lock().unwrap().span = Some((offset, length));
            length
        };
        let mut start = byte_start.min(total);
        let mut end = start
            .saturating_add(byte_len.clamp(1, 256 * 1024) as u64)
            .min(total);
        let wide = source.encoding == UTF_16LE || source.encoding == UTF_16BE;
        if wide {
            start -= start % 2;
            end = end.next_multiple_of(2).min(total)
        }
        let base = start.saturating_sub(8192);
        let mut file = File::open(&source.path).map_err(|e| e.to_string())?;
        file.seek(SeekFrom::Start(offset + base))
            .map_err(|e| e.to_string())?;
        let mut bytes = vec![0; ((end + 8192).min(total) - base) as usize];
        file.read_exact(&mut bytes).map_err(|e| e.to_string())?;
        let mut left = (start - base) as usize;
        let mut right = (end - base) as usize;
        if source.encoding == UTF_8 {
            let continuation =
                |index: usize| bytes.get(index).is_some_and(|byte| byte & 0xc0 == 0x80);
            while left > 0 && continuation(left) {
                left -= 1
            }
            while continuation(right) {
                right += 1
            }
        }
        let decode = |slice: &[u8]| {
            source
                .encoding
                .decode_without_bom_handling(slice)
                .0
                .into_owned()
        };
        let text = decode(&bytes[left..right]);
        let text = if reveal {
            privacy::sanitize(&text)
        } else {
            privacy::clean_slice(&decode(&bytes[..left]), &text, &decode(&bytes[right..]))
        };
        let next = base + right as u64;
        Ok(json!({"text":text,"next_start":next,"total_bytes":total,"has_more":next<total}))
    }

    pub fn context(&self, id: u32, line: u64) -> Result<Value> {
        self.context_radius(id, line, 3)
    }
    pub fn context_radius(&self, id: u32, line: u64, radius: usize) -> Result<Value> {
        self.filtered_context(id, line, radius, None)
    }

    pub fn filtered_context(
        &self,
        id: u32,
        line: u64,
        radius: usize,
        query: Option<&Query>,
    ) -> Result<Value> {
        self.sources[self.find(id)?].nearby(line, radius, query)
    }
}
impl Source {
    fn nearby(&self, line: u64, radius: usize, query: Option<&Query>) -> Result<Value> {
        let radius = radius.min(100);
        let s = self;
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
        let entries = &rows[n.saturating_sub(radius)..(n + radius + 1).min(rows.len())];
        let mut records = json!(entries);
        if let Some(query) = query {
            let accepts = query.context_filter()?;
            for (event, record) in entries.iter().zip(records.as_array_mut().unwrap()) {
                record["excluded"] = json!(!accepts(event));
            }
        }
        Ok(records)
    }
}
