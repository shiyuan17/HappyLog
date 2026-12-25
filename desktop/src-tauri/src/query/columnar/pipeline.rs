use super::*;
#[derive(Default)]
struct Cell {
    count: usize,
    numbers: Vec<f64>,
}
impl Cell {
    fn finish(mut self, name: &str) -> Value {
        if name == "count" {
            return json!(self.count);
        }
        if self.numbers.is_empty() {
            return Value::Null;
        }
        match name {
            "avg" | "sum" => {
                let mut total = 0.;
                let mut correction = 0.;
                for &value in &self.numbers {
                    let next = total + value;
                    correction += if total.abs() > value.abs() {
                        (total - next) + value
                    } else {
                        (value - next) + total
                    };
                    total = next;
                }
                if correction.is_finite() {
                    total += correction
                }
                json!(if name == "avg" {
                    total / self.numbers.len() as f64
                } else {
                    total
                })
            }
            "min" => json!(self.numbers.into_iter().reduce(f64::min)),
            "max" => json!(self.numbers.into_iter().reduce(f64::max)),
            _ => {
                self.numbers.sort_unstable_by(f64::total_cmp);
                json!(metrics::percentile(
                    &self.numbers,
                    name[1..].parse().unwrap()
                ))
            }
        }
    }
}
type Groups = HashMap<Vec<Option<String>>, Vec<Cell>>;
impl ColumnarResult {
    pub(in crate::query) fn pipeline(
        &self,
        pipe: &filter::Pipeline,
        cancel: &AtomicBool,
    ) -> Result<Value> {
        let empty = || {
            pipe.aggregates
                .iter()
                .map(|_| Cell::default())
                .collect::<Vec<_>>()
        };
        let protected = pipe
            .aggregates
            .iter()
            .map(|agg| agg.field.as_deref().is_some_and(privacy::sensitive))
            .collect::<Vec<_>>();
        let batches = self
            .selection
            .par_iter()
            .enumerate()
            .map(|(index, selection)| {
                let part = &self.base.parts[index].1;
                let mut groups = Groups::new();
                let mut previous = Vec::new();
                let mut target = None;
                let mut ids = Vec::new();
                for row in selection.rows(part.rows) {
                    if row % 1024 == 0 && cancel.load(Relaxed) {
                        return Err("已取消".into());
                    }
                    ids.clear();
                    for name in &pipe.groups {
                        ids.push(field(name).map_or(row, |id| part.columns[id].codes.get(row)));
                    }
                    if target.is_none() || ids != previous {
                        previous.clone_from(&ids);
                        let key = pipe
                            .groups
                            .iter()
                            .map(|name| match field(name) {
                                Some(id) => part
                                    .value(id, row)
                                    .map(|value| privacy::display(name, value)),
                                None => part
                                    .duration(row)
                                    .map(|value| privacy::display(name, &value.to_string())),
                            })
                            .collect::<Vec<_>>();
                        target = Some(key);
                    }
                    let cells = if groups.contains_key(target.as_ref().unwrap()) {
                        groups.get_mut(target.as_ref().unwrap()).unwrap()
                    } else {
                        groups
                            .entry(target.as_ref().unwrap().clone())
                            .or_insert_with(empty)
                    };
                    for ((agg, cell), &sensitive) in
                        pipe.aggregates.iter().zip(cells).zip(&protected)
                    {
                        let Some(name) = &agg.field else {
                            cell.count += 1;
                            continue;
                        };
                        let number = if let Some(id) = field(name) {
                            let Some(text) = part.value(id, row) else {
                                continue;
                            };
                            filter::number(text)
                        } else {
                            let Some(value) = part.duration(row) else {
                                continue;
                            };
                            Some(value)
                        };
                        cell.count += 1;
                        if agg.name != "count"
                            && !sensitive
                            && let Some(value) = number.filter(|number| number.is_finite())
                        {
                            cell.numbers.push(value)
                        }
                    }
                }
                Ok(groups)
            })
            .collect::<Result<Vec<_>>>()?;
        let mut merged = BTreeMap::new();
        if pipe.groups.is_empty() {
            merged.insert(Vec::new(), empty());
        }
        for batch in batches {
            for (key, cells) in batch {
                let target = merged.entry(key).or_insert_with(empty);
                for (left, right) in target.iter_mut().zip(cells) {
                    left.count += right.count;
                    left.numbers.extend(right.numbers)
                }
            }
        }
        let mut rows = merged
            .into_iter()
            .map(|(group, cells)| {
                group
                    .into_iter()
                    .map(|item| json!(item))
                    .chain(
                        cells
                            .into_iter()
                            .zip(&pipe.aggregates)
                            .map(|(cell, agg)| cell.finish(&agg.name)),
                    )
                    .collect::<Vec<Value>>()
            })
            .collect::<Vec<_>>();
        rows.sort_by(|left, right| {
            let (left, right) = (&left[pipe.order], &right[pipe.order]);
            let null = left.is_null().cmp(&right.is_null());
            if null.is_ne() {
                return null;
            }
            let order = if let (Some(left), Some(right)) = (left.as_f64(), right.as_f64()) {
                left.total_cmp(&right)
            } else {
                left.as_str().cmp(&right.as_str())
            };
            if pipe.asc { order } else { order.reverse() }
        });
        let groups = rows.len();
        rows.truncate(2000);
        let columns = pipe
            .groups
            .iter()
            .chain(pipe.aggregates.iter().map(|agg| &agg.label))
            .collect::<Vec<_>>();
        Ok(privacy::public(
            json!({"columns":columns,"rows":rows,"groups":groups,"truncated":groups>2000}),
        ))
    }
}
