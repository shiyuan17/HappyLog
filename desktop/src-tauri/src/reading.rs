use crate::{Library, Result, Source, privacy};
use rayon::prelude::*;
use serde_json::{Value, json};
use std::collections::{HashSet, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

const CACHE_BYTES: usize = 4 << 20;
static NEXT_INDEX: AtomicU64 = AtomicU64::new(1);

struct Page {
    start: usize,
    limit: usize,
    epoch: u64,
    data: Vec<u8>,
}

pub(super) struct Index {
    generation: u64,
    ids: Vec<u32>,
    ends: Vec<(usize, Arc<Source>)>,
    pages: Mutex<VecDeque<Page>>,
}

pub struct RawWindow {
    index: Arc<Index>,
    start: usize,
    limit: usize,
    epoch: u64,
}

impl Library {
    pub fn raw_window(&self, ids: &[u32], start: usize, limit: usize) -> Option<RawWindow> {
        let mut slot = self.raw_index.lock().unwrap();
        if slot.as_ref().is_none_or(|index| index.ids != ids) {
            let selected: HashSet<_> = ids.iter().copied().collect();
            let mut ends = Vec::with_capacity(ids.len());
            let mut end = 0usize;
            for source in &self.sources {
                if !selected.contains(&source.id) {
                    continue;
                }
                let progress = source.progress.lock().unwrap();
                if source.snapshot.is_some() || !progress.done {
                    return None;
                }
                end = end.checked_add(progress.count)?;
                ends.push((end, source.clone()));
            }
            if ends.len() != ids.len() || ends.is_empty() {
                return None;
            }
            *slot = Some(Arc::new(Index {
                generation: NEXT_INDEX.fetch_add(1, Ordering::Relaxed),
                ids: ids.to_vec(),
                ends,
                pages: Mutex::default(),
            }));
        }
        Some(RawWindow {
            index: slot.as_ref()?.clone(),
            start,
            limit: limit.clamp(1, 512),
            epoch: privacy::generation(),
        })
    }

    pub fn current_raw_window(&self, window: &RawWindow) -> bool {
        self.raw_index
            .lock()
            .unwrap()
            .as_ref()
            .is_some_and(|index| Arc::ptr_eq(index, &window.index))
            && privacy::generation() == window.epoch
    }

    pub(super) fn check_reading_sources(&mut self) {
        let Some(index) = self.raw_index.get_mut().unwrap().clone() else {
            return;
        };
        for (_, source) in &index.ends {
            if let Err(error) = source.check() {
                let mut progress = source.progress.lock().unwrap();
                progress.error = Some(error);
                progress.done = false;
                progress.count = 0;
                progress.cache = None;
                self.raw_index.get_mut().unwrap().take();
            }
        }
    }
}

impl RawWindow {
    fn check_epoch(&self) -> Result<()> {
        if self.epoch != privacy::generation() {
            return Err("隐私设置已更新，请重新查询".into());
        }
        Ok(())
    }

    pub fn read(&self) -> Result<Value> {
        self.read_checked(None)
    }

    pub fn buffered(&self, reuse: Option<(u64, u64)>) -> Result<Value> {
        let mut rows = self.read_checked(reuse)?;
        if rows.is_null() {
            return Ok(json!({"reuse":true}));
        }
        for row in rows.as_array_mut().unwrap() {
            if let Some(raw) = row["raw"].as_str()
                && raw.len() > 2048
                && let Some((end, _)) = raw.char_indices().nth(2048)
            {
                row["raw"] = Value::String(raw[..end].to_owned());
                row["previewOnly"] = Value::Bool(true);
            }
        }
        let mut page = json!({"start":self.start,"pageEpoch":[self.index.generation,self.epoch]});
        page["rows"] = rows;
        self.check_epoch()?;
        Ok(page)
    }

    fn read_checked(&self, reuse: Option<(u64, u64)>) -> Result<Value> {
        self.check_epoch()?;
        let ends = &self.index.ends;
        let first = ends.partition_point(|(end, _)| *end <= self.start);
        let stop = self.start.saturating_add(self.limit);
        let last = ends.partition_point(|(end, _)| *end < stop);
        let sources = &ends[first..(last + 1).min(ends.len())];
        for (_, source) in sources {
            source.check()?;
        }
        if reuse == Some((self.index.generation, self.epoch)) {
            self.check_epoch()?;
            return Ok(Value::Null);
        }
        let mut pages = self.index.pages.lock().unwrap();
        pages.retain(|page| page.epoch == self.epoch);
        if let Some(page) = pages
            .iter()
            .find(|page| page.start == self.start && page.limit == self.limit)
        {
            let rows = serde_json::from_slice(&page.data).map_err(|error| error.to_string())?;
            self.check_epoch()?;
            return Ok(rows);
        }
        drop(pages);
        let mut begin = if first == 0 { 0 } else { ends[first - 1].0 };
        let mut records = Vec::with_capacity(self.limit);
        for (end, source) in sources {
            let offset = self.start.saturating_sub(begin);
            let take = stop.min(*end) - begin - offset;
            if take > 0 {
                let events = source.page(offset, take)?;
                if events.len() != take {
                    return Err("记录位置失效，请重新载入".into());
                }
                records.extend((offset..).zip(events));
            }
            begin = *end;
        }
        let bytes: usize = records.iter().map(|(_, event)| event.raw.len()).sum();
        let process = |(offset, event): (usize, crate::Event)| {
            let mut row = json!(event);
            privacy::mask_raw_row(&mut row);
            row["detailIndex"] = json!(offset);
            row["partial"] = Value::Bool(true);
            row
        };
        let rows = if bytes > 32 * 1024 {
            records.into_par_iter().map(process).collect()
        } else {
            records.into_iter().map(process).collect()
        };
        let result = Value::Array(rows);
        self.check_epoch()?;
        if bytes < CACHE_BYTES {
            let data = serde_json::to_vec(&result).map_err(|error| error.to_string())?;
            if data.len() <= CACHE_BYTES {
                let mut pages = self.index.pages.lock().unwrap();
                pages.push_front(Page {
                    start: self.start,
                    limit: self.limit,
                    epoch: self.epoch,
                    data,
                });
                while pages.len() > 8
                    || pages.iter().map(|page| page.data.len()).sum::<usize>() > CACHE_BYTES
                {
                    pages.pop_back();
                }
            }
        }
        Ok(result)
    }
}
