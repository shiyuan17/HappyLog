use super::{Fallible, Query};
use rayon::prelude::*;
use rusqlite::{Connection, functions::FunctionFlags};
use std::sync::{
    Arc, Mutex, OnceLock,
    atomic::{AtomicBool, Ordering::Relaxed},
};

#[derive(Default)]
pub(super) struct NumericOrder(Mutex<Option<Permutation>>);

struct Permutation {
    directions: (bool, bool),
    rows: Arc<Vec<u32>>,
}

struct SortKey {
    duration: f64,
    stamp: i64,
    untimed: bool,
    row: u32,
}

impl NumericOrder {
    pub(super) fn index_bytes(&self) -> usize {
        self.0
            .try_lock()
            .ok()
            .and_then(|guard| {
                guard
                    .as_ref()
                    .map(|order| order.rows.capacity() * size_of::<u32>())
            })
            .unwrap_or_default()
    }

    pub(super) fn install(
        &self,
        db: &Connection,
        query: &Query,
        count: u64,
        cancelled: &AtomicBool,
    ) -> Fallible<Option<super::Window>> {
        if query.sort != "duration"
            || !matches!(query.second.as_str(), "" | "time")
            || count > (640 << 20) / (size_of::<SortKey>() + size_of::<u32>()) as u64
        {
            return Ok(None);
        }
        let Ok(mut slot) = self.0.try_lock() else {
            return Ok(None);
        };
        let directions = (query.desc, query.second_desc);
        let order =
            if let Some(cached) = slot.as_ref().filter(|entry| entry.directions == directions) {
                cached.rows.clone()
            } else {
                let mut keys = Vec::new();
                let mut ids = Vec::new();
                if keys.try_reserve_exact(count as usize).is_err()
                    || ids.try_reserve_exact(count as usize).is_err()
                {
                    return Ok(None);
                }
                let mut select =
                    db.prepare("SELECT rowid,ms,stamp FROM base.matches ORDER BY rowid")?;
                let mut rows = select.query([])?;
                while let Some(row) = rows.next()? {
                    let duration = row
                        .get::<_, Option<f64>>(1)?
                        .map_or(
                            f64::INFINITY,
                            |value| if query.desc { -value } else { value },
                        );
                    let stamp = row.get::<_, Option<i64>>(2)?;
                    let time = stamp.unwrap_or_default();
                    keys.push(SortKey {
                        duration,
                        untimed: stamp.is_none(),
                        stamp: if query.second_desc { !time } else { time },
                        row: row.get(0)?,
                    });
                }
                if keys.len() as u64 != count {
                    return Err("缓存计数不一致，请重新查询".into());
                }
                keys.par_sort_unstable_by(|left, right| {
                    left.duration
                        .partial_cmp(&right.duration)
                        .unwrap()
                        .then_with(|| {
                            (left.untimed, left.stamp, left.row).cmp(&(
                                right.untimed,
                                right.stamp,
                                right.row,
                            ))
                        })
                });
                if cancelled.load(Relaxed) {
                    return Err("已取消".into());
                }
                ids.extend(keys.iter().map(|key| key.row));
                let rows = Arc::new(ids);
                *slot = Some(Permutation {
                    directions,
                    rows: rows.clone(),
                });
                rows
            };
        let rows = order.clone();
        db.create_scalar_function(
            "duration_row",
            1,
            FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC,
            move |ctx| {
                let rank = ctx.get::<i64>(0)?;
                Ok(usize::try_from(rank)
                    .ok()
                    .and_then(|index| index.checked_sub(1))
                    .and_then(|index| order.get(index).copied()))
            },
        )?;
        Ok(Some(Box::new(move |start, limit| {
            rows.iter()
                .skip(start)
                .take(limit)
                .map(|&id| u64::from(id))
                .collect()
        })))
    }
}

#[derive(Default)]
pub(super) struct Sparse {
    values: Vec<(u64, f64, Option<i64>)>,
    last_missing: Option<(bool, Option<i64>)>,
    orders: [OnceLock<Arc<Vec<u64>>>; 2],
}

impl Sparse {
    fn missing_position(&self, rank: u64) -> (u64, usize) {
        let mut low = 0;
        let mut high = self.values.len();
        while low < high {
            let mid = (low + high) / 2;
            if self.values[mid].0 <= rank + mid as u64 {
                low = mid + 1;
            } else {
                high = mid;
            }
        }
        (rank + low as u64, low)
    }

    pub(super) fn record(&mut self, rowid: u64, duration: Option<f64>, stamp: Option<i64>) -> bool {
        if let Some(duration) = duration {
            if self.values.len() >= 262_144 {
                return false;
            }
            self.values.push((rowid, duration, stamp));
        } else {
            let key = (stamp.is_none(), stamp);
            if self.last_missing.is_some_and(|last| last > key) {
                return false;
            }
            self.last_missing = Some(key);
        }
        true
    }

    pub(super) fn supports(&self, query: &Query, count: u64) -> bool {
        query.sort == "duration"
            && matches!(query.second.as_str(), "" | "time")
            && !query.second_desc
            && (self.values.len() as u64) * 10 <= count
    }

    pub(super) fn install(
        self: &Arc<Self>,
        db: &Connection,
        desc: bool,
        count: u64,
    ) -> Fallible<super::Window> {
        let ordered = self.orders[usize::from(desc)]
            .get_or_init(|| {
                let mut keys = self.values.clone();
                keys.sort_unstable_by(|left, right| {
                    let order = left.1.partial_cmp(&right.1).unwrap();
                    (if desc { order.reverse() } else { order }).then_with(|| {
                        (left.2.is_none(), left.2, left.0).cmp(&(
                            right.2.is_none(),
                            right.2,
                            right.0,
                        ))
                    })
                });
                Arc::new(keys.into_iter().map(|key| key.0).collect())
            })
            .clone();
        let sparse = self.clone();
        let values = self.clone();
        let rows = ordered.clone();
        db.create_scalar_function(
            "duration_row",
            1,
            FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC,
            move |ctx| {
                let rank = ctx.get::<i64>(0)?;
                if rank <= 0 || rank as u64 > count {
                    return Ok(None);
                }
                let rank = rank as u64;
                if rank <= ordered.len() as u64 {
                    return Ok(Some(ordered[rank as usize - 1]));
                }
                let missing_rank = rank - ordered.len() as u64;
                Ok(Some(sparse.missing_position(missing_rank).0))
            },
        )?;
        Ok(Box::new(move |start, limit| {
            if start as u64 >= count {
                return Vec::new();
            }
            let mut result: Vec<_> = rows.iter().skip(start).take(limit).copied().collect();
            if result.len() < limit {
                let missing = start.saturating_sub(rows.len()) as u64 + 1;
                let (mut id, index) = values.missing_position(missing);
                let mut excluded = values.values[index..].iter().peekable();
                while id <= count && result.len() < limit {
                    if excluded.peek().is_some_and(|item| item.0 == id) {
                        excluded.next();
                    } else {
                        result.push(id);
                    }
                    id += 1;
                }
            }
            result
        }))
    }
}
