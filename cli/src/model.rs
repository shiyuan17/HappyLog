use crate::{
    Predicate, Reader, clean,
    input::{Line, Sources},
};
use anyhow::{Context, Result};
use happylog_core::Event;
use regex::Regex;
use std::{
    collections::{HashSet, VecDeque},
    os::unix::fs::FileExt,
};

const MAX_ROWS: usize = 50_000;
const MAX_BYTES: usize = 16 * 1024 * 1024;

struct Entry {
    source: usize,
    number: u64,
    offset: u64,
    length: usize,
    cached: Option<String>,
}

#[derive(Default)]
pub struct View {
    pub source: Option<usize>,
    pub level: String,
    pub exclude: String,
    pub condition: Option<Predicate>,
    pub expression: String,
    pub folded: bool,
    pub filter: String,
    pub trace: String,
    pub find: Option<Regex>,
    pub marked_only: bool,
    pub start: usize,
}

pub struct Model {
    pub sources: Sources,
    reader: Reader,
    rows: VecDeque<Entry>,
    pub first: usize,
    bytes: usize,
    pub view: View,
    pub visible: VecDeque<usize>,
    pub matches: VecDeque<usize>,
    pub errors: VecDeque<usize>,
    pub marks: HashSet<usize>,
    pub scanned: usize,
    pub warnings: VecDeque<usize>,
    pub cursor: usize,
    pub follow: bool,
    pub paused_at: Option<usize>,
    pub ended: bool,
    pub note: String,
    pub seek_time: Option<i64>,
    pub rate: usize,
}

impl Model {
    pub fn new(sources: Sources, reader: Reader) -> Self {
        let follow = sources.stream;
        Self {
            sources,
            reader,
            rows: VecDeque::new(),
            first: 0,
            bytes: 0,
            view: View::default(),
            visible: VecDeque::new(),
            matches: VecDeque::new(),
            errors: VecDeque::new(),
            marks: HashSet::new(),
            scanned: 0,
            warnings: VecDeque::new(),
            cursor: 0,
            follow,
            paused_at: None,
            ended: false,
            note: String::new(),
            seek_time: None,
            rate: 0,
        }
    }

    pub fn end(&self) -> usize {
        self.first + self.rows.len()
    }
    pub fn scan_end(&self) -> usize {
        self.paused_at.unwrap_or_else(|| self.end())
    }

    pub fn append(&mut self, line: Line) {
        let length = if self.sources.stream {
            line.text.len()
        } else {
            line.length
        };
        let entry = Entry {
            source: line.source,
            number: line.number,
            offset: line.offset,
            length,
            cached: self.sources.stream.then_some(line.text),
        };
        self.bytes += length;
        self.rows.push_back(entry);
        while self.sources.stream && (self.bytes > MAX_BYTES || self.rows.len() > MAX_ROWS) {
            let removed = self.rows.pop_front().unwrap();
            self.bytes -= removed.length;
            self.marks.remove(&self.first);
            for queue in [
                &mut self.visible,
                &mut self.matches,
                &mut self.errors,
                &mut self.warnings,
            ] {
                if queue.front() == Some(&self.first) {
                    queue.pop_front();
                }
            }
            self.first += 1;
            self.scanned = self.scanned.max(self.first);
            self.cursor = self.cursor.max(self.first);
        }
    }

    pub fn event(&self, index: usize) -> Result<Option<Event>> {
        let Some(entry) = self.rows.get(index.saturating_sub(self.first)) else {
            return Ok(None);
        };
        let text = if let Some(raw) = &entry.cached {
            raw.clone()
        } else {
            let mut bytes = vec![0; entry.length];
            self.sources.files[entry.source]
                .read_exact_at(&mut bytes, entry.offset)
                .context("file changed; reopen the log")?;
            String::from_utf8_lossy(&bytes).into_owned()
        };
        Ok(self.reader.event(Line {
            source: entry.source,
            number: entry.number,
            offset: entry.offset,
            length: entry.length,
            text,
        }))
    }

    pub fn reset(&mut self) {
        self.seek_time = None;
        self.visible.clear();
        self.matches.clear();
        self.errors.clear();
        self.warnings.clear();
        self.scanned = self.view.start.max(self.first);
    }

    pub fn scan(&mut self) -> Result<()> {
        let index = self.scanned;
        self.scanned += 1;
        if self.view.marked_only && !self.marks.contains(&index) {
            return Ok(());
        }
        let Some(event) = self.event(index)? else {
            return Ok(());
        };
        if self
            .view
            .source
            .is_some_and(|id| id + 1 != event.id as usize)
            || (!self.view.level.is_empty()
                && !self.view.level.split(',').any(|level| level == event.level))
            || self
                .view
                .condition
                .as_ref()
                .is_some_and(|predicate| !predicate(&event))
            || (!self.view.exclude.is_empty()
                && event.raw.to_lowercase().contains(&self.view.exclude))
            || (self.view.folded && self.reader.parser.continuation(&event.raw))
            || (!self.view.trace.is_empty() && event.trace != self.view.trace)
            || (!self.view.filter.is_empty()
                && !event.raw.to_lowercase().contains(&self.view.filter))
        {
            return Ok(());
        }
        if self.visible.is_empty() || self.follow {
            self.cursor = index
        }
        if let Some(stamp) = self.seek_time
            && event.order.is_some_and(|order| order >= stamp)
        {
            self.cursor = index;
            self.seek_time = None;
        }
        self.visible.push_back(index);
        if self
            .view
            .find
            .as_ref()
            .is_some_and(|term| term.is_match(&event.raw))
        {
            self.matches.push_back(index)
        }
        if matches!(event.level.as_str(), "ERROR" | "FATAL") {
            self.errors.push_back(index)
        }
        if event.level == "WARN" {
            self.warnings.push_back(index)
        }
        Ok(())
    }

    pub fn pause(&mut self) {
        if self.follow {
            self.paused_at = Some(self.end());
            self.follow = false
        }
    }

    pub fn latest(&mut self) {
        self.follow = self.sources.stream;
        self.paused_at = None;
        if let Some(last) = self.visible.back() {
            self.cursor = *last
        }
    }

    pub fn position(&self) -> usize {
        self.visible
            .partition_point(|index| *index < self.cursor)
            .min(self.visible.len().saturating_sub(1))
    }

    pub fn move_by(&mut self, amount: isize) {
        self.pause();
        let pos = self
            .position()
            .saturating_add_signed(amount)
            .min(self.visible.len().saturating_sub(1));
        if let Some(index) = self.visible.get(pos) {
            self.cursor = *index
        }
    }

    pub fn jump(&mut self, errors: bool, back: bool) {
        self.pause();
        let queue = if errors { &self.errors } else { &self.matches };
        if queue.is_empty() {
            self.note = "No matches".into();
            return;
        }
        let next = if back {
            queue
                .partition_point(|index| *index < self.cursor)
                .checked_sub(1)
                .unwrap_or(queue.len() - 1)
        } else {
            queue.partition_point(|index| *index <= self.cursor) % queue.len()
        };
        self.cursor = queue[next];
    }

    pub fn source(&self, id: usize) -> String {
        clean(&self.sources.names[id]).replace('\t', " ")
    }
}
