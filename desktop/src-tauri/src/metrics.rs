use crate::{
    Event, Library, Mark, Result, Source,
    filter::{self, Pipeline},
    privacy,
    query::{Fallible, Output},
};
use rusqlite::{
    Connection,
    functions::{Aggregate, Context, FunctionFlags},
    params,
    types::Value as Cell,
};
use serde_json::{Value, json};
use std::cmp::Ordering;
use std::collections::{BTreeMap, BinaryHeap};
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, Ordering::Relaxed},
};

pub(crate) fn percentile(sorted: &[f64], percent: usize) -> Option<f64> {
    sorted
        .get((sorted.len() * percent).div_ceil(100).saturating_sub(1))
        .copied()
}
struct Quantile(usize);
impl Aggregate<Vec<f64>, Option<f64>> for Quantile {
    fn init(&self, _: &mut Context<'_>) -> rusqlite::Result<Vec<f64>> {
        Ok(Vec::new())
    }
    fn step(&self, ctx: &mut Context<'_>, values: &mut Vec<f64>) -> rusqlite::Result<()> {
        if let Some(value) = ctx.get::<Option<f64>>(0)? {
            values.push(value)
        }
        Ok(())
    }
    fn finalize(
        &self,
        _: &mut Context<'_>,
        values: Option<Vec<f64>>,
    ) -> rusqlite::Result<Option<f64>> {
        let mut values = values.unwrap_or_default();
        values.sort_unstable_by(f64::total_cmp);
        Ok(percentile(&values, self.0))
    }
}
impl Pipeline {
    pub fn init(&self, db: &Connection) -> Fallible<String> {
        for percent in [50, 95, 99] {
            db.create_aggregate_function(
                format!("p{percent}").as_str(),
                1,
                FunctionFlags::SQLITE_UTF8,
                Quantile(percent),
            )?;
        }
        let size = self.groups.len() + self.aggregates.len();
        let columns = (0..size)
            .map(|index| format!("col{index}"))
            .collect::<Vec<_>>()
            .join(",");
        db.execute_batch(&format!("CREATE TABLE samples({columns})"))?;
        Ok(format!(
            "INSERT INTO samples VALUES({})",
            vec!["?"; size].join(",")
        ))
    }
    pub fn record(&self, db: &Connection, sql: &str, event: &Event) -> Fallible<()> {
        let keys = self.groups.iter().map(|field| {
            Cell::from(filter::value(event, field).map(|value| privacy::display(field, &value)))
        });
        let values = self.aggregates.iter().map(|agg| {
            let Some(field) = &agg.field else {
                return Cell::Integer(1);
            };
            let value = filter::value(event, field);
            if agg.name == "count" {
                Cell::from(value.map(|_| 1))
            } else {
                Cell::from(
                    value
                        .filter(|_| !privacy::sensitive(field))
                        .and_then(|value| filter::number(&value))
                        .filter(|num| num.is_finite()),
                )
            }
        });
        db.prepare_cached(sql)?
            .execute(rusqlite::params_from_iter(keys.chain(values)))?;
        Ok(())
    }
    pub fn table(&self, db: &Connection) -> Fallible<Value> {
        let keys = (0..self.groups.len())
            .map(|index| format!("col{index}"))
            .collect::<Vec<_>>();
        let group = if keys.is_empty() {
            String::new()
        } else {
            format!("GROUP BY {}", keys.join(","))
        };
        let expressions =
            keys.into_iter()
                .chain(
                    self.aggregates.iter().enumerate().map(|(index, agg)| {
                        format!("{}(col{})", agg.name, index + self.groups.len())
                    }),
                )
                .collect::<Vec<_>>()
                .join(",");
        let columns = self
            .groups
            .iter()
            .chain(self.aggregates.iter().map(|agg| &agg.label))
            .collect::<Vec<_>>();
        let mut statement=db.prepare(&format!("SELECT {expressions},count(*) OVER() FROM samples {group} ORDER BY {} {} NULLS LAST LIMIT 2000",self.order+1,if self.asc{"ASC"}else{"DESC"}))?;
        let mut records = statement.query([])?;
        let mut groups = 0usize;
        let mut rows = vec![];
        while let Some(row) = records.next()? {
            groups = row.get(columns.len())?;
            let mut values = vec![];
            for index in 0..columns.len() {
                values.push(match row.get::<_, Cell>(index)? {
                    Cell::Integer(number) => json!(number),
                    Cell::Real(number) => json!(number),
                    Cell::Text(text) => json!(text),
                    _ => Value::Null,
                })
            }
            rows.push(values);
        }
        Ok(privacy::public(
            json!({"columns":columns,"rows":rows,"groups":groups,"truncated":groups>2000}),
        ))
    }
}

pub(crate) const DEFAULTS: [&str; 5] = ["level", "service", "status", "kind", "type"];
pub(crate) fn record_facets(db: &Connection, fields: &[String], event: &Event) -> Fallible<()> {
    for field in fields {
        let mut values = std::collections::BTreeSet::new();
        filter::any_value(event, field, |value| {
            values.insert(privacy::display(field, value));
            false
        });
        for value in values {
            db.prepare_cached("INSERT INTO facet_items VALUES(?,?)")?
                .execute(params![field, value])?;
        }
    }
    Ok(())
}
pub(crate) fn index_facets(db: &Connection) -> Fallible<()> {
    create_facets(db)?;
    db.execute_batch(
        "INSERT INTO facet_counts SELECT field,val,count(*) FROM facet_items GROUP BY field,val;",
    )?;
    for field in DEFAULTS {
        db.execute_batch(&format!("INSERT INTO facet_counts SELECT '{field}',{field},count(*) FROM matches WHERE {field}<>'' GROUP BY {field}"))?;
    }
    finish_facets(db)
}
pub(crate) fn create_facets(db: &Connection) -> Fallible<()> {
    db.execute_batch("CREATE TABLE facet_counts(field TEXT,val TEXT,total INTEGER,PRIMARY KEY(field,val)) WITHOUT ROWID;")?;
    Ok(())
}
pub(crate) fn finish_facets(db: &Connection) -> Fallible<()> {
    db.execute_batch("CREATE INDEX facet_top ON facet_counts(field,total DESC,val);")?;
    register_facet_search(db)
}
pub(crate) fn register_facet_search(db: &Connection) -> Fallible<()> {
    db.create_scalar_function("has_text", 2, FunctionFlags::SQLITE_UTF8, |ctx| {
        Ok(ctx
            .get::<String>(0)?
            .to_lowercase()
            .contains(&ctx.get::<String>(1)?))
    })?;
    Ok(())
}
pub(crate) fn append_facets(db: &Connection, fields: &[String], event: &Event) -> Fallible<()> {
    let mut update = db.prepare_cached(
        "INSERT INTO facet_counts VALUES(?,?,1) ON CONFLICT(field,val) DO UPDATE SET total=total+1",
    )?;
    for field in DEFAULTS {
        if let Some(value) = filter::value(event, field).filter(|text| !text.is_empty()) {
            update.execute(params![field, value])?;
        }
    }
    let previous: i64 = db.query_row(
        "SELECT coalesce(max(rowid),0) FROM facet_items",
        [],
        |row| row.get(0),
    )?;
    record_facets(db, fields, event)?;
    if !fields.is_empty() {
        db.prepare_cached("INSERT INTO facet_counts SELECT field,val,1 FROM facet_items WHERE rowid>? ON CONFLICT(field,val) DO UPDATE SET total=total+1")?.execute([previous])?;
    }
    Ok(())
}
fn facet(db: &Connection, field: &str, prefix: &str, limit: usize) -> Fallible<Value> {
    let mut statement=db.prepare_cached("SELECT val,total FROM facet_counts WHERE field=? AND (?2='' OR has_text(val,?2)) ORDER BY total DESC,val LIMIT ?3")?;
    let mut rows = statement.query(params![field, prefix.to_lowercase(), limit])?;
    let mut values = vec![];
    while let Some(row) = rows.next()? {
        values.push(json!([
            privacy::display(field, &row.get::<_, String>(0)?),
            row.get::<_, usize>(1)?
        ]))
    }
    Ok(json!(values))
}
pub(crate) fn facets(db: &Connection, fields: &[String]) -> Fallible<Value> {
    let mut facets = json!({});
    for field in DEFAULTS
        .into_iter()
        .chain(fields.iter().map(String::as_str))
    {
        facets[field] = facet(db, field, "", 25)?;
    }
    Ok(facets)
}
impl Library {
    pub(crate) fn result(&self, token: u64) -> Result<std::sync::MutexGuard<'_, Output>> {
        let (_, output) = self.queries[0]
            .current
            .as_ref()
            .filter(|(current, _)| *current == token)
            .ok_or("结果已更新")?;
        Ok(output.lock().unwrap())
    }
    pub fn facet_values(
        &self,
        token: u64,
        field: &str,
        prefix: &str,
        limit: usize,
    ) -> Result<Value> {
        self.prepare_facets(token)?(field, prefix, limit)
    }
    pub fn prepare_facets(
        &self,
        token: u64,
    ) -> Result<impl FnOnce(&str, &str, usize) -> Result<Value> + Send + use<>> {
        let (_, output) = self.queries[0]
            .current
            .as_ref()
            .filter(|(active, _)| *active == token)
            .ok_or("结果已更新")?;
        let output = output.clone();
        Ok(move |field: &str, prefix: &str, limit: usize| {
            let output = output.lock().unwrap();
            let limit = if limit == 0 { 50 } else { limit.min(200) };
            if let Some(columns) = &output.columns
                && let Some(values) = columns.facet(field, prefix, limit)
            {
                return Ok(values);
            }
            if output.summary["facets"].get(field).is_some() {
                return facet(&output.db, field, prefix, limit).map_err(|err| err.to_string());
            }
            let mut counts = BTreeMap::new();
            let keyword = prefix.to_lowercase();
            output
                .visit(|event| {
                    let mut seen = std::collections::BTreeSet::new();
                    filter::any_value(&event, field, |value| {
                        let text = privacy::display(field, value);
                        if text.to_lowercase().contains(&keyword) && seen.insert(text.clone()) {
                            *counts.entry(text).or_insert(0usize) += 1;
                        }
                        false
                    });
                    Ok(())
                })
                .map_err(|err| err.to_string())?;
            let mut values = counts.into_iter().collect::<Vec<_>>();
            values.sort_by_key(|(_, count)| std::cmp::Reverse(*count));
            values.truncate(limit);
            Ok(json!(values))
        })
    }
    pub fn query_metrics(
        &self,
        token: u64,
        field: &str,
        group_by: Option<&str>,
        top_n: usize,
    ) -> Result<Value> {
        self.prepare_metrics(token)?
            .run(field, group_by, top_n, &AtomicBool::new(false))
    }

    pub fn prepare_metrics(&self, token: u64) -> Result<MetricsPlan> {
        let (_, output) = self.queries[0]
            .current
            .as_ref()
            .filter(|(current, _)| *current == token)
            .ok_or("结果已更新")?;
        let snapshot = output.lock().unwrap();
        let summary = &snapshot.summary;
        Ok(MetricsPlan {
            output: output.clone(),
            sources: snapshot.sources.clone(),
            count: summary["count"].as_u64().unwrap_or_default(),
            origin: summary["origin"].as_i64().unwrap_or_default(),
            width: summary["width"].as_i64().unwrap_or(1),
            bins: summary["bins"].as_array().map_or(0, Vec::len),
            untimed: summary["missing"].as_u64().unwrap_or_default() > 0,
        })
    }
}

pub struct MetricsPlan {
    output: Arc<Mutex<Output>>,
    sources: Vec<Arc<Source>>,
    count: u64,
    origin: i64,
    width: i64,
    bins: usize,
    untimed: bool,
}

impl MetricsPlan {
    fn visit(
        &self,
        cancelled: &AtomicBool,
        visit: impl FnMut(Event) -> Fallible<()>,
    ) -> Fallible<()> {
        let mut cursor = 0u64;
        let mut positions = Vec::new().into_iter();
        Output::visit_positions(
            &self.sources,
            || {
                if cancelled.load(Relaxed) {
                    return Err("指标计算已取消".into());
                }
                if positions.len() == 0 && cursor < self.count {
                    let output = self.output.lock().unwrap();
                    let limit = (self.count - cursor).min(1024);
                    if let Some(columns) = &output.columns {
                        positions = columns
                            .positions(cursor as usize, limit as usize)
                            .collect::<Vec<_>>()
                            .into_iter();
                    } else {
                        let mut statement = output.db.prepare_cached(
                    "SELECT source,line,offset FROM ranked WHERE rowid>? ORDER BY rowid LIMIT ?",
                )?;

                        positions = statement
                            .query_map(params![cursor, limit], |row| {
                                Ok((
                                    row.get(0)?,
                                    Mark {
                                        line: row.get(1)?,
                                        offset: row.get(2)?,
                                    },
                                ))
                            })?
                            .collect::<rusqlite::Result<Vec<_>>>()?
                            .into_iter();
                    }
                    if positions.len() as u64 != limit {
                        return Err("记录位置失效，请重新查询".into());
                    }
                    cursor += limit;
                }
                Ok(positions.next())
            },
            visit,
        )
    }

    pub fn run(
        &self,
        field: &str,
        group_by: Option<&str>,
        top_n: usize,
        cancelled: &AtomicBool,
    ) -> Result<Value> {
        let field = if field.is_empty() { "duration" } else { field };
        let group = group_by
            .filter(|field| !field.is_empty())
            .unwrap_or("service");
        if privacy::sensitive(field) {
            return Err("敏感字段不可用于数值分析".into());
        }
        let origin = self.origin;
        let width = self.width;
        let top_n = top_n.clamp(1, 100);
        let histogram_enabled = ["duration", "latency", "elapsed", "took", "cost", "ms"]
            .iter()
            .any(|marker| field.to_ascii_lowercase().contains(marker));
        let mut bins = vec![BoundedSample::default(); self.bins];
        let mut outcomes = vec![OutcomeBin::default(); bins.len()];
        let mut groups = BTreeMap::<String, BoundedSample>::new();
        let mut http_operations = BTreeMap::<String, BoundedSample>::new();
        let mut sql_operations = BTreeMap::<String, BoundedSample>::new();
        let mut omitted_operations = 0usize;
        let mut omitted_groups = 0usize;
        let mut matched = 0u64;
        let mut timed_matched = 0u64;
        let mut valid = 0u64;
        let mut invalid = 0u64;
        let mut missing = 0u64;
        let mut histogram = Histogram::default();
        let mut heatmap = vec![[0u64; 4]; bins.len()];
        let mut slowest = BinaryHeap::<SlowItem>::new();
        let mut outcome_total = OutcomeBin::default();

        let columns = self.output.lock().unwrap().columns.clone();
        if matches!(field, "duration" | "ms")
            && let Some(columns) = columns
            && let Some(group_id) = columns.metric_group(group)
        {
            use rayon::prelude::*;
            for source in &self.sources {
                source.check()?
            }
            let chunk = 65536;
            let blocks = (self.count as usize).div_ceil(chunk);
            for start in (0..blocks).step_by(16) {
                let batches = (start..blocks.min(start + 16))
                    .into_par_iter()
                    .map(|index| {
                        let mut batch = MetricBatch::new(self.bins);
                        for position in
                            index * chunk..(self.count as usize).min((index + 1) * chunk)
                        {
                            if position % 1024 == 0 && cancelled.load(Relaxed) {
                                return Err("指标计算已取消".to_owned());
                            }
                            let row = columns.metric(position, group_id);
                            batch.total.total += 1;
                            batch.total.counts.add_code(row.outcome);
                            let slot = row
                                .stamp
                                .map(|stamp| (stamp.saturating_sub(origin) / width).max(0) as usize)
                                .filter(|&slot| slot < self.bins);
                            if let Some(slot) = slot {
                                batch.outcomes[slot].counts.add_code(row.outcome);
                                batch.outcomes[slot].total += 1;
                            }
                            let Some(value) = row.ms else { continue };
                            batch.candidates.push((value, position));
                            batch.histogram.push(value);
                            if let Some(slot) = slot {
                                batch.samples[slot].push(value);
                                let band = usize::from(value >= 25.)
                                    + usize::from(value >= 100.)
                                    + usize::from(value >= 1000.);
                                batch.heatmap[slot][band] += 1
                            }
                            batch.groups.push(row.group, value);
                            if let Some((kind, label)) = row.operation {
                                if kind == "route" {
                                    batch.http.push(label, value)
                                } else {
                                    batch.sql.push(label, value)
                                }
                            }
                        }
                        Ok(batch)
                    })
                    .collect::<Result<Vec<_>>>()?;
                for batch in batches {
                    matched += batch.total.total;
                    outcome_total.add(&batch.total);
                    valid += batch.candidates.len() as u64;
                    missing += batch.total.total - batch.candidates.len() as u64;
                    for (index, outcome) in batch.outcomes.iter().enumerate() {
                        timed_matched += outcome.total;
                        outcomes[index].add(outcome);
                        for &value in &batch.samples[index] {
                            bins[index].push(value)
                        }
                        for (count, local) in heatmap[index].iter_mut().zip(batch.heatmap[index]) {
                            *count += local
                        }
                    }
                    for (total, local) in histogram.counts.iter_mut().zip(batch.histogram.counts) {
                        *total += local
                    }
                    omitted_groups += batch.groups.merge(group, &mut groups);
                    omitted_operations += batch.http.merge("route", &mut http_operations)
                        + batch.sql.merge("sql", &mut sql_operations);
                    for (value, position) in batch.candidates {
                        if slowest.len() == top_n {
                            if value <= slowest.peek().unwrap().value {
                                continue;
                            }
                            slowest.pop();
                        }
                        slowest.push(SlowItem {
                            value,
                            sequence: position as u64,
                            data: Value::Null,
                        })
                    }
                }
            }
            slowest=slowest.into_iter().map(|mut item|{
let row=columns.metric(item.sequence as usize,group_id);
item.data=json!({"value":item.value,"id":self.sources[row.source].id,"line":row.line,"stamp":row.stamp,"service":privacy::display("service",row.service),"trace":privacy::display("trace",row.trace),"kind":privacy::display("kind",row.kind),"status":row.status});
item
}).collect();
        } else {
            self.visit(cancelled, |event| {
                matched += 1;
                let outcome = OutcomeBin::from_event(&event);
                outcome_total.add(&outcome);
                if let Some(stamp) = event.order
                    && let Some(bin) =
                        outcomes.get_mut((stamp.saturating_sub(origin) / width).max(0) as usize)
                {
                    bin.add(&outcome);
                    timed_matched += 1;
                }
                let Some(value) =
                    filter::value(&event, field).and_then(|value| filter::number(&value))
                else {
                    missing += 1;
                    return Ok(());
                };
                if !value.is_finite() || histogram_enabled && value < 0. {
                    invalid += 1;
                    return Ok(());
                }
                valid += 1;
                let label = filter::value(&event, group).unwrap_or_else(|| "—".into());
                let label = privacy::display(group, &label);
                if groups.contains_key(&label) {
                    groups.entry(label.clone()).or_default().push(value);
                } else if groups.len() < MAX_METRIC_GROUPS {
                    let mut sample = BoundedSample::default();
                    sample.push(value);
                    groups.insert(label.clone(), sample);
                } else {
                    omitted_groups += 1;
                }
                if let Some(stamp) = event.order
                    && let Some(bin) =
                        bins.get_mut((stamp.saturating_sub(origin) / width).max(0) as usize)
                {
                    bin.push(value);
                    if histogram_enabled {
                        let band = if value < 25. {
                            0
                        } else if value < 100. {
                            1
                        } else if value < 1_000. {
                            2
                        } else {
                            3
                        };
                        heatmap[(stamp.saturating_sub(origin) / width).max(0) as usize][band] += 1;
                    }
                }
                if histogram_enabled {
                    histogram.push(value);
                }
                if let Some((kind, label)) = operation_of(&event) {
                    let operations = if kind == "http" {
                        &mut http_operations
                    } else {
                        &mut sql_operations
                    };
                    if operations.contains_key(&label) {
                        operations.entry(label).or_default().push(value);
                    } else if operations.len() < MAX_METRIC_GROUPS {
                        let mut sample = BoundedSample::default();
                        sample.push(value);
                        operations.insert(label, sample);
                    } else {
                        omitted_operations += 1;
                    }
                }
                if slowest.len() == top_n
                    && slowest.peek().is_some_and(|current| value <= current.value)
                {
                    return Ok(());
                }
                let kind = filter::value(&event, "kind")
                    .or_else(|| filter::value(&event, "type"))
                    .unwrap_or_default();
                let status = status_of(&event);
                let item = SlowItem {
                    value,
                    sequence: matched,
                    data: json!({
                        "value": value,
                        "id": event.id,
                        "line": event.line,
                        "stamp": event.order,
                        "service": privacy::display("service", &event.service),
                        "trace": privacy::display("trace", &event.trace),
                        "kind": privacy::display("kind", &kind),
                        "status": status,
                    }),
                };
                if slowest.len() == top_n {
                    slowest.pop();
                }
                slowest.push(item);
                Ok(())
            })
            .map_err(|err| err.to_string())?;
        }
        let groups_total = groups.len();
        let group_approximate = groups.values().any(BoundedSample::is_approximate);
        let mut ranked = groups
            .into_iter()
            .map(|(label, values)| {
                let mut row = values.stats();
                row["label"] = json!(label);
                row
            })
            .collect::<Vec<_>>();
        ranked.sort_by(|left, right| {
            right["p95"]
                .as_f64()
                .unwrap_or_default()
                .total_cmp(&left["p95"].as_f64().unwrap_or_default())
                .then_with(|| {
                    right["max"]
                        .as_f64()
                        .unwrap_or_default()
                        .total_cmp(&left["max"].as_f64().unwrap_or_default())
                })
                .then_with(|| {
                    right["count"]
                        .as_u64()
                        .unwrap_or_default()
                        .cmp(&left["count"].as_u64().unwrap_or_default())
                })
        });
        ranked.truncate(top_n);
        let approximate = bins.iter().any(BoundedSample::is_approximate) || group_approximate;
        let operations_approximate = http_operations
            .values()
            .chain(sql_operations.values())
            .any(BoundedSample::is_approximate);
        let http = ranked_samples(http_operations, top_n);
        let sql = ranked_samples(sql_operations, top_n);
        let heatmap_max = heatmap
            .iter()
            .flat_map(|row| row.iter())
            .copied()
            .max()
            .unwrap_or_default();
        let bins = bins
            .into_iter()
            .enumerate()
            .map(|(index, values)| {
                let mut row = values.stats();
                row["stamp"] = json!(origin.saturating_add(width.saturating_mul(index as i64)));
                row
            })
            .collect::<Vec<_>>();
        let outcomes = outcomes
            .into_iter()
            .enumerate()
            .map(|(index, mut row)| {
                row.stamp = Some(origin.saturating_add(width.saturating_mul(index as i64)));
                row.value()
            })
            .collect::<Vec<_>>();
        let mut slowest = slowest
            .into_iter()
            .map(|item| item.data)
            .collect::<Vec<_>>();
        slowest.sort_by(|left, right| {
            right["value"]
                .as_f64()
                .unwrap_or_default()
                .total_cmp(&left["value"].as_f64().unwrap_or_default())
                .then_with(|| left["line"].as_u64().cmp(&right["line"].as_u64()))
        });
        let incomplete = missing > 0
            || invalid > 0
            || omitted_groups > 0
            || omitted_operations > 0
            || approximate
            || self.untimed;
        Ok(privacy::public(json!({
            "field":field,
            "group_by":group,
            "origin":origin,
            "width":width,
            "bins":bins,
            "groups":ranked,
            "groups_total":groups_total,
            "groups_truncated":omitted_groups > 0,
            "sample": {
                "matched": matched,
                "valid": valid,
                "invalid": invalid,
                "missing": missing,
                "approximate": approximate || operations_approximate,
                "incomplete": incomplete,
                "sample_limit": SAMPLE_LIMIT,
                "group_limit": MAX_METRIC_GROUPS,
            },
            "histogram": histogram.enabled(histogram_enabled),
            "heatmap": if histogram_enabled {
                json!({
                    "bands":["<25 ms","25–100 ms","100 ms–1 s","≥1 s"],
                    "cells":heatmap,
                    "max":heatmap_max,
                })
            } else {
                Value::Null
            },
            "operations": {
                "http":http,
                "sql":sql,
                "truncated":omitted_operations > 0,
            },
            "outcomes": {
                "bins": outcomes,
                "total": outcome_total.value_without_stamp(),
                "untimed": matched.saturating_sub(timed_matched),
            },
            "slowest": slowest,
        })))
    }
}

#[derive(Default)]
struct Samples<'a> {
    ids: std::collections::HashMap<&'a str, usize>,
    entries: Vec<(&'a str, Vec<(usize, f64)>)>,
    count: usize,
}
impl<'a> Samples<'a> {
    fn push(&mut self, label: &'a str, value: f64) {
        let index = *self.ids.entry(label).or_insert_with(|| {
            self.entries.push((label, Vec::new()));
            self.entries.len() - 1
        });
        self.entries[index].1.push((self.count, value));
        self.count += 1;
    }
    fn merge(self, name: &str, target: &mut BTreeMap<String, BoundedSample>) -> usize {
        let mut omitted = 0;
        let mut merged = std::collections::HashMap::<String, Vec<(usize, f64)>>::new();
        for (label, values) in self.entries {
            let key = privacy::display(name, label);
            if !target.contains_key(&key) && target.len() == MAX_METRIC_GROUPS {
                omitted += values.len();
                continue;
            }
            target.entry(key.clone()).or_default();
            merged.entry(key).or_default().extend(values);
        }
        for (label, mut values) in merged {
            let sample = target.get_mut(&label).unwrap();
            if !values.is_sorted_by_key(|item| item.0) {
                values.sort_unstable_by_key(|item| item.0)
            }
            for (_, value) in values {
                sample.push(value)
            }
        }
        omitted
    }
}
struct MetricBatch<'a> {
    total: OutcomeBin,
    outcomes: Vec<OutcomeBin>,
    samples: Vec<Vec<f64>>,
    histogram: Histogram,
    heatmap: Vec<[u64; 4]>,
    groups: Samples<'a>,
    http: Samples<'a>,
    sql: Samples<'a>,
    candidates: Vec<(f64, usize)>,
}
impl MetricBatch<'_> {
    fn new(len: usize) -> Self {
        Self {
            total: Default::default(),
            outcomes: vec![OutcomeBin::default(); len],
            samples: vec![vec![]; len],
            histogram: Default::default(),
            heatmap: vec![[0; 4]; len],
            groups: Default::default(),
            http: Default::default(),
            sql: Default::default(),
            candidates: Vec::new(),
        }
    }
}
const SAMPLE_LIMIT: usize = 2_048;
const MAX_METRIC_GROUPS: usize = 1_024;
const DURATION_BOUNDS: [(f64, &str); 12] = [
    (1., "≤1 ms"),
    (5., "1–5 ms"),
    (10., "5–10 ms"),
    (25., "10–25 ms"),
    (50., "25–50 ms"),
    (100., "50–100 ms"),
    (250., "100–250 ms"),
    (500., "250–500 ms"),
    (1_000., "0.5–1 s"),
    (2_500., "1–2.5 s"),
    (5_000., "2.5–5 s"),
    (10_000., "5–10 s"),
];

#[derive(Clone)]
struct BoundedSample {
    values: Vec<f64>,
    count: u64,
    sum: f64,
    minimum: f64,
    maximum: f64,
}
impl Default for BoundedSample {
    fn default() -> Self {
        Self {
            values: Vec::new(),
            count: 0,
            sum: 0.,
            minimum: f64::INFINITY,
            maximum: f64::NEG_INFINITY,
        }
    }
}
impl BoundedSample {
    fn push(&mut self, value: f64) {
        self.count += 1;
        self.sum += value;
        self.minimum = self.minimum.min(value);
        self.maximum = self.maximum.max(value);
        if self.values.len() < SAMPLE_LIMIT {
            self.values.push(value);
            return;
        }
        // Deterministic reservoir sampling keeps memory bounded without a
        // process-global random seed, so tests and exports remain repeatable.
        let mut hash = self.count.wrapping_add(0x9e3779b97f4a7c15);
        hash = (hash ^ (hash >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
        hash = (hash ^ (hash >> 27)).wrapping_mul(0x94d049bb133111eb);
        hash ^= hash >> 31;
        if hash % self.count < SAMPLE_LIMIT as u64 {
            let slot = ((hash >> 32) as usize) % SAMPLE_LIMIT;
            self.values[slot] = value;
        }
    }
    fn is_approximate(&self) -> bool {
        self.count > self.values.len() as u64
    }
    fn stats(&self) -> Value {
        if self.count == 0 {
            return json!({"count":0,"sampled":0,"sum":null,"avg":null,"p50":null,"p95":null,"p99":null,"max":null,"min":null,"approximate":false});
        }
        let mut sampled = self.values.clone();
        sampled.sort_unstable_by(f64::total_cmp);
        json!({
            "count":self.count,
            "sampled":sampled.len(),
            "sum":self.sum,
            "avg":self.sum/self.count as f64,
            "p50":percentile(&sampled,50),
            "p95":percentile(&sampled,95),
            "p99":percentile(&sampled,99),
            "max":self.maximum,
            "min":self.minimum,
            "approximate":self.is_approximate(),
        })
    }
}

#[derive(Clone)]
struct SlowItem {
    value: f64,
    sequence: u64,
    data: Value,
}
impl PartialEq for SlowItem {
    fn eq(&self, other: &Self) -> bool {
        self.value.total_cmp(&other.value) == Ordering::Equal && self.sequence == other.sequence
    }
}
impl Eq for SlowItem {}
impl PartialOrd for SlowItem {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}
impl Ord for SlowItem {
    fn cmp(&self, other: &Self) -> Ordering {
        // Reverse ordering makes BinaryHeap::peek the smallest retained value.
        other
            .value
            .total_cmp(&self.value)
            .then_with(|| other.sequence.cmp(&self.sequence))
    }
}

#[derive(Default)]
struct Histogram {
    counts: [u64; 13],
}
impl Histogram {
    fn push(&mut self, value: f64) {
        let index = DURATION_BOUNDS
            .iter()
            .position(|(upper, _)| value <= *upper)
            .unwrap_or(DURATION_BOUNDS.len());
        self.counts[index] += 1;
    }
    fn enabled(self, enabled: bool) -> Value {
        if !enabled {
            return Value::Null;
        }
        let mut lower = 0.;
        let mut buckets = DURATION_BOUNDS
            .iter()
            .enumerate()
            .map(|(index, (upper, label))| {
                let bucket =
                    json!({"lower":lower,"upper":upper,"label":label,"count":self.counts[index]});
                lower = *upper;
                bucket
            })
            .collect::<Vec<_>>();
        buckets.push(json!({"lower":lower,"upper":null,"label":">10 s","count":self.counts[DURATION_BOUNDS.len()]}));
        json!({"buckets":buckets,"max":self.counts.into_iter().max().unwrap_or_default()})
    }
}

#[derive(Default, Clone)]
struct OutcomeBin {
    stamp: Option<i64>,
    total: u64,
    counts: crate::incident::Counts,
}
impl OutcomeBin {
    fn from_event(event: &Event) -> Self {
        let mut counts = crate::incident::Counts::default();
        counts.add(event);
        Self {
            stamp: event.order,
            total: 1,
            counts,
        }
    }
    fn add(&mut self, other: &Self) {
        self.total += other.total;
        self.counts.merge(&other.counts);
    }
    fn value_without_stamp(&self) -> Value {
        let mut value = self.counts.http();
        value["http_total"] = value["total"].clone();
        value["total"] = json!(self.total);
        value["failure_rate"] = value["rate"].take();
        value["errors"] = json!(self.counts.errors);
        value["error_rate"] =
            json!((self.total > 0).then(|| self.counts.errors as f64 / self.total as f64));
        value
    }
    fn value(self) -> Value {
        let stamp = self.stamp;
        let mut value = self.value_without_stamp();
        value["stamp"] = json!(stamp);
        value
    }
}
fn status_of(event: &Event) -> Option<u16> {
    ["status", "status_code", "http.status_code"]
        .iter()
        .find_map(|key| event.fields.get(*key)?.parse::<u16>().ok())
        .filter(|code| (100..600).contains(code))
}

fn operation_of(event: &Event) -> Option<(&'static str, String)> {
    let (kind, label) = operation_label(event)?;
    Some((
        kind,
        privacy::display(if kind == "http" { "route" } else { "sql" }, &label),
    ))
}
pub(crate) fn operation_label(event: &Event) -> Option<(&'static str, String)> {
    let kind = event
        .fields
        .iter()
        .find(|(key, _)| matches!(key.to_lowercase().as_str(), "kind" | "type"))
        .map(|(_, value)| value.to_lowercase())?;
    if kind.contains("http") {
        let route = event
            .fields
            .get("route")
            .or_else(|| event.fields.get("path"))
            .map(String::as_str)
            .unwrap_or(&event.message);
        let route = route.split('?').next().unwrap_or(route);
        let method = event
            .fields
            .get("method")
            .map(|value| format!("{} ", value.to_uppercase()))
            .unwrap_or_default();
        let label = format!("{method}{route}")
            .chars()
            .take(240)
            .collect::<String>();
        Some(("http", label))
    } else if kind == "sql" || kind.contains("database") {
        let statement = event
            .fields
            .get("sql")
            .or_else(|| event.fields.get("statement"))
            .or_else(|| event.fields.get("db.statement"))
            .map(String::as_str)
            .unwrap_or(&event.message);
        let statement = statement.split_whitespace().collect::<Vec<_>>().join(" ");
        let label = statement.chars().take(240).collect::<String>();
        Some(("sql", label))
    } else {
        None
    }
}

fn ranked_samples(map: BTreeMap<String, BoundedSample>, limit: usize) -> Vec<Value> {
    let mut rows = map
        .into_iter()
        .map(|(label, values)| {
            let mut row = values.stats();
            row["label"] = json!(label);
            row
        })
        .collect::<Vec<_>>();
    rows.sort_by(|left, right| {
        right["p95"]
            .as_f64()
            .unwrap_or_default()
            .total_cmp(&left["p95"].as_f64().unwrap_or_default())
            .then_with(|| {
                right["count"]
                    .as_u64()
                    .unwrap_or_default()
                    .cmp(&left["count"].as_u64().unwrap_or_default())
            })
    });
    rows.truncate(limit);
    rows
}
