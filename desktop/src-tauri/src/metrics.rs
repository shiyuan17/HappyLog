use crate::{
    Event, Library, Result,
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
use std::collections::BTreeMap;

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
    db.execute_batch("CREATE TABLE facet_counts(field TEXT,val TEXT,total INTEGER,PRIMARY KEY(field,val)) WITHOUT ROWID;
        INSERT INTO facet_counts SELECT field,val,count(*) FROM facet_items GROUP BY field,val;")?;
    for field in DEFAULTS {
        db.execute_batch(&format!("INSERT INTO facet_counts SELECT '{field}',{field},count(*) FROM matches WHERE {field}<>'' GROUP BY {field}"))?;
    }
    db.execute_batch("CREATE INDEX facet_top ON facet_counts(field,total DESC,val);")?;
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
        let output = self.result(token)?;
        let limit = if limit == 0 { 50 } else { limit.min(200) };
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
    }
    pub fn query_metrics(
        &self,
        token: u64,
        field: &str,
        group_by: Option<&str>,
        top_n: usize,
    ) -> Result<Value> {
        let output = self.result(token)?;
        let field = if field.is_empty() { "duration" } else { field };
        let group = group_by
            .filter(|field| !field.is_empty())
            .unwrap_or("service");
        if privacy::sensitive(field) {
            return Err("敏感字段不可用于数值分析".into());
        }
        let origin = output.summary["origin"].as_i64().unwrap_or_default();
        let width = output.summary["width"].as_i64().unwrap_or(1);
        let mut bins = vec![Vec::new(); output.summary["bins"].as_array().map_or(0, Vec::len)];
        let mut groups = BTreeMap::<String, Vec<f64>>::new();
        output
            .visit(|event| {
                if let Some(value) = filter::value(&event, field)
                    .and_then(|value| filter::number(&value))
                    .filter(|num| num.is_finite())
                {
                    let label = filter::value(&event, group).unwrap_or_else(|| "—".into());
                    groups
                        .entry(privacy::display(group, &label))
                        .or_default()
                        .push(value);
                    if let Some(stamp) = event.order
                        && let Some(bin) =
                            bins.get_mut((stamp.saturating_sub(origin) / width) as usize)
                    {
                        bin.push(value)
                    }
                }
                Ok(())
            })
            .map_err(|err| err.to_string())?;
        let mut top = groups.into_iter().collect::<Vec<_>>();
        top.sort_by_key(|(_, values)| std::cmp::Reverse(values.len()));
        let groups = top
            .into_iter()
            .take(top_n.clamp(1, 100))
            .map(|(label, values)| {
                let mut row = stats(values);
                row["label"] = json!(label);
                row
            })
            .collect::<Vec<_>>();
        let bins = bins
            .into_iter()
            .enumerate()
            .map(|(index, values)| {
                let mut row = stats(values);
                row["stamp"] = json!(origin.saturating_add(width.saturating_mul(index as i64)));
                row
            })
            .collect::<Vec<_>>();
        Ok(privacy::public(
            json!({"field":field,"group_by":group,"origin":origin,"width":width,"bins":bins,"groups":groups}),
        ))
    }
}
fn stats(mut values: Vec<f64>) -> Value {
    values.sort_unstable_by(f64::total_cmp);
    let sum = values.iter().sum::<f64>();
    json!({"count":values.len(),"sum":sum,"avg":sum/values.len() as f64,"p50":percentile(&values,50),"p95":percentile(&values,95),"p99":percentile(&values,99),"max":values.last()})
}
