use super::*;
const NULL: u64 = u64::MAX;

#[derive(Default, Clone, Copy)]
struct Key {
    first: u64,
    second: u64,
    row: Row,
}
fn radix(keys: &mut [Key], scratch: &mut [Key], bits: u32, cancel: &AtomicBool) -> Result<()> {
    if cancel.load(Relaxed) {
        return Err("已取消".into());
    }
    if keys.len() < 512 || bits == 0 {
        keys.sort_unstable_by_key(|key| (key.first, key.second, key.row));
        return Ok(());
    }
    let mut shift = bits - 8;
    let mut counts = [0usize; 256];
    loop {
        for key in keys.iter() {
            counts[(key.first >> shift) as u8 as usize] += 1
        }
        if !counts.contains(&keys.len()) {
            break;
        }
        if shift == 0 {
            keys.par_sort_unstable_by_key(|key| (key.second, key.row));
            return Ok(());
        }
        counts.fill(0);
        shift -= 8
    }
    let mut offset = 0;
    let mut cursors = counts.map(|count| {
        let start = offset;
        offset += count;
        start
    });
    for key in keys.iter() {
        let cursor = &mut cursors[(key.first >> shift) as u8 as usize];
        scratch[*cursor] = *key;
        *cursor += 1
    }
    keys.copy_from_slice(scratch);
    let mut chunks = Vec::with_capacity(256);
    let mut tail = keys;
    let mut buffer = scratch;
    for count in counts.into_iter().filter(|&count| count > 0) {
        let (bucket, rest) = tail.split_at_mut(count);
        let (space, remain) = buffer.split_at_mut(count);
        tail = rest;
        buffer = remain;
        if count > 1 {
            chunks.push((bucket, space))
        }
    }
    chunks
        .into_par_iter()
        .try_for_each(|(bucket, space)| radix(bucket, space, shift, cancel))
}
impl ColumnarResult {
    pub(super) fn sort(&self, query: &Query, cancel: &AtomicBool) -> Result<Arc<Vec<Row>>> {
        let secondary = if query.second.is_empty() && query.sort != "time" {
            "time"
        } else {
            &query.second
        };
        let signature = serde_json::to_string(&(
            &query.sort,
            query.desc,
            secondary,
            query.second_desc,
            &query.include,
            &query.exclude,
            query.range,
            &query.expression,
            &query.pins,
            &query.after_lines,
        ))
        .unwrap();
        if let Some((_, order)) = self
            .base
            .orders
            .lock()
            .unwrap()
            .iter()
            .find(|(key, _)| key == &signature)
        {
            return Ok(order.clone());
        }
        let ranks = |name: &str| {
            let mut labels = std::collections::BTreeSet::new();
            if matches!(name, "service" | "trace") {
                let index = field(name).unwrap();
                for (_, segment) in &self.base.parts {
                    labels.extend(
                        segment.columns[index]
                            .labels
                            .iter()
                            .flatten()
                            .map(String::as_str),
                    )
                }
            }
            labels
                .into_iter()
                .enumerate()
                .map(|(id, name)| (name, id as u64 + 1))
                .collect::<HashMap<_, _>>()
        };
        let primary = ranks(&query.sort);
        let other = ranks(secondary);
        let sparse = query.sort == "duration"
            && self
                .base
                .parts
                .iter()
                .map(|(_, segment)| segment.ms_count)
                .sum::<usize>()
                < self.len() / 8;
        let batches = self
            .selection
            .par_iter()
            .enumerate()
            .map(|(index, selected)| {
                let part = &self.base.parts[index].1;
                let mut keys = Vec::with_capacity(selected.count);
                let extract = |row: usize, name: &str, desc: bool, labels: &HashMap<&str, u64>| {
                    let number = match name {
                        "time" => part
                            .time(row)
                            .map(|time| time.clamp(i64::MIN + 1, i64::MAX - 1) as u64 ^ (1 << 63)),
                        "duration" => part.duration(row).map(|value| {
                            let value = if value == 0.0 { 0.0 } else { value };
                            let bits = value.to_bits();
                            let mask = if (bits >> 63) != 0 { u64::MAX } else { 1 << 63 };
                            bits ^ mask
                        }),
                        "level" => part
                            .value(0, row)
                            .and_then(|level| {
                                ["TRACE", "DEBUG", "INFO", "WARN", "ERROR", "FATAL"]
                                    .iter()
                                    .position(|&word| word == level)
                            })
                            .map(|rank| rank as u64 + 1),
                        "service" | "trace" => part
                            .value(field(name).unwrap(), row)
                            .map(|label| labels[label]),
                        _ => None,
                    };
                    number.map_or(NULL, |value| if desc { !value } else { value })
                };
                for row in selected.rows(part.rows) {
                    if row % 2048 == 0 && cancel.load(Relaxed) {
                        return Err("已取消".into());
                    }
                    let first = extract(row, &query.sort, query.desc, &primary);
                    let second = extract(row, secondary, query.second_desc, &other);
                    keys.push(Key {
                        first,
                        second,
                        row: Row {
                            part: index as u32,
                            local: row as u32,
                        },
                    })
                }
                Ok(keys)
            })
            .collect::<Result<Vec<_>>>()?;
        let mut keys = Vec::with_capacity(self.len());
        for batch in batches {
            keys.extend(batch)
        }
        if sparse && keys.is_sorted_by_key(|key| key.second) {
            let mut present = keys
                .iter()
                .copied()
                .filter(|key| key.first != NULL)
                .collect::<Vec<_>>();
            present.par_sort_unstable_by_key(|key| (key.first, key.second, key.row));
            keys.retain(|key| key.first == NULL);
            present.append(&mut keys);
            keys = present;
        } else if matches!(query.sort.as_str(), "time" | "duration") {
            let mut scratch = vec![Key::default(); keys.len()];
            radix(&mut keys, &mut scratch, 64, cancel)?;
        } else {
            keys.par_sort_unstable_by_key(|key| (key.first, key.second, key.row))
        }
        let order = Arc::new(keys.into_iter().map(|key| key.row).collect::<Vec<_>>());
        let mut orders = self.base.orders.lock().unwrap();
        if orders.len() >= 2 {
            orders.remove(0);
        }
        orders.push((signature, order.clone()));
        Ok(order)
    }
}
