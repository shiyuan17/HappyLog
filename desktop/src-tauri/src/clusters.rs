use crate::{Event, Library, Result, masked};
use regex::Regex;
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, hash_map::Entry},
    sync::LazyLock,
};

pub fn init(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch(
        "CREATE TABLE patterns(service TEXT,label TEXT);
    CREATE TABLE members(pattern,source,line,offset,stamp,trace);",
    )
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Scope {
    Errors,
    All,
}

#[derive(serde::Deserialize)]
#[serde(untagged)]
pub enum Settings {
    Legacy(bool),
    Options {
        normalize: Option<bool>,
        scope: Option<Scope>,
        similarity: Option<f64>,
    },
}
impl Settings {
    pub fn all(&self) -> bool {
        matches!(
            self,
            Self::Options {
                scope: Some(Scope::All),
                ..
            }
        )
    }
    fn threshold(&self) -> Option<f64> {
        match self {
            Self::Legacy(false)
            | Self::Options {
                normalize: Some(false),
                ..
            } => None,
            Self::Options {
                similarity: Some(value),
                ..
            } => Some(value.clamp(0., 1.)),
            _ => Some(0.5),
        }
    }
}

static DYNAMIC: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
    r#"(?i)\b(?:[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}|(?:\d{1,3}\.){3}\d{1,3}|0x[0-9a-f]+|[0-9a-f]{12,}|\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:[.,]\d+)?(?:Z|[+-]\d\d:?\d\d)?|\d+(?:\.\d+)?(?:ms|s|us|µs|ns)?)\b|(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}|(?:[a-z]:)?[/\\][^\s"']+|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|(?:trace|request)[_-]?id[\s=:]+[\w.-]+"#
).unwrap()
});
static DIAG: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
    r#"(?i)\b(?:(?:status(?:_?code)?|error_?code|code|timeout|http)\s*[:= ]\s*["']?[\w.-]+|[\w.$]+(?:Exception|Error))\b"#
).unwrap()
});

pub(crate) fn normalized(event: &Event, normalize: bool) -> (String, String) {
    let mut label = event.message.clone();
    let mut signature = String::new();

    if normalize {
        label.clear();
        let mut start = 0;
        for part in DIAG.find_iter(&event.message) {
            label.push_str(&DYNAMIC.replace_all(&event.message[start..part.start()], "<*>"));
            signature.push_str(part.as_str());
            signature.push('\n');
            label.push_str(part.as_str());
            start = part.end();
        }
        label.push_str(&DYNAMIC.replace_all(&event.message[start..], "<*>"));
    }
    for keys in [
        &[
            "exception.type",
            "exceptionType",
            "exception_type",
            "error.type",
        ][..],
        &["error.code", "errorCode", "error_code", "code"][..],
        &["status", "statusCode", "status_code", "http.status_code"][..],
    ] {
        if let Some((name, value)) = keys
            .iter()
            .find_map(|name| event.fields.get(*name).map(|value| (name, value)))
        {
            signature.push_str(&format!(" · {name}={value}"));
            label.push_str(&format!(" · {name}={value}"));
        }
    }

    (label, signature)
}
struct Template {
    id: i64,
    tokens: Vec<String>,
}
#[derive(Default)]
pub struct Drain {
    buckets: HashMap<(String, String, usize), Vec<Template>>,
    exact: HashMap<(String, String), i64>,
}
impl Drain {
    pub fn record(
        &mut self,
        db: &Connection,
        index: usize,
        event: &Event,
        settings: &Settings,
    ) -> rusqlite::Result<()> {
        let threshold = settings.threshold();
        let (label, signature) = normalized(event, threshold.is_some());
        let insert_pattern = |label: &str| {
            db.prepare_cached("INSERT INTO patterns VALUES(?,?)")?
                .insert(params![event.service, label])
        };
        let id = if let Some(threshold) = threshold {
            let tokens = label
                .split_whitespace()
                .map(str::to_owned)
                .collect::<Vec<_>>();
            let candidates = self
                .buckets
                .entry((event.service.clone(), signature, tokens.len()))
                .or_default();
            let best = candidates
                .iter_mut()
                .map(|candidate| {
                    let score = candidate
                        .tokens
                        .iter()
                        .zip(&tokens)
                        .filter(|(before, after)| before == after)
                        .count();
                    (candidate, score)
                })
                .max_by_key(|(_, score)| *score);
            if let Some((candidate, score)) = best
                && score as f64 >= threshold * tokens.len() as f64
            {
                let mut changed = false;
                for (before, after) in candidate.tokens.iter_mut().zip(tokens) {
                    if before != &after && before != "<*>" {
                        *before = "<*>".into();
                        changed = true
                    }
                }
                if changed {
                    db.prepare_cached("UPDATE patterns SET label=? WHERE rowid=?")?
                        .execute(params![candidate.tokens.join(" "), candidate.id])?;
                }
                candidate.id
            } else {
                let id = insert_pattern(&label)?;
                candidates.push(Template { id, tokens });
                id
            }
        } else {
            match self.exact.entry((event.service.clone(), label)) {
                Entry::Occupied(entry) => *entry.get(),
                Entry::Vacant(entry) => {
                    let id = insert_pattern(&entry.key().1)?;
                    entry.insert(id);
                    id
                }
            }
        };
        db.prepare_cached("INSERT INTO members VALUES(?,?,?,?,?,nullif(?,''))")?
            .execute(params![
                id,
                index,
                event.line,
                event.offset,
                event.order,
                event.trace
            ])?;
        Ok(())
    }
}
pub fn finish(db: &Connection) -> rusqlite::Result<usize> {
    db.execute_batch("CREATE INDEX by_pattern ON members(pattern,stamp DESC);
    CREATE TABLE groups AS SELECT pattern,count(*) AS total,min(stamp) AS first,max(stamp) AS last,count(DISTINCT trace) AS traces
    FROM members GROUP BY pattern ORDER BY total DESC,pattern;
    CREATE UNIQUE INDEX group_number ON groups(pattern);
    CREATE TABLE ranked(source,line,offset,hit,pattern);
    INSERT INTO ranked SELECT source,line,offset,0,members.pattern FROM members JOIN groups ON groups.pattern=members.pattern
    ORDER BY groups.rowid,stamp DESC,source,line;
    CREATE INDEX group_records ON ranked(pattern);COMMIT;")?;
    db.query_row("SELECT count(*) FROM groups", [], |row| row.get(0))
}
impl Library {
    pub fn cluster_page(&self, token: u64, start: usize, group: Option<usize>) -> Result<Value> {
        let (_, active) = self.queries[1]
            .current
            .as_ref()
            .filter(|(current, _)| *current == token)
            .ok_or("聚类已更新")?;
        let result = active.lock().unwrap();
        let db = &result.db;
        let page = (|| -> rusqlite::Result<Value> {
            if let Some(group) = group {
                let (first, last): (Option<i64>, Option<i64>) = db.query_row(
                    "SELECT first,last FROM groups WHERE pattern=?",
                    [group],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )?;
                let mut bins = [0usize; 40];
                let width = (last
                    .unwrap_or_default()
                    .saturating_sub(first.unwrap_or_default())
                    / 40)
                    + 1;
                let mut statement=db.prepare("SELECT (stamp-?)/?,count(*) FROM members WHERE pattern=? AND stamp IS NOT NULL GROUP BY 1")?;
                let mut rows = statement.query(params![first, width, group])?;
                while let Some(row) = rows.next()? {
                    bins[row.get::<_, usize>(0)?.min(39)] = row.get(1)?
                }
                let first = first.unwrap_or_default();
                let end = last.unwrap_or_default().saturating_add(1);
                let trend = bins.into_iter().enumerate().map(|(index, count)| {
                    let from = first
                        .saturating_add(width.saturating_mul(index as i64))
                        .min(end);
                    let until = from.saturating_add(width).min(end);
                    json!({"count":count,"from":from,"until":until})
                });
                return Ok(Value::Array(trend.collect()));
            }
            let mut statement=db.prepare("SELECT pattern,service,label,total,first,last,traces,(SELECT min(rowid)-1 FROM ranked WHERE ranked.pattern=groups.pattern)
                FROM groups JOIN patterns ON patterns.rowid=pattern WHERE groups.rowid>? ORDER BY groups.rowid LIMIT 32")?;
            let rows=statement.query_map([start],|row|Ok(json!({"id":row.get::<_,usize>(0)?,"service":row.get::<_,String>(1)?,"message":row.get::<_,String>(2)?,"total":row.get::<_,usize>(3)?,"first":row.get::<_,Option<i64>>(4)?,"last":row.get::<_,Option<i64>>(5)?,"traces":row.get::<_,usize>(6)?,"start":row.get::<_,usize>(7)?})))?.collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(json!(rows))
        })();
        page.map(masked).map_err(|error| error.to_string())
    }
}
