use super::{Fallible, Mark, Source};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    fs::File,
    io::{BufReader, Read, Seek, SeekFrom},
    sync::{Arc, Mutex},
};

pub(super) fn response(rows: Vec<Value>, start: usize, focus: Option<usize>) -> Value {
    let mut page = json!({"start":start,"focus":focus});
    page["rows"] = Value::Array(rows);
    page
}

type RowKey = (usize, u64, u64, bool);
const CACHE_BYTES: usize = 4 << 20;
const CACHE_ROWS: usize = 512;

#[derive(Default)]
pub(super) struct MaskedRows(Mutex<Entries>);

#[derive(Default)]
struct Entries {
    previous: std::ops::Range<usize>,
    generation: u64,
    bytes: usize,
    rows: HashMap<RowKey, Box<[u8]>>,
    order: VecDeque<RowKey>,
}

impl Entries {
    fn insert(&mut self, key: RowKey, row: &Value) -> Fallible<()> {
        if self.rows.contains_key(&key) || row["raw"].as_str().is_some_and(|raw| raw.len() > 65536)
        {
            return Ok(());
        }
        let data = serde_json::to_vec(row)?.into_boxed_slice();
        if data.len() > CACHE_BYTES / 8 {
            return Ok(());
        }
        while self.bytes + data.len() > CACHE_BYTES || self.rows.len() >= CACHE_ROWS {
            let oldest = self.order.pop_front().unwrap();
            self.bytes -= self.rows.remove(&oldest).unwrap().len();
        }
        self.bytes += data.len();
        self.order.push_back(key);
        self.rows.insert(key, data);
        Ok(())
    }
}

impl MaskedRows {
    pub(super) fn bytes(&self) -> usize {
        self.0.lock().unwrap().bytes
    }

    pub(super) fn read(
        &self,
        sources: &[Arc<Source>],
        positions: Vec<(usize, Mark, bool)>,
        start: usize,
    ) -> Fallible<Vec<Value>> {
        let generation = crate::privacy::generation();
        let mut cache = self.0.lock().unwrap();
        if cache.generation != generation {
            *cache = Entries {
                generation,
                ..Default::default()
            };
        }
        let range = start..start.saturating_add(positions.len());
        let overlap = range.start < cache.previous.end && cache.previous.start < range.end;
        cache.previous = range;
        if start != 0
            && positions.len() > 1
            && !overlap
            && !positions.iter().any(|&(index, mark, matched)| {
                cache
                    .rows
                    .contains_key(&(index, mark.offset, mark.line, matched))
            })
        {
            drop(cache);
            return masked(sources, positions);
        }
        let mut rows = vec![Value::Null; positions.len()];
        let mut missing = Vec::new();
        let mut slots = Vec::new();
        let mut cached_sources = HashSet::new();
        for (slot, (source, mark, matched)) in positions.into_iter().enumerate() {
            let key = (source, mark.offset, mark.line, matched);
            if let Some(data) = cache.rows.get(&key) {
                cached_sources.insert(source);
                rows[slot] = serde_json::from_slice(data)?;
            } else {
                slots.push((slot, key));
                missing.push((source, mark, matched));
            }
        }
        drop(cache);
        if !missing.is_empty() {
            let fresh = masked(sources, missing)?;
            let mut cache = self.0.lock().unwrap();
            for ((slot, key), row) in slots.into_iter().zip(fresh) {
                if cache.generation == generation {
                    cache.insert(key, &row)?;
                }
                rows[slot] = row;
            }
        }
        for index in cached_sources {
            sources[index].check()?;
        }
        if generation != crate::privacy::generation() {
            return Err("隐私设置已更新，请重新查询".into());
        }
        Ok(rows)
    }
}

fn masked(sources: &[Arc<Source>], positions: Vec<(usize, Mark, bool)>) -> Fallible<Vec<Value>> {
    let mut rows = read(sources, positions)?;
    crate::privacy::mask_rows(&mut rows);
    Ok(rows)
}

struct Request {
    slot: usize,
    source: usize,
    mark: Mark,
    matched: bool,
}

pub(super) fn read(
    sources: &[Arc<Source>],
    positions: Vec<(usize, Mark, bool)>,
) -> Fallible<Vec<Value>> {
    let mut rows = vec![Value::Null; positions.len()];
    let mut requests = positions
        .into_iter()
        .enumerate()
        .map(|(slot, (source, mark, matched))| Request {
            slot,
            source,
            mark,
            matched,
        })
        .collect::<Vec<_>>();
    requests.sort_unstable_by_key(|request| (request.source, request.mark.offset, request.slot));
    for group in requests.chunk_by(|left, right| left.source == right.source) {
        let source = &sources[group[0].source];
        let contiguous = group
            .windows(2)
            .all(|pair| pair[1].mark.line == pair[0].mark.line + 1);
        let mut input = if !contiguous && source.snapshot.is_none() && !source.structured() {
            source.check()?;
            Some(BufReader::with_capacity(8192, File::open(&source.path)?))
        } else {
            None
        };
        let mut cursor = 0;
        while let Some(request) = group.get(cursor) {
            let start = request.mark;
            let before = cursor;
            let mut accept = |pos: Mark, end, raw: &str, bad| {
                let Request {
                    slot,
                    mark: expected,
                    matched,
                    ..
                } = group[cursor];
                if expected.offset != pos.offset || expected.line != pos.line {
                    return false;
                }
                let mut data = json!(source.parse(pos, end, raw, bad));
                data["matched"] = json!(matched);
                rows[slot] = data;
                cursor += 1;
                group
                    .get(cursor)
                    .is_some_and(|next| next.mark.line == end + 1)
            };
            if let Some(reader) = &mut input {
                let size = source.size();
                let remaining = size
                    .checked_sub(start.offset)
                    .ok_or("记录位置失效，请重新查询")?;
                if before > 0 {
                    let distance = i128::from(start.offset) - i128::from(reader.stream_position()?);
                    reader.seek_relative(distance.try_into()?)?;
                } else {
                    reader.seek(SeekFrom::Start(start.offset))?;
                }
                source.read_text(
                    reader.take(remaining),
                    start,
                    false,
                    size,
                    |pos, end, raw, bad, _| accept(pos, end, raw, bad),
                )?;
            } else {
                source.walk(start, false, accept)?;
            }
            if before == cursor {
                return Err("记录位置失效，请重新查询".into());
            }
        }
        source.check()?;
    }
    Ok(rows)
}
