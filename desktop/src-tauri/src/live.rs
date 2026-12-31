use crate::{Control, LIMIT, Library, Mark, Parser, Progress, Result, Rule, STEP, Source, UTF_8};
use encoding_rs::{Encoding, UTF_16BE, UTF_16LE};
use notify::Watcher;
mod monitor;
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, VecDeque},
    fs::{File, OpenOptions},
    io::{Read, Seek, SeekFrom, Write},
    path::PathBuf,
    sync::{Arc, Mutex, atomic::Ordering::Relaxed},
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

const MAX_BYTES: usize = 16 * 1024 * 1024;
const MAX_ROWS: usize = 50000;
const TICK: Duration = Duration::from_millis(80);

#[derive(Clone)]
pub(crate) struct Row {
    pub(crate) sequence: u64,
    pub line: u64,
    pub end: u64,
    pub raw: String,
    pub malformed: bool,
    received: u64,
}
pub(crate) type Snapshot = Vec<Arc<Row>>;

pub(crate) fn arrival_page(sources: &[Arc<Source>], start: usize, limit: usize) -> Result<Value> {
    let snapshots: Vec<_> = sources
        .iter()
        .map(|source| source.snapshot.as_ref().unwrap())
        .collect();
    let total: usize = snapshots.iter().map(|rows| rows.len()).sum();
    if start >= total {
        return Ok(json!([]));
    }
    let end = (start + limit).min(total);
    let reverse = total - end < start;
    let priority = |row: &Row| {
        if reverse {
            row.sequence
        } else {
            u64::MAX - row.sequence
        }
    };
    let mut heap = std::collections::BinaryHeap::new();
    for (index, rows) in snapshots.iter().enumerate() {
        if !rows.is_empty() {
            let offset = if reverse { rows.len() - 1 } else { 0 };
            heap.push((priority(&rows[offset]), index, offset));
        }
    }
    let mut events = vec![];
    let skip = if reverse { total - end } else { start };
    for rank in 0..skip + end - start {
        let Some((_, index, offset)) = heap.pop() else {
            break;
        };
        let rows = snapshots[index];
        if rank >= skip {
            let row = &rows[offset];
            events.push(sources[index].parse(
                Mark {
                    line: row.line,
                    offset: offset as u64,
                },
                row.end,
                &row.raw,
                row.malformed,
            ));
        }
        let next = if reverse {
            offset.wrapping_sub(1)
        } else {
            offset + 1
        };
        if let Some(row) = rows.get(next) {
            heap.push((priority(row), index, next));
        }
    }
    if reverse {
        events.reverse()
    }
    Ok(json!(events))
}

struct Writer {
    file: File,
    xml: bool,
}
impl Writer {
    fn close(&mut self) -> std::io::Result<()> {
        if self.xml {
            self.file.write_all(b"</Events>\n")?
        }
        self.file.flush()
    }
}

#[derive(Clone, Copy)]
pub(crate) struct Limits {
    rows: usize,
    bytes: usize,
}
impl Default for Limits {
    fn default() -> Self {
        Self {
            rows: MAX_ROWS,
            bytes: MAX_BYTES,
        }
    }
}
#[derive(Default)]
struct Observation {
    started: u64,
    received_at_start: u64,
    evicted_at_start: u64,
    errors: u64,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

#[derive(Default)]
struct Buffer {
    child: Option<ChildGuard>,
    readers: usize,
    encoding: Option<&'static Encoding>,
    half: Option<u8>,
    limits: Limits,
    wake: Option<std::sync::mpsc::SyncSender<()>>,
    hidden_through: Option<u64>,
    observation: Observation,
    recording_only: bool,
    record_prefix: Vec<u8>,
    rows: VecDeque<Arc<Row>>,
    bytes: usize,
    line: u64,
    received: u64,
    evicted: u64,
    revision: u64,
    published: u64,
    visible: u64,
    paused: bool,
    stopped: bool,
    closed: bool,
    ended: bool,
    pending: Vec<u8>,
    oversized: bool,
    break_event: bool,
    backlog: u64,
    rotations: u64,
    warning: String,
    recorder: Option<Writer>,
    recorded: u64,
    record_error: String,
}
struct ChildGuard(std::process::Child);
impl Drop for ChildGuard {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}
impl Streams {
    pub(crate) fn len(&self) -> usize {
        self.0.len()
    }
}
impl Buffer {
    fn observe(&mut self, started: u64) {
        self.hidden_through = Some(self.line);
        self.observation = Observation {
            started,
            received_at_start: self.received,
            evicted_at_start: self.evicted,
            errors: 0,
        };
        self.visible = self.received;
        self.break_event = true;
        self.paused = false;
        self.revision += 1;
        if !self.recording_only {
            self.split_pending();
        }
    }
    fn split_pending(&mut self) {
        if self.recorder.is_some()
            && self.record_prefix.len() + self.pending.len() <= LIMIT as usize
        {
            self.record_prefix.append(&mut self.pending);
        }
        self.pending.clear();
        self.half = None;
        self.oversized = false;
    }
    fn stop_recording(&mut self) {
        self.record_prefix.clear();
        if let Some(mut writer) = self.recorder.take()
            && let Err(error) = writer.close()
        {
            self.record_error = format!("录制未完整写入 · {error}")
        }
    }
    fn ingest(&mut self, input: &[u8], parser: &Parser, eof: bool) {
        if let Some(encoding) = self
            .encoding
            .filter(|encoding| *encoding == UTF_16LE || *encoding == UTF_16BE)
        {
            let newline = if encoding == UTF_16LE {
                [10, 0]
            } else {
                [0, 10]
            };
            for &byte in input {
                if let Some(first) = self.half.take() {
                    if self.pending.len() >= LIMIT as usize {
                        self.oversized = true
                    }
                    if !self.oversized {
                        self.pending.extend([first, byte])
                    }
                    if [first, byte] == newline {
                        self.complete(parser)
                    }
                } else {
                    self.half = Some(byte)
                }
            }
            if eof && let Some(last) = self.half.take() {
                self.pending.push(last)
            }
        } else {
            for part in input.split_inclusive(|byte| *byte == b'\n') {
                if self.pending.len() + part.len() > LIMIT as usize {
                    self.oversized = true
                }
                if !self.oversized {
                    self.pending.extend_from_slice(part)
                }
                if part.ends_with(b"\n") {
                    self.complete(parser)
                }
            }
        }
        if eof && (!self.pending.is_empty() || self.oversized) {
            self.complete(parser)
        }
    }
    fn complete(&mut self, parser: &Parser) {
        let bytes = std::mem::take(&mut self.pending);
        if std::mem::take(&mut self.oversized) {
            self.record_prefix.clear();
            self.warning = format!("第 {} 行超过 1 MiB，已跳过", self.line + 1);
            self.line += 1;
            self.break_event = true;
            return;
        }
        self.push(&bytes, parser)
    }
    fn push(&mut self, bytes: &[u8], parser: &Parser) {
        let (decoded, malformed) = self
            .encoding
            .unwrap_or(UTF_8)
            .decode_without_bom_handling(bytes);
        let text = decoded
            .trim_start_matches('\u{feff}')
            .trim_end_matches(['\n', '\r']);
        if let Some(writer) = &mut self.recorder {
            let prefix = std::mem::take(&mut self.record_prefix);
            let (prefix, _) = self
                .encoding
                .unwrap_or(UTF_8)
                .decode_without_bom_handling(&prefix);
            match writer
                .file
                .write_all(prefix.trim_start_matches('\u{feff}').as_bytes())
                .and_then(|_| writer.file.write_all(text.as_bytes()))
                .and_then(|_| writer.file.write_all(b"\n"))
            {
                Ok(()) => self.recorded += 1,
                Err(error) => {
                    self.record_error =
                        format!("录制已停止，已写入 {} 行 · {error}", self.recorded);
                    self.recorder = None;
                }
            }
        }
        if self.recording_only {
            return;
        }
        self.line += 1;
        self.revision += 1;
        if parser.rule.format == "iis_w3c" && (text.starts_with('#') || text.trim().is_empty()) {
            return;
        }
        let join = !self.break_event
            && parser.rule.format != "xml"
            && parser.continuation(text)
            && self
                .rows
                .back()
                .is_some_and(|last| last.raw.len() + text.len() < LIMIT as usize);
        self.break_event = false;
        if join {
            let last = Arc::make_mut(self.rows.back_mut().unwrap());
            last.raw.push('\n');
            last.raw.push_str(text);
            last.end = self.line;
            last.malformed |= malformed;
            self.bytes += text.len() + 1
        } else {
            self.received += 1;
            if matches!(
                parser
                    .event(0, self.line, self.line, 0, crate::strip_ansi(text).into())
                    .level
                    .as_str(),
                "ERROR" | "FATAL"
            ) {
                self.observation.errors += 1;
            }
            self.bytes += text.len();
            self.rows.push_back(Arc::new(Row {
                sequence: monitor::next_sequence(),
                line: self.line,
                end: self.line,
                raw: text.to_owned(),
                malformed,
                received: now_ms(),
            }));
        }
        self.trim()
    }
    fn trim(&mut self) {
        while self.rows.len() > self.limits.rows || self.bytes > self.limits.bytes {
            let oldest = self.rows.pop_front().unwrap();
            self.bytes -= oldest.raw.len();
            self.evicted += 1;
        }
    }
    fn info(&self) -> Value {
        json!({"fileFollow":self.encoding.is_some(),"screenCleared":self.hidden_through.is_some(),"maxRows":self.limits.rows,"maxBytes":self.limits.bytes,"received":self.received,"revision":self.published,"unseen":self.received.saturating_sub(self.visible),
            "started":self.observation.started,"roundReceived":self.received-self.observation.received_at_start,
            "roundErrors":self.observation.errors,"roundEvicted":self.evicted-self.observation.evicted_at_start,
            "nextLine":self.line+1,"firstLine":self.rows.front().map(|row|row.line),"evicted":self.evicted,"retained":self.rows.len(),"bytes":self.bytes,"paused":self.paused,"stopped":self.stopped,
            "ended":self.ended,"recording":self.recorder.is_some(),"recorded":self.recorded,"recordError":self.record_error,
            "warning":self.warning,"rotations":self.rotations,"backlog":self.backlog,"partial":!self.pending.is_empty()||self.half.is_some(),
            "first":self.rows.front().map(|row|row.received),"last":self.rows.back().map(|row|row.received)})
    }
}

#[derive(Default)]
pub(crate) struct Streams(BTreeMap<u32, Arc<Mutex<Buffer>>>, Option<monitor::Monitor>);
impl Drop for Streams {
    fn drop(&mut self) {
        for buffer in self.0.values() {
            let mut state = buffer.lock().unwrap();
            state.closed = true;
            state.child.take();
            if let Some(tx) = &state.wake {
                let _ = tx.try_send(());
            }
            state.stop_recording()
        }
    }
}

fn same(file: &File, path: &std::path::Path) -> std::io::Result<bool> {
    Ok(same_file::Handle::from_file(file.try_clone()?)? == same_file::Handle::from_path(path)?)
}

fn receive(mut reader: impl Read, buffer: Arc<Mutex<Buffer>>, parser: Parser) {
    let mut bytes = [0u8; 65536];
    loop {
        {
            let state = buffer.lock().unwrap();
            if state.closed {
                return;
            }
            if state.stopped {
                drop(state);
                thread::sleep(TICK);
                continue;
            }
        }
        let result = reader.read(&mut bytes);
        let mut state = buffer.lock().unwrap();
        if state.closed {
            return;
        }
        match result {
            Ok(0) => (),
            Ok(count) => {
                state.ingest(&bytes[..count], &parser, false);
                continue;
            }
            Err(error) => state.warning = format!("输入已中断，缺口数量未知 · {error}"),
        }
        if state.readers > 1 {
            state.readers -= 1;
            return;
        }
        state.ingest(&[], &parser, true);
        state.child.take();
        state.ended = true;
        state.stop_recording();
        return;
    }
}
struct Tail {
    path: PathBuf,
    file: File,
    buffer: Arc<Mutex<Buffer>>,
    parser: Parser,
    record_until: u64,
}
impl Tail {
    fn observe(&mut self, started: u64) -> std::io::Result<()> {
        let mut state = self.buffer.lock().unwrap();
        if state.closed || state.ended {
            return Ok(());
        }
        if matches!(same(&self.file, &self.path), Ok(false)) {
            self.file = File::open(&self.path)?;
            state.rotations += 1;
            state.pending.clear();
            state.half = None;
        }
        let end = self.file.metadata()?.len();
        let position = self.file.stream_position()?;
        state.recording_only = state.recorder.is_some() && position < end;
        if state.recording_only {
            self.record_until = end;
        } else {
            self.file.seek(SeekFrom::Start(end))?;
        }
        state.backlog = 0;
        state.observe(started);
        Ok(())
    }
    fn step(&mut self, bytes: &mut [u8]) -> std::io::Result<bool> {
        let Self {
            path,
            file,
            parser,
            buffer,
            record_until,
        } = self;
        let mut position = file.stream_position()?;
        let current = file.metadata()?;
        if current.len() < position {
            file.rewind()?;
            position = 0;
            let mut state = buffer.lock().unwrap();
            state.pending.clear();
            state.half = None;
            state.rotations += 1;
            state.revision += 1;
            state.oversized = false;
            state.break_event = true;
            state.warning = "检测到截断，已从头读取，缺口数量未知".into();
        }
        let capacity = {
            let mut state = buffer.lock().unwrap();
            if state.recording_only && (position >= *record_until || current.len() < *record_until)
            {
                state.recording_only = false;
                state.split_pending();
            }
            if state.recording_only {
                (*record_until - position).min(bytes.len() as u64) as usize
            } else {
                bytes.len()
            }
        };
        let count = file.read(&mut bytes[..capacity])?;
        if count != 0 {
            position += count as u64;
            let mut state = buffer.lock().unwrap();
            state.backlog = current.len().saturating_sub(if state.recording_only {
                *record_until
            } else {
                position
            });
            if !state.closed {
                state.ingest(&bytes[..count], parser, false);
            }
            return Ok(true);
        }
        match same(file, path) {
            Ok(false) => {
                if file.metadata()?.len() > position {
                    return Ok(true);
                }
                if let Ok(replacement) = File::open(path) {
                    let mut state = buffer.lock().unwrap();
                    state.ingest(&[], parser, true);
                    state.break_event = true;
                    state.rotations += 1;
                    state.revision += 1;
                    state.warning = format!("第 {} 行后轮转，旧文件后续写入可能遗漏", state.line);
                    *file = replacement;
                    return Ok(true);
                }
            }
            Err(error) => {
                buffer.lock().unwrap().warning = format!("路径不可用，保留原句柄等待恢复 · {error}")
            }
            Ok(true) => {
                let mut state = buffer.lock().unwrap();
                if state.warning.starts_with("路径不可用") {
                    state.warning.clear();
                }
            }
        }
        Ok(false)
    }
}
impl Source {
    pub(crate) fn snapshot(id: u32, path: PathBuf, parser: Parser, rows: Snapshot) -> Self {
        let marks = rows
            .iter()
            .enumerate()
            .step_by(STEP)
            .map(|(index, row)| Mark {
                line: row.line,
                offset: index as u64,
            })
            .collect();
        let progress = Progress {
            count: rows.len(),
            marks,
            done: true,
            ..Default::default()
        };
        let ctl = Control::default();
        ctl.bytes.store(rows.len() as u64, Relaxed);
        Self {
            identity: None,
            id,
            path,
            managed: None,
            meta: None,
            encoding: UTF_8,
            bom: 0,
            parser,
            ctl,
            progress: Mutex::new(progress),
            document: Default::default(),
            watermark: Default::default(),
            snapshot: Some(rows),
        }
    }
}
impl Library {
    pub fn set_live_limits(&mut self, max_rows: usize, max_bytes: usize) -> Result<Value> {
        self.live_config(Some(max_rows), Some(max_bytes))
    }
    pub fn live_config(
        &mut self,
        max_rows: Option<usize>,
        max_bytes: Option<usize>,
    ) -> Result<Value> {
        let rows = max_rows.unwrap_or(self.limits.rows).clamp(MAX_ROWS, 500000);
        let bytes = max_bytes
            .unwrap_or(self.limits.bytes)
            .clamp(MAX_BYTES, 256 * 1024 * 1024);
        self.limits = Limits { rows, bytes };
        for buffer in self.streams.0.values() {
            let mut state = buffer.lock().unwrap();
            state.limits = self.limits;
            let before = state.evicted;
            state.trim();
            if before != state.evicted {
                state.revision += 1
            }
        }
        Ok(json!({"maxRows":rows,"maxBytes":bytes}))
    }
    pub fn pending_matches(&self, query: crate::Query) -> Result<Value> {
        let condition = query.condition()?;
        let term = if query.regex {
            query.text.clone()
        } else {
            regex::escape(&query.text)
        };
        let pattern = regex::RegexBuilder::new(&term)
            .case_insensitive(!query.sensitive)
            .build()
            .map_err(|error| error.to_string())?;
        let mut count = 0;
        let mut partial = false;
        for id in &query.ids {
            let Some(buffer) = self.streams.0.get(id) else {
                continue;
            };
            let source = &self.sources[self.find(*id)?];
            let state = buffer.lock().unwrap();
            let unseen = (state.received - state.visible) as usize;
            partial |= unseen > state.rows.len();
            let rows: Snapshot = state.rows.iter().rev().take(unseen).cloned().collect();
            drop(state);
            for row in rows {
                let event = source.parse(
                    Mark {
                        offset: 0,
                        line: row.line,
                    },
                    row.end,
                    &row.raw,
                    row.malformed,
                );
                let hit =
                    crate::filter::any_value(&event, &query.field, |value| pattern.is_match(value));
                count += usize::from(query.accepts(&event, hit, &condition));
            }
        }
        Ok(json!({"count":count,"partial":partial}))
    }
    #[cfg(windows)]
    pub fn subscribe(&mut self, channel: String, history: bool) -> Result<u32> {
        if channel.trim().is_empty() || channel.contains('\0') {
            return Err("请填写本机通道名".into());
        }
        let rule = Rule {
            format: "xml".into(),
            ..Default::default()
        };
        let parser = Parser::new_with_context(rule, self.default_parse_zone.as_deref(), None)?;
        let (id, buffer) =
            self.attach(format!("Windows · {channel}").into(), parser.clone(), None)?;
        thread::spawn(move || {
            let result = happylog_probe::events::follow(
                &channel,
                history,
                || {
                    let state = buffer.lock().unwrap();
                    (!state.closed).then_some(!state.stopped)
                },
                |xml| {
                    let mut state = buffer.lock().unwrap();
                    if !state.closed {
                        state.push(xml.as_bytes(), &parser)
                    }
                },
            );
            if let Err(error) = result {
                let mut state = buffer.lock().unwrap();
                state.ended = true;
                state.stop_recording();
                state.warning = if error.kind() == std::io::ErrorKind::PermissionDenied {
                    format!("没有通道读取权限 · {error}")
                } else {
                    format!("订阅或书签恢复失败，缺口数量未知 · {error}")
                };
            }
        });
        Ok(id)
    }
    fn attach(
        &mut self,
        name: PathBuf,
        parser: Parser,
        replace: Option<u32>,
    ) -> Result<(u32, Arc<Mutex<Buffer>>)> {
        let id = replace.unwrap_or_else(|| {
            self.serial += 1;
            self.serial
        });
        let item = Arc::new(Source::snapshot(id, name, parser, vec![]));
        if let Some(id) = replace
            && let Ok(index) = self.find(id)
        {
            self.raw_index.get_mut().unwrap().take();
            self.sources[index].ctl.cancel.store(true, Relaxed);
            self.sources[index] = item;
        } else {
            self.sources.push(item)
        }
        let buffer = Arc::new(Mutex::new(Buffer {
            limits: self.limits,
            observation: Observation {
                started: now_ms(),
                ..Default::default()
            },
            ..Default::default()
        }));
        self.streams.0.insert(id, buffer.clone());
        Ok((id, buffer))
    }
    pub fn pipe_child(
        &mut self,
        name: String,
        rule: Rule,
        child: std::process::Child,
    ) -> Result<u32> {
        let mut guard = ChildGuard(child);
        let stdout = guard.0.stdout.take().ok_or("未连接标准输出")?;
        let stderr = guard.0.stderr.take();
        let parser = Parser::new_with_context(rule, self.default_parse_zone.as_deref(), None)?;
        let (id, buffer) = self.attach(name.into(), parser.clone(), None)?;
        {
            let mut state = buffer.lock().unwrap();
            state.readers = 1 + usize::from(stderr.is_some());
            state.child = Some(guard);
        }
        if let Some(reader) = stderr {
            let errors = parser.clone();
            let stream = buffer.clone();
            thread::spawn(move || receive(reader, stream, errors));
        }
        thread::spawn(move || receive(stdout, buffer, parser));
        Ok(id)
    }
    pub fn pipe(&mut self, reader: impl Read + Send + 'static) -> Result<u32> {
        let parser =
            Parser::new_with_context(Rule::default(), self.default_parse_zone.as_deref(), None)?;
        let (id, buffer) = self.attach("标准输入".into(), parser.clone(), None)?;
        thread::spawn(move || receive(reader, buffer, parser));
        Ok(id)
    }
    pub fn follow(&mut self, id: u32, history: bool) -> Result<()> {
        let source = self.sources[self.find(id)?].clone();
        self.start_follow(&source, history)
    }
    pub(super) fn is_file_follow(&self, id: u32) -> bool {
        self.streams
            .0
            .get(&id)
            .is_some_and(|stream| stream.lock().unwrap().encoding.is_some())
    }
    pub(super) fn reencode_follow(&mut self, id: u32, encoding: String) -> Result<()> {
        {
            let stream = self.streams.0.get(&id).ok_or("实时来源已关闭")?;
            let state = stream.lock().unwrap();
            if state.encoding.is_none() {
                return Err("仅文件跟随支持切换编码".into());
            }
            if state.recorder.is_some() {
                return Err("请先停止录制再切换编码".into());
            }
        }
        let old = &self.sources[self.find(id)?];
        let mut rule = old.parser.rule.clone();
        rule.encoding = encoding;
        let source = Source::read(
            id,
            old.path.clone(),
            rule,
            None,
            self.default_parse_zone.as_deref(),
        )?;
        self.start_follow(&source, true)
    }
    fn start_follow(&mut self, source: &Source, history: bool) -> Result<()> {
        self.follow_copy(source, history, None)
    }
    fn follow_copy(&mut self, source: &Source, history: bool, recent: Option<usize>) -> Result<()> {
        let id = source.id;
        if source.managed.is_some() || source.structured() || source.snapshot.is_some() {
            return Err("文件跟随仅支持文本和 JSONL".into());
        }
        let path = source.path.clone();
        let mut file = File::open(&path).map_err(|error| error.to_string())?;
        if let Some(lines) = recent {
            monitor::seek_recent(&mut file, source.encoding, source.bom, lines)
                .map_err(|error| error.to_string())?;
        } else {
            file.seek(if history {
                SeekFrom::Start(source.bom)
            } else {
                SeekFrom::End(0)
            })
            .map_err(|error| error.to_string())?;
        }
        let mut parser = Parser::new_with_context(
            source.parser.rule.clone(),
            self.default_parse_zone.as_deref(),
            None,
        )?;
        parser.header.clone_from(&source.parser.header);
        let encoding = source.encoding;
        if self.streams.0.contains_key(&id) {
            self.stream_action(id, "detach", None)?;
            self.base = None;
            self.queries
                .iter_mut()
                .for_each(crate::query::Queries::clear);
        }
        let (_, buffer) = self.attach(path.clone(), parser.clone(), Some(id))?;
        buffer.lock().unwrap().encoding = Some(encoding);
        self.streams
            .1
            .get_or_insert_with(Default::default)
            .register(Tail {
                path,
                file,
                buffer,
                parser,
                record_until: 0,
            });
        Ok(())
    }
    pub fn stream_action(&mut self, id: u32, action: &str, output: Option<PathBuf>) -> Result<()> {
        let index = self.find(id)?;
        let stream = self.streams.0.get(&id).ok_or("实时来源已关闭")?.clone();
        let mut state = stream.lock().unwrap();
        if let Some(tx) = &state.wake {
            let _ = tx.try_send(());
        }
        match action {
            "pause" => state.paused = true,
            "resume" => state.paused = false,
            "stop" => {
                state.stopped = true;
                if state.child.take().is_some() {
                    state.closed = true;
                    state.ended = true;
                    state.stop_recording()
                }
            }
            "read" => state.stopped = false,
            "hide" | "show" => {
                state.hidden_through = (action == "hide").then_some(state.line);
                state.break_event = true;
                state.revision += 1;
                state.paused = false;
            }
            "clear" => {
                state.hidden_through = None;
                state.rows.clear();
                state.bytes = 0;
                state.revision += 1;
                state.paused = false;
                self.queries
                    .iter_mut()
                    .for_each(crate::query::Queries::clear);
            }
            "record" => {
                if state.ended || state.recorder.is_some() {
                    return Err("当前状态无法开始录制".into());
                }
                let path = output.ok_or("未选择保存位置")?;
                let mut file = OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&path)
                    .map_err(|error| error.to_string())?;
                if let Some(monitor) = &self.streams.1 {
                    monitor.ignore(&path);
                }
                let xml = self.sources[index].parser.rule.format == "xml";
                if xml {
                    file.write_all(b"<Events>\n")
                        .map_err(|error| error.to_string())?
                }
                state.recorder = Some(Writer { file, xml });
                state.recorded = 0;
                state.record_error.clear()
            }
            "finish" => state.stop_recording(),
            "detach" => {
                state.closed = true;
                state.child.take();
                if let Some(tx) = &state.wake {
                    let _ = tx.try_send(());
                }
                state.stop_recording();
                self.streams.0.remove(&id);
            }
            _ => return Err("未知实时操作".into()),
        }
        Ok(())
    }
    pub(crate) fn live_status(&mut self) -> Vec<Value> {
        self.accept_discovered();
        let mut files = Vec::new();
        for source in &mut self.sources {
            let Some(buffer) = self.streams.0.get(&source.id) else {
                files.push(source.info());
                continue;
            };
            let mut state = buffer.lock().unwrap();
            if !state.paused && state.revision != state.published {
                let rows = state
                    .rows
                    .iter()
                    .filter(|row| row.line > state.hidden_through.unwrap_or(0))
                    .cloned()
                    .collect();
                *source = Arc::new(Source::snapshot(
                    source.id,
                    source.path.clone(),
                    source.parser.clone(),
                    rows,
                ));
                let item = Arc::get_mut(source).unwrap();
                item.watermark = (state.received, state.evicted, state.rotations);
                item.encoding = state.encoding.unwrap_or(UTF_8);
                state.published = state.revision;
                state.visible = state.received;
            }
            let mut info = source.info();
            info["encoding"] = state.encoding.unwrap_or(UTF_8).name().into();
            info["live"] = state.info();
            files.push(info);
        }
        files
    }
}
