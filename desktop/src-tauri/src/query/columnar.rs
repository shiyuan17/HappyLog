use super::{Job, Mark, Query, Source, axis, bitmap::Bitmap, filter, metrics, projection};
use crate::{Result, privacy};
use rayon::prelude::*;
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashMap},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicUsize, Ordering::Relaxed},
    },
};
pub(crate) mod cache;
mod sort;

const SEGMENT_ROWS: usize = 65_536;
const TRACE: usize = 5;
const HTTP: usize = 6;
const SQL: usize = 7;

const FIELDS: [&str; 6] = ["level", "service", "status", "kind", "type", "trace"];

fn field(name: &str) -> Option<usize> {
    match name {
        "trace_id" => Some(TRACE),
        _ => FIELDS.iter().position(|key| *key == name),
    }
}
pub(crate) struct MetricRow<'a> {
    pub source: usize,
    pub line: u64,
    pub stamp: Option<i64>,
    pub ms: Option<f64>,
    pub outcome: u8,
    pub group: &'a str,
    pub service: &'a str,
    pub trace: &'a str,
    pub kind: &'a str,
    pub status: Option<u16>,
    pub operation: Option<(&'static str, &'a str)>,
}
impl ColumnarResult {
    pub(crate) fn metric_group(&self, name: &str) -> Option<usize> {
        let id = field(name)?;
        if matches!(id, 2..=4) && self.base.parts.iter().any(|(_, part)| part.arrays) {
            return None;
        }
        Some(id)
    }
    pub(crate) fn metric(&self, position: usize, group: usize) -> MetricRow<'_> {
        let row = self.row(position);
        let (source, part) = &self.base.parts[row.part as usize];
        let local = row.local as usize;
        let get = |index: usize| part.columns[index].at(local);
        MetricRow {
            source: *source,
            line: part.mark(local).line,
            stamp: part.time(local),
            ms: part.duration(local),
            outcome: part.outcome[local],
            group: part.value(group, local).unwrap_or("—"),
            service: get(1).unwrap_or_default(),
            trace: get(TRACE).unwrap_or_default(),
            kind: get(3).or_else(|| get(4)).unwrap_or_default(),
            status: Some(
                part.status
                    .get(local)
                    .copied()
                    .unwrap_or_else(|| part.status_field(local)),
            )
            .filter(|code| *code > 0),
            operation: get(HTTP)
                .map(|label| ("route", label))
                .or_else(|| get(SQL).map(|label| ("sql", label))),
        }
    }
}

fn indexed(name: &str) -> bool {
    field(name).is_some() || matches!(name, "duration" | "ms")
}

#[derive(Default)]
struct Codes {
    small: Vec<u8>,
    wide: Vec<u16>,
    sparse: Vec<(u16, u16)>,
}
impl Codes {
    fn push(&mut self, row: usize, id: u16) {
        if !self.wide.is_empty() {
            self.wide.push(id)
        } else if id > 255 {
            self.wide.extend(self.small.drain(..).map(u16::from));
            self.small = Vec::new();
            self.wide.push(id)
        } else if id != 0 || !self.small.is_empty() {
            if self.small.is_empty() {
                self.small.resize(row, 0)
            }
            self.small.push(id as u8)
        }
    }
    fn get(&self, row: usize) -> usize {
        if !self.sparse.is_empty() {
            return self
                .sparse
                .binary_search_by_key(&(row as u16), |pair| pair.0)
                .map_or(0, |index| self.sparse[index].1 as usize);
        }
        if self.wide.is_empty() {
            self.small.get(row).copied().unwrap_or(0) as usize
        } else {
            self.wide[row] as usize
        }
    }
    fn bytes(&self) -> usize {
        self.small.capacity() + 2 * self.wide.capacity() + 4 * self.sparse.capacity()
    }
}
#[derive(Default)]
struct Dictionary {
    codes: Codes,
    labels: Vec<Option<String>>,
    first: Vec<u16>,
}
impl Dictionary {
    fn at(&self, row: usize) -> Option<&str> {
        self.labels[self.codes.get(row)].as_deref()
    }
    fn push(&mut self, map: &mut HashMap<String, u16>, row: usize, value: Option<&str>) {
        let id = if let Some(value) = value {
            if let Some(&id) = map.get(value) {
                id
            } else {
                let id = self.labels.len() as u16;
                self.labels.push(Some(value.into()));
                self.first.push(row as u16);
                map.insert(value.into(), id);
                id
            }
        } else if let Some(index) = self.labels.iter().position(Option::is_none) {
            index as u16
        } else {
            let id = self.labels.len() as u16;
            self.labels.push(None);
            self.first.push(row as u16);
            id
        };
        self.codes.push(row, id)
    }
}

#[derive(Default)]
struct Segment {
    start: Mark,
    rows: usize,
    offsets: Vec<u32>,
    wide: Vec<u64>,
    lines: Vec<(u32, u32)>,
    stamp: Vec<i64>,
    stamp_base: i64,
    deltas: Vec<u32>,
    ticks: Vec<u16>,
    stamp_minimum: Vec<u64>,
    ms: Vec<f64>,
    ms_min: Option<f64>,
    ms_max: Option<f64>,
    ms_count: usize,
    columns: [Dictionary; 8],
    schemas: Vec<Vec<String>>,
    schema: Codes,
    faults: Vec<u64>,
    outcome: Vec<u8>,
    status: Vec<u16>,
    bloom: Vec<u64>,
    arrays: bool,
    truncated: Vec<(usize, u64)>,
    summary: Summary,
}
#[derive(Default)]
struct Summary {
    count: usize,
    first: Option<i64>,
    last: Option<i64>,
    missing: usize,
    counts: [Vec<u32>; 5],
    known: Vec<(String, u32)>,
    trace: bool,
    service: bool,
    duration: bool,
    bins: Vec<(i64, usize, u32)>,
}
fn bloom(value: &str, size: usize) -> [usize; 3] {
    use std::hash::{Hash, Hasher};
    let mut hash = std::hash::DefaultHasher::new();
    value.hash(&mut hash);
    let bits = hash.finish();
    [bits, bits.rotate_left(21), bits.rotate_left(42)].map(|key| key as usize % size)
}
fn set(bits: &mut Vec<u64>, index: usize) {
    bits.resize(bits.len().max(index / 64 + 1), 0);
    bits[index / 64] |= 1 << (index % 64)
}
fn has(bits: &[u64], index: usize) -> bool {
    bits.get(index / 64)
        .is_some_and(|word| word & (1 << (index % 64)) != 0)
}

impl Segment {
    fn mark(&self, row: usize) -> Mark {
        Mark {
            offset: self.start.offset
                + self
                    .wide
                    .get(row)
                    .copied()
                    .unwrap_or_else(|| u64::from(self.offsets[row])),
            line: self.start.line
                + self
                    .lines
                    .get(row)
                    .map_or(row as u64, |pair| u64::from(pair.0)),
        }
    }
    fn end(&self, row: usize) -> u64 {
        self.start.line
            + self
                .lines
                .get(row)
                .map_or(row as u64, |pair| u64::from(pair.1))
    }
    fn time(&self, row: usize) -> Option<i64> {
        if let Some(&delta) = self.deltas.get(row) {
            return (delta != u32::MAX).then(|| self.stamp_base + i64::from(delta));
        }
        self.stamp
            .get(row)
            .copied()
            .filter(|&stamp| stamp != i64::MIN || has(&self.stamp_minimum, row))
    }
    fn duration(&self, row: usize) -> Option<f64> {
        if let Some(&tick) = self.ticks.get(row) {
            return (tick != u16::MAX).then(|| f64::from(tick));
        }
        self.ms.get(row).copied().filter(|value| value.is_finite())
    }
    fn value(&self, column: usize, row: usize) -> Option<&str> {
        self.columns[column]
            .at(row)
            .filter(|value| !value.is_empty() || matches!(column, 2..=4))
    }
    fn bytes(&self) -> usize {
        size_of::<Self>()
            + self.offsets.capacity() * 4
            + self.truncated.capacity() * size_of::<(usize, u64)>()
            + self.wide.capacity() * 8
            + self.lines.capacity() * 8
            + (self.stamp.capacity()
                + self.stamp_minimum.capacity()
                + self.ms.capacity()
                + self.faults.capacity()
                + self.bloom.capacity())
                * 8
            + self.outcome.capacity()
            + self.deltas.capacity() * 4
            + self.ticks.capacity() * 2
            + self.status.capacity() * 2
            + self.schema.bytes()
            + self
                .columns
                .iter()
                .map(|col| {
                    col.codes.bytes()
                        + col.first.capacity() * 2
                        + col.labels.capacity() * size_of::<Option<String>>()
                        + col
                            .labels
                            .iter()
                            .flatten()
                            .map(String::capacity)
                            .sum::<usize>()
                })
                .sum::<usize>()
            + self
                .schemas
                .iter()
                .flatten()
                .map(|name| name.capacity() + size_of::<String>())
                .sum::<usize>()
            + self
                .summary
                .counts
                .iter()
                .map(|counts| counts.capacity() * 4)
                .sum::<usize>()
    }
    fn build(source: &Source, start: Mark, until: u64, cancel: &AtomicBool) -> Result<Self> {
        let mut segment = Self {
            start,
            ..Default::default()
        };
        let mut maps: [HashMap<String, u16>; 8] = Default::default();
        let mut invalid = false;
        let mut scratch = String::new();
        let mut schema_map = HashMap::<Vec<String>, u16>::new();
        let mut accept = |mark: Mark, end: u64, raw: &str, bad: bool, bytes: u64| {
            if bad && raw.ends_with(crate::TRUNCATED) {
                segment.truncated.push((segment.rows, bytes));
            }
            let row = segment.rows;
            if cancel.load(Relaxed) || row >= SEGMENT_ROWS || end - start.line > u32::MAX as u64 {
                invalid = true;
                return false;
            }
            let offset = mark.offset - start.offset;
            if offset > u32::MAX as u64 {
                if segment.wide.is_empty() {
                    segment
                        .wide
                        .extend(segment.offsets.drain(..).map(u64::from))
                }
                segment.wide.push(offset)
            } else {
                segment.offsets.push(offset as u32)
            }
            if !segment.lines.is_empty() || mark.line != start.line + row as u64 || end != mark.line
            {
                if segment.lines.is_empty() {
                    segment
                        .lines
                        .extend((0..row as u32).map(|line| (line, line)))
                }
                segment
                    .lines
                    .push(((mark.line - start.line) as u32, (end - start.line) as u32))
            }
            projection::read(&mut scratch, source, mark, end, raw, bad, |item, names| {
                if item.stamp.is_some() || !segment.stamp.is_empty() {
                    if segment.stamp.is_empty() {
                        segment.stamp.resize(row, i64::MIN)
                    }
                    if item.stamp == Some(i64::MIN) {
                        set(&mut segment.stamp_minimum, row)
                    }
                    segment.stamp.push(item.stamp.unwrap_or(i64::MIN))
                }
                if let Some(value) = item.ms {
                    segment.ms_min = Some(segment.ms_min.map_or(value, |old| old.min(value)));
                    segment.ms_max = Some(segment.ms_max.map_or(value, |old| old.max(value)));
                    segment.ms_count += 1;
                }
                if item.ms.is_some() || !segment.ms.is_empty() {
                    if segment.ms.is_empty() {
                        segment.ms.resize(row, f64::NAN)
                    }
                    segment.ms.push(item.ms.unwrap_or(f64::NAN))
                }
                if matches!(item.values[0], Some("ERROR" | "FATAL")) {
                    set(&mut segment.faults, row)
                }
                segment.outcome.push(item.outcome);
                if item.status.is_some() || item.values[2].is_some() || !segment.status.is_empty() {
                    if segment.status.is_empty() {
                        segment.status.resize(row, 0)
                    }
                    segment.status.push(item.status.unwrap_or(0))
                }
                for (index, value) in item.values.into_iter().enumerate() {
                    segment.columns[index].push(&mut maps[index], row, value)
                }
                for (index, kind) in [(HTTP, "http"), (SQL, "sql")] {
                    let label = item
                        .operation
                        .as_ref()
                        .filter(|(name, _)| *name == kind)
                        .map(|(_, value)| value.as_ref());
                    segment.columns[index].push(&mut maps[index], row, label)
                }
                let previous = segment.schema.get(row.saturating_sub(1));
                let id = if segment
                    .schemas
                    .get(previous)
                    .is_some_and(|schema| schema == names)
                {
                    previous as u16
                } else {
                    let schema = names
                        .iter()
                        .map(|name| name.to_string())
                        .collect::<Vec<_>>();
                    *schema_map.entry(schema.clone()).or_insert_with(|| {
                        segment.arrays |= names.iter().any(|name| {
                            ["status[", "kind[", "type["]
                                .iter()
                                .any(|key| name.starts_with(key))
                        });
                        let id = segment.schemas.len() as u16;
                        segment.schemas.push(schema);
                        id
                    })
                };
                segment.schema.push(row, id);
            });
            segment.rows += 1;
            true
        };
        if source.structured() {
            source.walk(start, false, |mark, end, raw, bad| {
                mark.offset < until && accept(mark, end, raw, bad, 0)
            })?
        } else if source.byte_lines() {
            source.walk_lines(start, until, false, accept)?;
        } else {
            source.walk_text(start, false, until, accept)?
        }
        if invalid || segment.rows == 0 {
            return Err("索引位置失效".into());
        }
        let labels = &segment.columns[TRACE].labels;
        if labels.iter().flatten().any(|label| !label.is_empty()) {
            let size = (labels.len() * 12).next_multiple_of(64);
            segment.bloom.resize(size / 64, 0);
            for value in labels.iter().flatten() {
                for bit in bloom(value, size) {
                    set(&mut segment.bloom, bit)
                }
            }
        }
        segment.summary = segment.summarize(0..segment.rows);
        segment.compact();
        Ok(segment)
    }
    fn compact_trace(&mut self) {
        let trace = &mut self.columns[TRACE];
        if trace.labels.first().and_then(Option::as_deref) == Some("") && trace.labels.len() > 1 {
            let codes = &mut trace.codes;
            let count = (0..self.rows).filter(|&row| codes.get(row) != 0).count();
            if count * 4 < codes.bytes() {
                let sparse = (0..self.rows)
                    .filter_map(|row| {
                        let code = codes.get(row);
                        (code != 0).then_some((row as u16, code as u16))
                    })
                    .collect();
                *codes = Codes {
                    sparse,
                    ..Default::default()
                }
            }
        }
    }
    fn compact(&mut self) {
        self.compact_trace();
        if let (Some(first), Some(last)) = (self.summary.first, self.summary.last)
            && last.abs_diff(first) < u64::from(u32::MAX)
        {
            self.stamp_base = first;
            self.deltas = (0..self.rows)
                .map(|row| {
                    self.time(row)
                        .map_or(u32::MAX, |stamp| (stamp - first) as u32)
                })
                .collect();
            self.stamp = Vec::new();
            self.stamp_minimum = Vec::new();
        }
        if self
            .ms
            .iter()
            .all(|&value| value.is_nan() || value < 65535. && value == f64::from(value as u16))
        {
            self.ticks = self
                .ms
                .iter()
                .map(|&value| {
                    if value.is_nan() {
                        u16::MAX
                    } else {
                        value as u16
                    }
                })
                .collect();
            self.ms = Vec::new();
        }
        if self
            .status
            .iter()
            .enumerate()
            .all(|(row, &status)| status == self.status_field(row))
        {
            self.status = Vec::new()
        }
    }
    fn status_field(&self, row: usize) -> u16 {
        self.value(2, row)
            .and_then(|value| value.parse().ok())
            .filter(|code| (100..600).contains(code))
            .unwrap_or_default()
    }
    fn summarize(&self, rows: impl Iterator<Item = usize> + Clone) -> Summary {
        let mut stats = Summary {
            counts: std::array::from_fn(|index| vec![0; self.columns[index].labels.len()]),
            ..Default::default()
        };
        let mut seen = vec![false; self.schemas.len()];
        for row in rows.clone() {
            stats.count += 1;
            for (column, counts) in self.columns.iter().zip(&mut stats.counts) {
                counts[column.codes.get(row)] += 1
            }
            if let Some(stamp) = self.time(row) {
                stats.first = Some(stats.first.map_or(stamp, |old| old.min(stamp)));
                stats.last = Some(stats.last.map_or(stamp, |old| old.max(stamp)))
            } else {
                stats.missing += 1
            }
            stats.trace |= !stats.trace
                && self
                    .value(TRACE, row)
                    .is_some_and(|text| !text.trim().is_empty());
            stats.service |= !stats.service
                && self
                    .value(1, row)
                    .is_some_and(|text| !text.trim().is_empty());
            stats.duration |= self.duration(row).is_some();
            let schema = self.schema.get(row);
            if stats.known.len() < 64 && !seen[schema] {
                seen[schema] = true;
                for name in &self.schemas[schema] {
                    if stats.known.len() == 64 {
                        break;
                    }
                    if !stats.known.iter().any(|(key, _)| key == name) {
                        stats.known.push((name.clone(), row as u32))
                    }
                }
            }
        }
        if let (Some(min), Some(max)) = (stats.first, stats.last) {
            let (origin, width, len) = axis(min, max);
            let mut bins = vec![0; len * self.columns[0].labels.len()];
            for row in rows {
                if let Some(time) = self.time(row) {
                    let bin = slot(time, origin, width);
                    bins[self.columns[0].codes.get(row) * len + bin] += 1
                }
            }
            for (index, count) in bins.into_iter().enumerate().filter(|(_, count)| *count > 0) {
                stats.bins.push((
                    origin.saturating_add(width.saturating_mul((index % len) as i64)),
                    index / len,
                    count,
                ))
            }
        }
        stats
    }
}
fn slot(time: i64, origin: i64, width: i64) -> usize {
    ((i128::from(time) - i128::from(origin)) / i128::from(width)) as usize
}

pub(crate) struct FileIndex {
    segments: Vec<Arc<Segment>>,
    pub(crate) bytes: usize,
}
pub(super) struct Base {
    pub files: Vec<Arc<FileIndex>>,
    parts: Vec<(usize, Arc<Segment>)>,
    pub pages: super::page::MaskedRows,
    orders: Mutex<Vec<(String, Arc<Vec<Row>>)>>,
}
impl Base {
    pub fn new(files: Vec<Arc<FileIndex>>) -> Self {
        let parts = files
            .iter()
            .enumerate()
            .flat_map(|(index, file)| {
                file.segments
                    .iter()
                    .map(move |segment| (index, segment.clone()))
            })
            .collect();
        Self {
            parts,
            files,
            pages: Default::default(),
            orders: Default::default(),
        }
    }
    pub fn bytes(&self) -> usize {
        self.pages.bytes()
            + self
                .orders
                .lock()
                .unwrap()
                .iter()
                .map(|(_, order)| order.capacity() * size_of::<Row>())
                .sum::<usize>()
    }
}

pub(super) fn build(job: &Job, sources: &[Arc<Source>]) -> Result<Option<Arc<Base>>> {
    let mut files = Vec::new();
    for source in sources {
        loop {
            if job.cancelled.load(Relaxed) {
                return Err("已取消".into());
            }
            let progress = source.progress.lock().unwrap();
            if progress.error.is_some() || source.ctl.cancel.load(Relaxed) {
                return Ok(None);
            }
            if progress.done {
                break;
            }
            drop(progress);
            std::thread::sleep(std::time::Duration::from_millis(2))
        }
        source.check()?;
        let progress = source.progress.lock().unwrap();
        if let Some(index) = &progress.columns {
            files.push(index.clone());
            continue;
        }
        let marks = progress.marks.clone();
        let count = progress.count;
        drop(progress);
        let done = AtomicUsize::new(0);
        let chunks = marks
            .chunks(SEGMENT_ROWS / crate::STEP)
            .map(|chunk| chunk[0])
            .collect::<Vec<_>>();
        let segments = chunks
            .par_iter()
            .enumerate()
            .map(|(index, &start)| {
                let until = chunks.get(index + 1).map_or(
                    if source.structured() {
                        u64::MAX
                    } else {
                        source.size()
                    },
                    |mark| mark.offset,
                );
                let segment = Segment::build(source, start, until, &job.cancelled)?;
                let scanned = done.fetch_add(segment.rows, Relaxed) + segment.rows;
                *job.progress.lock().unwrap() =
                    json!({"count":scanned,"read":scanned,"total":count,"parsedRows":scanned});
                Ok(Arc::new(segment))
            })
            .collect::<Result<Vec<_>>>()?;
        if segments.iter().map(|part| part.rows).sum::<usize>() != count {
            return Ok(None);
        }
        source.check()?;
        let bytes =
            segments.iter().map(|part| part.bytes()).sum::<usize>() + size_of::<FileIndex>();
        let index = Arc::new(FileIndex { segments, bytes });
        let _ = cache::save(source, &index, &marks, &job.cancelled);
        files.push(index);
    }
    Ok(Some(Arc::new(Base::new(files))))
}

pub(super) fn eligible(
    query: &Query,
    expr: &filter::Expr,
    pipe: Option<&filter::Pipeline>,
) -> bool {
    query.analysis.is_none()
        && query.cluster.is_none()
        && query.text.is_empty()
        && !query.find
        && query.within.is_empty()
        && query.facet_fields.is_empty()
        && query
            .include
            .keys()
            .chain(query.exclude.keys())
            .all(|name| field(name).is_some())
        && expr.supports(indexed)
        && pipe.is_none_or(|pipe| {
            pipe.groups
                .iter()
                .chain(pipe.aggregates.iter().filter_map(|agg| agg.field.as_ref()))
                .all(|name| indexed(name))
        })
        && [&query.sort, &query.second].iter().all(|name| {
            matches!(
                name.as_str(),
                "" | "time" | "duration" | "service" | "trace" | "level"
            )
        })
}
#[derive(Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord)]
struct Row {
    part: u32,
    local: u32,
}
struct Selection {
    end: usize,
    count: usize,
    mask: Option<Arc<Bitmap>>,
}
impl Selection {
    fn rows(&self, len: usize) -> impl Iterator<Item = usize> + Clone {
        (0..if self.count == 0 { 0 } else { len })
            .filter(|&row| self.mask.as_ref().is_none_or(|mask| mask.contains(row)))
    }
}
type Facets = [BTreeMap<String, u64>; 5];
pub(crate) struct ColumnarResult {
    base: Arc<Base>,
    selection: Vec<Selection>,
    order: Option<Arc<Vec<Row>>>,
    facets: Facets,
}
impl Segment {
    fn select(
        &self,
        id: u32,
        query: &Query,
        expr: &filter::Expr,
        cancel: &AtomicBool,
    ) -> Result<(Selection, Option<Summary>, Vec<u32>)> {
        let mut selection = Selection {
            end: 0,
            count: 0,
            mask: None,
        };
        let mut levels = vec![0; self.columns[0].labels.len()];
        let mut range = query.range;
        if let Some([from, to]) = range {
            if self.summary.first.is_none_or(|stamp| stamp >= to)
                || self.summary.last.is_none_or(|stamp| stamp < from)
            {
                return Ok((selection, None, levels));
            }
            if self.summary.missing == 0
                && self.summary.first >= Some(from)
                && self.summary.last < Some(to)
            {
                range = None
            }
        }
        let mut checks = Vec::new();
        for (map, exclude) in [(&query.include, false), (&query.exclude, true)] {
            for (name, values) in map {
                let index = field(name).unwrap();
                if index == TRACE
                    && (self.bloom.is_empty()
                        || !values.iter().any(|value| {
                            bloom(value, self.bloom.len() * 64)
                                .into_iter()
                                .all(|bit| has(&self.bloom, bit))
                        }))
                {
                    if exclude {
                        continue;
                    }
                    return Ok((selection, None, levels));
                }
                let allowed = self.columns[index]
                    .labels
                    .iter()
                    .map(|entry| {
                        entry.as_ref().is_some_and(|text| {
                            (!text.is_empty() || matches!(index, 2..=4)) && values.contains(text)
                        }) != exclude
                    })
                    .collect::<Vec<_>>();
                if !allowed.iter().all(|&ok| ok) {
                    checks.push((index, allowed))
                }
            }
        }
        if checks.is_empty()
            && range.is_none()
            && matches!(expr, filter::Expr::All)
            && query.pins.is_none()
            && query.after_lines.is_none()
        {
            selection.count = self.rows;
            return Ok((selection, None, self.summary.counts[0].clone()));
        }
        let mut words = vec![0; self.rows.div_ceil(64)];
        for row in 0..self.rows {
            if row % 2048 == 0 && cancel.load(Relaxed) {
                return Err("已取消".into());
            }
            if range.is_some_and(|[from, to]| {
                self.time(row)
                    .is_none_or(|stamp| stamp < from || stamp >= to)
            }) || query
                .pins
                .as_ref()
                .is_some_and(|pins| !pins.contains(&(id, self.mark(row).line)))
                || query.after_lines.as_ref().is_some_and(|limits| {
                    limits
                        .get(&id)
                        .is_none_or(|&start| self.mark(row).line < start)
                })
                || checks.iter().any(|(index, allowed)| {
                    *index != 0 && !allowed[self.columns[*index].codes.get(row)]
                })
                || !expr.eval(&|name, test| match field(name) {
                    Some(index) => self.value(index, row).is_some_and(|value| test.text(value)),
                    None => self.duration(row).is_some_and(|value| test.numeric(value)),
                })
            {
                continue;
            }
            let level = self.columns[0].codes.get(row);
            levels[level] += 1;
            if checks
                .iter()
                .all(|(index, allowed)| *index != 0 || allowed[level])
            {
                words[row / 64] |= 1 << (row % 64);
                selection.count += 1
            }
        }
        let partial = if selection.count != 0 && selection.count != self.rows {
            selection.mask = Some(Bitmap::build(words.into_iter()));
            Some(self.summarize(selection.rows(self.rows)))
        } else {
            None
        };
        Ok((selection, partial, levels))
    }
}
impl ColumnarResult {
    pub(super) fn execute(
        base: Arc<Base>,
        sources: &[Arc<Source>],
        query: &Query,
        expr: &filter::Expr,
        job: &Job,
    ) -> Result<(Self, Value)> {
        let parts = base
            .parts
            .par_iter()
            .map(|(index, part)| part.select(sources[*index].id, query, expr, &job.cancelled))
            .collect::<Result<Vec<_>>>()?;
        let mut facets = Facets::default();
        let mut known = std::collections::BTreeSet::new();
        let mut levels = BTreeMap::<String, u64>::new();
        let (mut count, mut total, mut missing) = (0, 0u64, 0);
        let (mut service, mut trace, mut duration) = (false, false, false);
        let mut first = None;
        let mut last = None;
        let mut times = Vec::new();
        let mut selection = Vec::new();
        let mut truncations = BTreeMap::new();
        for ((source, part), (mut selected, partial, local)) in base.parts.iter().zip(parts) {
            for &(row, bytes) in &part.truncated {
                let id = sources[*source].id;
                let included = selected.count > 0
                    && selected.mask.as_ref().is_none_or(|mask| mask.contains(row));
                truncations
                    .entry(id)
                    .or_insert_with(super::Truncations::default)
                    .record(id, part.mark(row), bytes, included);
            }
            for (index, num) in local.into_iter().enumerate().filter(|(_, num)| *num != 0) {
                total += u64::from(num);
                let level = part.columns[0].labels[index].as_ref().unwrap();
                if !level.is_empty() && (levels.len() < 25 || levels.contains_key(level)) {
                    *levels.entry(level.clone()).or_default() += u64::from(num)
                }
            }
            count += selected.count;
            selected.end = count;
            selection.push(selected);
            if selection.last().unwrap().count == 0 {
                continue;
            }
            let stats = partial.as_ref().unwrap_or(&part.summary);
            missing += stats.missing;
            service |= stats.service;
            duration |= stats.duration;
            trace |= stats.trace;
            if let Some(time) = stats.first {
                first = Some(first.map_or(time, |old: i64| old.min(time)))
            }
            last = last.max(stats.last);
            for (name, _) in &stats.known {
                if known.len() < 64 {
                    known.insert(name.clone());
                }
            }
            for (index, counts) in stats.counts.iter().enumerate() {
                for (id, &num) in counts.iter().enumerate() {
                    if num > 0
                        && let Some(value) = part.columns[index].labels[id]
                            .as_ref()
                            .filter(|value| !value.is_empty())
                    {
                        *facets[index].entry(value.clone()).or_default() += u64::from(num)
                    }
                }
            }
            for &(stamp, level, num) in &stats.bins {
                times.push((
                    stamp,
                    part.columns[0].labels[level].as_ref().unwrap().clone(),
                    num,
                ))
            }
        }
        let (origin, width, len) = first
            .zip(last)
            .map_or((0, 1, 0), |(min, max)| axis(min, max));
        let mut bins = vec![BTreeMap::<String, u64>::new(); len];
        for (time, level, num) in times {
            *bins[slot(time, origin, width)].entry(level).or_default() += u64::from(num)
        }
        let mut result = Self {
            base,
            selection,
            facets,
            order: None,
        };
        let mut summary = json!({"count":count,"hits":0,"levels":levels,"levelTotal":total,"knownFields":privacy::public(json!(known)),"columns":{"service":service,"trace":trace,"duration":duration},"origin":origin,"width":width,"firstStamp":first,"lastStamp":last,"missing":missing,"bins":bins,"errors":[],"truncations":truncations,"reused":job.cache.is_some(),"facets":{}});
        for name in metrics::DEFAULTS {
            summary["facets"][name] = result.facet(name, "", 25).unwrap()
        }
        if !query.sort.is_empty() && count > 0 {
            *job.progress.lock().unwrap() = json!({"sorting":true,"count":count});
            result.order = Some(result.sort(query, &job.cancelled)?);
        }
        Ok((result, summary))
    }
    pub(crate) fn facet(&self, name: &str, prefix: &str, limit: usize) -> Option<Value> {
        let index = field(name)?;
        let prefix = prefix.to_lowercase();
        let mut entries = self
            .facets
            .get(index)?
            .iter()
            .filter(|(key, _)| prefix.is_empty() || key.to_lowercase().contains(&prefix))
            .collect::<Vec<_>>();
        entries.sort_by_key(|(_, num)| std::cmp::Reverse(**num));
        Some(Value::Array(
            entries
                .into_iter()
                .take(limit)
                .map(|(key, num)| json!([privacy::display(name, key), num]))
                .collect(),
        ))
    }
    pub(super) fn len(&self) -> usize {
        self.selection.last().map_or(0, |selection| selection.end)
    }
    fn row(&self, position: usize) -> Row {
        if let Some(order) = &self.order {
            return order[position];
        }
        let part = self
            .selection
            .partition_point(|selection| selection.end <= position);
        let selection = &self.selection[part];
        let rank = position - (selection.end - selection.count);
        let local = selection
            .mask
            .as_ref()
            .map_or(rank, |mask| mask.offset(rank as u32 + 1));
        Row {
            part: part as u32,
            local: local as u32,
        }
    }
    pub(crate) fn positions(
        &self,
        start: usize,
        limit: usize,
    ) -> impl Iterator<Item = (usize, Mark)> {
        (start..self.len().min(start.saturating_add(limit))).map(|position| {
            let row = self.row(position);
            let (index, part) = &self.base.parts[row.part as usize];
            (*index, part.mark(row.local as usize))
        })
    }
    pub(super) fn locate(
        &self,
        sources: &[Arc<Source>],
        target: &Value,
        kind: &str,
        value: i64,
    ) -> Result<usize> {
        let rows = 0..self.len();
        let found = match kind {
            "position" if value > 0 => (value as usize <= self.len()).then_some(value as usize - 1),
            "line" => {
                let source = sources
                    .iter()
                    .position(|source| target["id"] == source.id)
                    .ok_or("来源已关闭")?;
                let line = target["line"].as_u64().ok_or("无效行号")?;
                rows.into_iter().find(|&pos| {
                    let row = self.row(pos);
                    let (index, part) = &self.base.parts[row.part as usize];
                    *index == source
                        && part.mark(row.local as usize).line <= line
                        && part.end(row.local as usize) >= line
                })
            }
            "time" => {
                let time = target["stamp"].as_i64().ok_or("无效时间")?;
                rows.filter_map(|pos| {
                    let row = self.row(pos);
                    Some((
                        self.base.parts[row.part as usize]
                            .1
                            .time(row.local as usize)?,
                        pos,
                    ))
                })
                .filter(|&(stamp, _)| stamp >= time)
                .min()
                .map(|(_, pos)| pos)
            }
            "next" | "previous" => {
                let fault = |&pos: &usize| {
                    let row = self.row(pos);
                    has(
                        &self.base.parts[row.part as usize].1.faults,
                        row.local as usize,
                    )
                };
                if kind == "next" {
                    (value.max(0) as usize..self.len())
                        .find(fault)
                        .or_else(|| rows.into_iter().find(fault))
                } else {
                    (0..self.len().min(value.saturating_sub(1).max(0) as usize))
                        .rev()
                        .find(fault)
                        .or_else(|| rows.rev().find(fault))
                }
            }
            _ => return Err("无效定位".into()),
        };
        found.ok_or_else(|| "当前结果中未找到目标".into())
    }
}
mod pipeline;
pub(super) fn supports(
    base: &Base,
    query: &Query,
    expr: &filter::Expr,
    pipe: Option<&filter::Pipeline>,
) -> bool {
    !base.parts.iter().any(|(_, segment)| segment.arrays)
        || (expr.supports(|name| !matches!(name, "status" | "kind" | "type"))
            && pipe.is_none()
            && query
                .include
                .keys()
                .chain(query.exclude.keys())
                .all(|name| !matches!(name.as_str(), "status" | "kind" | "type")))
}
impl ColumnarResult {
    pub(super) fn small_summary(&self, summary: &mut Value) {
        let mut counts = crate::incident::Counts::default();
        for position in 0..self.len() {
            let row = self.row(position);
            counts.add_code(self.base.parts[row.part as usize].1.outcome[row.local as usize]);
        }
        summary["http"] = counts.http();
        summary["error_events"] = json!(counts.errors);
        summary["error_rate"] =
            json!((self.len() > 0).then(|| counts.errors as f64 / self.len() as f64));
    }
}
