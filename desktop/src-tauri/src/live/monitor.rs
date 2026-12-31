use super::*;
use std::{
    collections::{HashMap, HashSet},
    path::Path,
    sync::{
        atomic::{AtomicBool, AtomicU64},
        mpsc,
    },
    time::Instant,
};

pub(super) fn next_sequence() -> u64 {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    NEXT.fetch_add(1, Relaxed)
}

#[derive(Default)]
struct Inbox {
    restart: Option<(u64, mpsc::Sender<Vec<String>>)>,
    add: Vec<Tail>,
    dirty: HashSet<PathBuf>,
    folders: HashSet<PathBuf>,
    known: HashSet<PathBuf>,
    found: Vec<PathBuf>,
    stopped: bool,
    paused: bool,
}

pub(super) struct Monitor {
    inbox: Arc<Mutex<Inbox>>,
    wake: mpsc::SyncSender<()>,
    closed: Arc<AtomicBool>,
}
impl Drop for Monitor {
    fn drop(&mut self) {
        self.closed.store(true, Relaxed);
        let _ = self.wake.try_send(());
    }
}
impl Default for Monitor {
    fn default() -> Self {
        let inbox = Arc::new(Mutex::new(Inbox::default()));
        let closed = Arc::new(AtomicBool::new(false));
        let (wake, events) = mpsc::sync_channel(1);
        let worker = inbox.clone();
        let done = closed.clone();
        let notify = wake.clone();
        thread::spawn(move || run(worker, done, notify, events));
        Self {
            inbox,
            wake,
            closed,
        }
    }
}
impl Monitor {
    fn restart(&self, started: u64) -> Result<Vec<String>> {
        let (send, receive) = mpsc::channel();
        {
            let mut inbox = self.inbox.lock().unwrap();
            inbox.paused = false;
            inbox.restart = Some((started, send));
        }
        let _ = self.wake.try_send(());
        receive
            .recv_timeout(Duration::from_secs(5))
            .map_err(|_| "读取线程未及时确认清屏，请检查监控状态".to_string())
    }
    pub(super) fn register(&self, tail: Tail) {
        tail.buffer.lock().unwrap().wake = Some(self.wake.clone());
        let mut inbox = self.inbox.lock().unwrap();
        inbox.known.insert(tail.path.clone());
        inbox.add.push(tail);
        let _ = self.wake.try_send(());
    }
    pub(super) fn ignore(&self, path: &Path) {
        if let Ok(path) = path.canonicalize() {
            let mut inbox = self.inbox.lock().unwrap();
            inbox.found.retain(|item| *item != path);
            inbox.known.insert(path);
        }
    }
}

fn log_files(folder: &Path) -> std::io::Result<Vec<PathBuf>> {
    Ok(folder
        .read_dir()?
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            let ext = path.extension()?.to_str()?.to_ascii_lowercase();
            (matches!(ext.as_str(), "log" | "txt" | "jsonl" | "ndjson")
                && entry.file_type().ok()?.is_file())
            .then_some(path)
        })
        .collect())
}

fn discover(inbox: &Mutex<Inbox>, folder: &Path) {
    if let Ok(paths) = log_files(folder) {
        let mut pending = inbox.lock().unwrap();
        for path in paths {
            if pending.known.insert(path.clone()) {
                pending.found.push(path);
            }
        }
    }
}

fn run(
    inbox: Arc<Mutex<Inbox>>,
    closed: Arc<AtomicBool>,
    wake: mpsc::SyncSender<()>,
    events: mpsc::Receiver<()>,
) {
    let changes = inbox.clone();
    let mut watcher = notify::recommended_watcher(move |result: notify::Result<notify::Event>| {
        if let Ok(event) = result
            && !event.kind.is_access()
        {
            let mut pending = changes.lock().unwrap();
            for path in event.paths {
                if pending.known.contains(&path) {
                    pending.dirty.insert(path);
                }
            }
            if !pending.dirty.is_empty() {
                let _ = wake.try_send(());
            }
        }
    })
    .ok();
    let mut watched = HashSet::new();
    let mut tails = HashMap::new();
    let mut ready = HashSet::new();
    let mut bytes = [0; 65536];
    let mut check = Instant::now();
    let mut scan = check;
    while !closed.load(Relaxed) {
        let now = Instant::now();
        let (add, folders, restart) = {
            let mut pending = inbox.lock().unwrap();
            ready.extend(pending.dirty.drain());
            let folders = if now >= scan && !pending.stopped {
                scan = now + Duration::from_secs(1);
                pending.folders.clone()
            } else {
                HashSet::new()
            };
            (
                std::mem::take(&mut pending.add),
                folders,
                pending.restart.take(),
            )
        };
        for tail in add {
            if let Some(folder) = tail.path.parent()
                && watched.insert(folder.to_path_buf())
                && let Some(watcher) = &mut watcher
            {
                let _ = watcher.watch(folder, notify::RecursiveMode::NonRecursive);
            }
            ready.insert(tail.path.clone());
            tails.insert(tail.path.clone(), tail);
        }
        if let Some((started, reply)) = restart {
            let mut errors = Vec::new();
            for tail in tails.values_mut() {
                if let Err(error) = tail.observe(started) {
                    let mut state = tail.buffer.lock().unwrap();
                    state.stopped = true;
                    state.warning = format!("清屏失败，已停止读取 · {error}");
                    errors.push(format!("{} · {}", tail.path.display(), state.warning));
                }
            }
            ready.extend(tails.keys().cloned());
            let _ = reply.send(errors);
        }
        for folder in folders {
            discover(&inbox, &folder);
        }
        if now >= check {
            ready.extend(tails.keys().cloned());
            check = now + Duration::from_millis(400);
        }
        let mut more = HashSet::new();
        for path in ready.drain() {
            let Some(tail) = tails.get_mut(&path) else {
                continue;
            };
            let state = tail.buffer.lock().unwrap();
            if state.closed {
                drop(state);
                tails.remove(&path);
                continue;
            }
            if state.stopped || state.ended {
                continue;
            }
            drop(state);
            match tail.step(&mut bytes) {
                Ok(true) => {
                    more.insert(path);
                }
                Ok(false) => {}
                Err(error) => {
                    let mut state = tail.buffer.lock().unwrap();
                    state.warning = format!("读取中断，缺口数量未知 · {error}");
                    state.ended = true;
                    state.stop_recording();
                }
            }
        }
        if more.is_empty() {
            let _ = events.recv_timeout(check.saturating_duration_since(Instant::now()));
        } else {
            enforce_budget(&tails);
            ready = more;
        }
    }
}

fn enforce_budget(tails: &HashMap<PathBuf, Tail>) {
    let mut rows = 0;
    let mut bytes = 0;
    let mut oldest = std::collections::BinaryHeap::new();
    for (path, tail) in tails {
        let state = tail.buffer.lock().unwrap();
        rows += state.rows.len();
        bytes += state.bytes;
        if let Some(row) = state.rows.front() {
            oldest.push((std::cmp::Reverse(row.sequence), path));
        }
    }
    while rows > 200_000 || bytes > 128 * 1024 * 1024 {
        let Some((_, path)) = oldest.pop() else { break };
        let mut state = tails[path].buffer.lock().unwrap();
        if let Some(row) = state.rows.pop_front() {
            rows -= 1;
            bytes -= row.raw.len();
            state.bytes -= row.raw.len();
            state.evicted += 1;
            state.revision += 1;
            if let Some(next) = state.rows.front() {
                oldest.push((std::cmp::Reverse(next.sequence), path));
            }
        }
    }
}

pub(super) fn seek_recent(
    file: &mut File,
    encoding: &'static Encoding,
    bom: u64,
    lines: usize,
) -> std::io::Result<()> {
    let newline: &[u8] = if encoding == UTF_16LE {
        &[10, 0]
    } else if encoding == UTF_16BE {
        &[0, 10]
    } else {
        &[10]
    };
    let end = file.metadata()?.len();
    let mut offset = end - end % newline.len() as u64;
    let mut remaining = lines;
    let mut bytes = [0; 65536];
    while offset > bom {
        let size = (offset - bom).min(bytes.len() as u64) as usize;
        offset -= size as u64;
        file.seek(SeekFrom::Start(offset))?;
        file.read_exact(&mut bytes[..size])?;
        for (index, unit) in bytes[..size].chunks_exact(newline.len()).enumerate().rev() {
            let after = offset + ((index + 1) * newline.len()) as u64;
            if unit == newline && after < end {
                remaining -= 1;
                if remaining == 0 {
                    file.seek(SeekFrom::Start(after))?;
                    return Ok(());
                }
            }
        }
    }
    file.seek(SeekFrom::Start(bom))?;
    Ok(())
}

impl Library {
    pub(crate) fn monitor_files(
        &mut self,
        sources: &[Arc<Source>],
        mode: &str,
        discover: bool,
    ) -> Result<()> {
        let recent = match mode {
            "new" | "history" => None,
            "100" | "500" | "1000" => mode.parse().ok(),
            _ => return Err("未知跟随方式".into()),
        };
        let folders: HashSet<_> = sources
            .iter()
            .filter_map(|source| source.path.parent().map(Path::to_owned))
            .collect();
        if discover {
            let monitor = self.streams.1.get_or_insert_with(Default::default);
            for folder in folders {
                let existing = log_files(&folder).map_err(|error| error.to_string())?;
                let mut inbox = monitor.inbox.lock().unwrap();
                inbox.known.extend(existing);
                inbox.folders.insert(folder);
            }
        }
        for source in sources {
            if let Err(error) = self.follow_copy(source, mode == "history", recent) {
                self.warnings
                    .push(format!("{} · {error}", source.path.display()));
            }
        }
        if self.sources.is_empty() {
            return Err(self
                .warnings
                .first()
                .cloned()
                .unwrap_or_else(|| "没有可跟随的文件".into()));
        }
        Ok(())
    }
    pub(crate) fn accept_discovered(&mut self) {
        self.attach_discovered(false);
    }
    fn attach_discovered(&mut self, restarting: bool) {
        let Some(monitor) = &self.streams.1 else {
            return;
        };
        let (paths, paused, stopped) = {
            let mut inbox = monitor.inbox.lock().unwrap();
            if inbox.stopped && !restarting || inbox.found.is_empty() {
                return;
            }
            (
                std::mem::take(&mut inbox.found),
                inbox.paused,
                inbox.stopped,
            )
        };
        let rules = crate::presets::list_rule_templates().unwrap_or_default();
        for path in paths {
            if self.sources.iter().any(|source| source.path == path) {
                continue;
            }
            self.serial += 1;
            let rule = crate::presets::matching(&rules, &path);
            let source = Source::read(
                self.serial,
                path.clone(),
                rule,
                None,
                self.default_parse_zone.as_deref(),
            );
            match source.and_then(|source| self.follow_copy(&source, !restarting, None)) {
                Ok(()) if stopped => {
                    let _ = self.stream_action(self.serial, "stop", None);
                }
                Ok(()) if paused => {
                    let _ = self.stream_action(self.serial, "pause", None);
                }
                Ok(()) => {}
                Err(error) => self.warnings.push(format!("{} · {error}", path.display())),
            }
        }
    }
    pub fn monitor_action(&mut self, ids: Vec<u32>, action: &str, all: bool) -> Result<()> {
        if action == "restart" {
            if let Some(monitor) = &self.streams.1 {
                let folders = monitor.inbox.lock().unwrap().folders.clone();
                for folder in folders {
                    discover(&monitor.inbox, &folder);
                }
            }
            self.attach_discovered(true);
            let started = now_ms();
            if let Some(monitor) = &self.streams.1 {
                self.warnings.extend(monitor.restart(started)?);
            }
            for buffer in self.streams.0.values() {
                let mut state = buffer.lock().unwrap();
                if state.encoding.is_none() || state.ended {
                    state.observe(started);
                }
            }
            self.queries
                .iter_mut()
                .for_each(crate::query::Queries::clear);
            self.base = None;
            return Ok(());
        }
        if !matches!(
            action,
            "pause" | "resume" | "stop" | "read" | "hide" | "show"
        ) {
            return Err("未知监控操作".into());
        }
        let ids = if all {
            if let Some(monitor) = &self.streams.1 {
                let mut inbox = monitor.inbox.lock().unwrap();
                match action {
                    "stop" => inbox.stopped = true,
                    "read" => inbox.stopped = false,
                    _ => inbox.paused = action == "pause",
                }
            }
            self.streams.0.keys().copied().collect()
        } else {
            ids
        };
        for id in ids {
            self.stream_action(id, action, None)?;
        }
        Ok(())
    }
    pub(crate) fn discovering(&self) -> bool {
        self.streams
            .1
            .as_ref()
            .is_some_and(|monitor| !monitor.inbox.lock().unwrap().folders.is_empty())
    }
}
