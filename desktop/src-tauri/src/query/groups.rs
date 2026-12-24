use super::{Fallible, Query, axis};
use crate::{Event, metrics, privacy};
use rusqlite::{Connection, functions::FunctionFlags, params};
use serde_json::{Value, json};
use std::collections::BTreeMap;

#[derive(Default)]
pub(super) struct Groups {
    segments: Vec<Segment>,
    labels: usize,
    bytes: usize,
    total_groups: usize,
}

const SEGMENT_ROWS: usize = 1 << 20;

#[derive(Default)]
struct Segment {
    services: BTreeMap<String, BTreeMap<String, Group>>,
    groups: usize,
    membership: Vec<u8>,
    uniform: bool,
    len: usize,
}

#[derive(Default)]
struct Group {
    first: u32,
    id: u8,
    count: u64,
    known: BTreeMap<String, u32>,
    facets: [BTreeMap<String, u64>; 3],
    times: Times,
    trace: bool,
    duration: bool,
}

#[derive(Default)]
struct Times {
    range: Option<(i64, i64)>,
    width: i64,
    buckets: BTreeMap<i64, u64>,
    missing: u64,
}

impl Times {
    fn in_range(&self, range: Option<[i64; 2]>) -> Option<bool> {
        let Some([from, to]) = range else {
            return Some(true);
        };
        let Some((first, last)) = self.range else {
            return Some(false);
        };
        if from >= to || last < from || first >= to {
            Some(false)
        } else if first >= from && last < to && self.missing == 0 {
            Some(true)
        } else {
            None
        }
    }

    fn add(&mut self, stamp: Option<i64>) {
        let Some(stamp) = stamp else {
            self.missing += 1;
            return;
        };
        let (first, last) = self.range.unwrap_or((stamp, stamp));
        let (first, last) = (first.min(stamp), last.max(stamp));
        self.range = Some((first, last));
        self.width = self.width.max(1);
        while (last - first) / self.width >= 80 {
            self.width *= 10;
            for (bucket, count) in std::mem::take(&mut self.buckets) {
                *self.buckets.entry(bucket.div_euclid(10)).or_default() += count;
            }
        }
        *self
            .buckets
            .entry(stamp.div_euclid(self.width))
            .or_default() += 1;
    }
}

impl Groups {
    pub(super) fn index_bytes(&self) -> usize {
        self.segments
            .iter()
            .map(|segment| segment.membership.capacity())
            .sum()
    }

    pub(super) fn covers(&self, range: Option<[i64; 2]>) -> bool {
        self.segments.iter().all(|segment| {
            segment.services.values().all(|levels| {
                levels
                    .values()
                    .all(|group| group.times.in_range(range).is_some())
            })
        })
    }

    pub(super) fn record(&mut self, position: u64, event: &Event) -> bool {
        if position >= 256 * 1024 * 1024
            || event
                .order
                .is_some_and(|stamp| stamp.unsigned_abs() > 4_000_000_000_000_000_000)
        {
            return false;
        }
        let position = position as u32;
        if self
            .segments
            .last()
            .is_none_or(|segment| segment.len == SEGMENT_ROWS)
        {
            self.segments.push(Segment::default());
        }
        let segment = self.segments.last_mut().unwrap();
        if !segment.services.contains_key(&event.service) {
            self.bytes += event.service.len();
            segment
                .services
                .insert(event.service.clone(), BTreeMap::new());
        }
        let levels = segment.services.get_mut(&event.service).unwrap();
        if !levels.contains_key(&event.level) {
            if segment.groups == 256 || self.total_groups == 8192 {
                return false;
            }
            segment.groups += 1;
            self.total_groups += 1;
            self.bytes += event.level.len();
            levels.insert(
                event.level.clone(),
                Group {
                    id: (segment.groups - 1) as u8,
                    first: position,
                    ..Group::default()
                },
            );
        }
        let group = levels.get_mut(&event.level).unwrap();
        group.count += 1;
        group.trace |= !event.trace.trim().is_empty();
        group.duration |= event.ms.is_some();
        group.times.add(event.order);
        if segment.groups > 1 {
            if segment.uniform {
                segment.membership.resize(segment.len, 0);
                segment.uniform = false;
            }
            segment.membership.push(group.id);
        } else {
            segment.uniform = true;
        }
        segment.len += 1;
        for name in event.fields.keys() {
            if group.known.len() == 64 {
                break;
            }
            if !group.known.contains_key(name) {
                self.bytes += name.len();
                group.known.insert(name.clone(), position);
            }
        }
        for (field, counts) in metrics::DEFAULTS[2..].iter().zip(&mut group.facets) {
            if let Some(value) = event.fields.get(*field).filter(|value| !value.is_empty()) {
                if let Some(total) = counts.get_mut(value) {
                    *total += 1;
                } else {
                    self.labels += 1;
                    self.bytes += value.len();
                    counts.insert(value.clone(), 1);
                }
            }
        }
        self.labels <= 32768 && self.bytes <= 8 << 20
    }

    pub(super) fn select(
        &self,
        query: &Query,
        db: &Connection,
        cancelled: &std::sync::atomic::AtomicBool,
    ) -> Fallible<Value> {
        let accepts = |key: &str, value: &str| {
            let selected = |entries: &Vec<String>| {
                !value.is_empty() && entries.iter().any(|entry| entry == value)
            };
            query.include.get(key).is_none_or(selected)
                && !query.exclude.get(key).is_some_and(selected)
        };
        let mut groups = Vec::new();
        for segment in &self.segments {
            for (service, levels) in &segment.services {
                if accepts("service", service) {
                    for (level, group) in levels {
                        if group.times.in_range(query.range) == Some(true) {
                            groups.push((service, level, group));
                        }
                    }
                }
            }
        }
        groups.sort_unstable_by_key(|entry| entry.2.first);
        let mut levels = BTreeMap::new();
        let mut level_total = 0;
        groups.retain(|&(_, level, group)| {
            level_total += group.count;
            if !level.is_empty() && (levels.len() < 25 || levels.contains_key(level)) {
                *levels.entry(level).or_insert(0u64) += group.count;
            }
            accepts("level", level)
        });
        let count: u64 = groups.iter().map(|entry| entry.2.count).sum();
        let mut known = BTreeMap::new();
        let mut facets = BTreeMap::new();
        let mut missing = 0;
        let first = groups
            .iter()
            .filter_map(|entry| entry.2.times.range.map(|range| range.0))
            .min();
        let last = groups
            .iter()
            .filter_map(|entry| entry.2.times.range.map(|range| range.1))
            .max();
        let (origin, width, size) = first
            .zip(last)
            .map_or((0, 1, 0), |(min, max)| axis(min, max));
        let mut bins = vec![BTreeMap::new(); size];
        let mut selected = vec![[0u64; 256]; self.segments.len()];
        for &(service, level, group) in &groups {
            for (name, position) in &group.known {
                let earliest = known.entry(name).or_insert(*position);
                *earliest = (*earliest).min(*position);
            }
            for (field, value) in [("level", level), ("service", service)] {
                if !value.is_empty() {
                    *facets.entry((field, value)).or_insert(0u64) += group.count;
                }
            }
            for (&field, counts) in metrics::DEFAULTS[2..].iter().zip(&group.facets) {
                for (value, total) in counts {
                    *facets.entry((field, value)).or_insert(0u64) += total;
                }
            }
            missing += group.times.missing;
            for (&bucket, total) in &group.times.buckets {
                let slot = (bucket * group.times.width - origin) / width;
                *bins[slot as usize].entry(level).or_insert(0u64) += total;
            }
            selected[group.first as usize / SEGMENT_ROWS][group.id as usize] = 1;
        }
        let mut names = known.into_iter().collect::<Vec<_>>();
        names.sort_unstable_by_key(|&(name, position)| (position, name));
        names.truncate(64);
        names.sort_unstable();
        metrics::create_facets(db)?;
        let mut insert = db.prepare("INSERT INTO facet_counts VALUES(?,?,?)")?;
        for ((field, value), total) in facets {
            insert.execute(params![field, value, total])?;
        }
        drop(insert);
        metrics::finish_facets(db)?;
        let columns = json!({
            "service":groups.iter().any(|entry| !entry.0.trim().is_empty()),
            "trace":groups.iter().any(|entry| entry.2.trace),
            "duration":groups.iter().any(|entry| entry.2.duration)
        });
        if query.range.is_some() || !query.include.is_empty() || !query.exclude.is_empty() {
            self.register_positions(db, selected, count, cancelled)?;
        }
        Ok(json!({
            "reused":true,"count":count,"hits":0,"errors":[],"levels":levels,"levelTotal":level_total,
            "columns":columns,"knownFields":privacy::public(json!(names.into_iter().map(|entry|entry.0).collect::<Vec<_>>())),
            "facets":metrics::facets(db,&[])?, "firstStamp":first,"lastStamp":last,
            "missing":missing,"origin":origin,"width":width,"bins":bins
        }))
    }

    fn register_positions(
        &self,
        db: &Connection,
        selected: Vec<[u64; 256]>,
        count: u64,
        cancelled: &std::sync::atomic::AtomicBool,
    ) -> Fallible<()> {
        let mut words = Vec::new();
        let mut prefix = Vec::new();
        let mut end = 0u32;
        if count != 0 {
            let size = self
                .segments
                .iter()
                .map(|segment| segment.len.div_ceil(64))
                .sum();
            words.reserve_exact(size);
            prefix.reserve_exact(size);
            for (segment, selected) in self.segments.iter().zip(selected) {
                if cancelled.load(std::sync::atomic::Ordering::Relaxed) {
                    return Err("已取消".into());
                }
                if selected[..segment.groups]
                    .iter()
                    .all(|value| *value == selected[0])
                {
                    for start in (0..segment.len).step_by(64) {
                        let width = (segment.len - start).min(64);
                        let bits = if selected[0] == 1 {
                            u64::MAX >> (64 - width)
                        } else {
                            0
                        };
                        words.push(bits);
                        end += bits.count_ones();
                        prefix.push(end);
                    }
                    continue;
                }
                for block in segment.membership.chunks(64) {
                    let mut bits = 0;
                    for (bit, &id) in block.iter().enumerate() {
                        bits |= selected[id as usize] << bit;
                    }
                    words.push(bits);
                    end += bits.count_ones();
                    prefix.push(end);
                }
            }
        }
        debug_assert_eq!(u64::from(end), count);
        db.create_scalar_function(
            "selected_row",
            1,
            FunctionFlags::SQLITE_DETERMINISTIC | FunctionFlags::SQLITE_UTF8,
            move |ctx| {
                let rank = ctx.get::<i64>(0)?;
                if rank <= 0 || rank > i64::from(end) {
                    return Ok(None);
                }
                let rank = rank as u32;
                let index = prefix.partition_point(|&end| end < rank);
                let mut bits = words[index];
                for _ in 0..(rank - 1 - (prefix[index] - bits.count_ones())) {
                    bits &= bits - 1;
                }
                Ok(Some(index as u64 * 64 + bits.trailing_zeros() as u64 + 1))
            },
        )?;
        Ok(())
    }
}
