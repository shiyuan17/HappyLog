use crate::{Event, Library, Result, masked};
use regex::Regex;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, hash_map::Entry},
    sync::LazyLock,
};

pub fn init(db: &Connection, settings: &Settings) -> rusqlite::Result<()> {
    db.execute_batch(
        "CREATE TABLE patterns(service TEXT,label TEXT,signature TEXT,level TEXT);
    CREATE TABLE members(pattern,source,line,offset,stamp,trace);
    CREATE TABLE links(source,line,other,PRIMARY KEY(source,line));",
    )?;
    if settings.dedup().is_some() {
        db.execute_batch(
            "CREATE UNIQUE INDEX by_message ON patterns(service,level,signature,label)",
        )?;
    }
    Ok(())
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Dedup {
    Template,
    Message,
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
        dedup: Option<Dedup>,
    },
}
impl Settings {
    fn dedup(&self) -> Option<&Dedup> {
        match self {
            Self::Options { dedup, .. } => dedup.as_ref(),
            Self::Legacy(_) => None,
        }
    }
    pub fn all(&self) -> bool {
        self.dedup().is_some()
            || matches!(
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

static VOLATILE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r#"(?ix)
        \b((?:trace(?:[_-]?id)?|request[_-]?id|span(?:[_-]?id)?)\s*[:=]\s*["']?)[a-z0-9_.-]+\b
        | ((?:\b(?:duration|elapsed|took)(?:_?ms)?\b|耗时)\s*[:=]?\s*)\d+(?:\.\d+)?(?:ms|s|us|µs|ns|毫秒|秒)?\b
        | (\bcost\b\s*[:=]?\s*)\d+(?:\.\d+)?(?:ms|s|us|µs|ns|毫秒|秒)\b"#,
    )
    .unwrap()
});

fn without_timestamp<'a>(event: &Event, message: &'a str) -> &'a str {
    if event.time.is_empty() || event.order.is_none() {
        return message;
    }
    let trimmed = message.trim_start();
    let rest = if let Some(bracketed) = trimmed.strip_prefix('[') {
        bracketed
            .strip_prefix(&event.time)
            .and_then(|suffix| suffix.strip_prefix(']'))
    } else {
        trimmed
            .strip_prefix(&event.time)
            .filter(|suffix| suffix.starts_with(char::is_whitespace))
    };
    rest.map(str::trim_start)
        .filter(|suffix| !suffix.is_empty())
        .unwrap_or(message)
}

impl Dedup {
    fn label(&self, event: &Event) -> (String, String) {
        let mut label = String::new();
        let mut boundaries = Vec::new();
        let mut message = if event.raw.contains('\n')
            && event.raw.lines().next() == Some(event.message.as_str())
        {
            event.raw.as_str()
        } else {
            event.message.as_str()
        };
        if matches!(self, Self::Template) {
            message = without_timestamp(event, message);
            let mut start = 0;
            for captures in VOLATILE.captures_iter(message) {
                let prefix = captures.iter().skip(1).flatten().next().unwrap();
                label.push_str(&message[start..prefix.end()]);
                boundaries.push(label.len());
                label.push_str("<*>");
                start = captures.get(0).unwrap().end();
            }
            message = &message[start..];
        }
        label.push_str(message);
        for (name, value) in &event.fields {
            if matches!(
                name.to_ascii_lowercase().as_str(),
                "kind"
                    | "method"
                    | "route"
                    | "status"
                    | "statuscode"
                    | "status_code"
                    | "error.code"
                    | "errorcode"
                    | "error_code"
                    | "code"
                    | "error.type"
                    | "exception.type"
                    | "exceptiontype"
                    | "exception_type"
            ) || (name.eq_ignore_ascii_case("path") && !event.fields.contains_key("route"))
            {
                boundaries.push(label.len());
                label.push_str(&format!(" · {name}={value}"));
            }
        }
        (label, format!("{boundaries:?}"))
    }

    fn pattern(&self, db: &Connection, event: &Event) -> rusqlite::Result<i64> {
        let (label, signature) = self.label(event);
        let key = params![event.service, event.level, signature, label];
        if let Some(id) = db
            .prepare_cached(
                "SELECT rowid FROM patterns WHERE service=? AND level=? AND signature=? AND label=?",
            )?
            .query_row(key, |row| row.get(0))
            .optional()?
        {
            return Ok(id);
        }
        db.prepare_cached("INSERT INTO patterns(service,level,signature,label) VALUES(?,?,?,?)")?
            .insert(key)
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

static EXCEPTION: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\b[\w.$]+(?:Exception|Error)\b").unwrap());

fn diagnostic_message(event: &Event) -> String {
    let clean = without_timestamp(event, &event.message);
    let body = clean
        .split_once(['{', '['])
        .filter(|(prefix, _)| !prefix.trim().is_empty() && clean.trim_end().ends_with(['}', ']']))
        .map_or(clean, |(prefix, _)| prefix.trim_end());
    let mut result = body.to_owned();
    if let Some(route) = event.fields.get("route") {
        let info = ["Info", "Message", "message", "error"]
            .iter()
            .filter_map(|key| event.fields.get(*key))
            .find(|text| !text.is_empty());
        if clean.contains("://") || clean.starts_with("ID:") {
            result = route.clone();
        }
        if let Some(reason) = info
            && reason != &result
        {
            result.push_str(" · ");
            result.extend(reason.chars().take(180));
        }
    }
    if let Some(cause) = event
        .raw
        .lines()
        .skip(1)
        .take(64)
        .filter(|line| line.len() < 4096)
        .filter_map(|line| EXCEPTION.find(line))
        .last()
        && !result.contains(cause.as_str())
    {
        result.push_str(" · ");
        result.push_str(cause.as_str());
    }
    result
}

fn informative(token: &str) -> bool {
    !matches!(
        token,
        "<*>" | "ERROR" | "FATAL" | "WARN" | "INFO" | "DEBUG" | "TRACE" | "·" | "-" | ":"
    )
}

pub(crate) fn normalized(event: &Event, normalize: bool) -> (String, String) {
    let mut label = event.message.clone();
    let mut signature = String::new();

    if normalize {
        label.clear();
        let message = diagnostic_message(event);
        let mut start = 0;
        for part in DIAG.find_iter(&message) {
            label.push_str(&DYNAMIC.replace_all(&message[start..part.start()], "<*>"));
            signature.push_str(part.as_str());
            signature.push('\n');
            label.push_str(part.as_str());
            start = part.end();
        }
        label.push_str(&DYNAMIC.replace_all(&message[start..], "<*>"));
        if let Some(route) = event.fields.get("route").or_else(|| {
            event
                .fields
                .get("path")
                .filter(|path| path.starts_with('/'))
        }) {
            let path = route.split(['?', '#']).next().unwrap_or_default();
            let route = crate::analysis::normalize_route(path);
            signature.push_str(&format!("route={route}\n"));
            if let Some((_, reason)) = label.split_once(" · ") {
                signature.push_str(reason);
                signature.push('\n');
            }
            if let Some(rest) = label.strip_prefix("<*>") {
                label = format!("{route}{rest}");
            } else if !label.contains(&route) {
                label.push_str(&format!(" · {route}"));
            }
        }
    }
    for keys in [
        &[
            "exception.type",
            "exceptionType",
            "exception_type",
            "error.type",
        ][..],
        &["error.code", "errorCode", "error_code", "code", "ErrorCode"][..],
        &[
            "status",
            "statusCode",
            "status_code",
            "http.status_code",
            "StatusCode",
        ][..],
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
    previous: Option<(usize, u64, i64, String, u64)>,
    pub linked: usize,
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
        let id = if let Some(mode) = settings.dedup() {
            mode.pattern(db, event)?
        } else {
            self.cluster(db, event, settings)?
        };
        if settings.dedup().is_none()
            && matches!(event.level.as_str(), "ERROR" | "FATAL")
            && let Some(stamp) = event.order
        {
            if let Some((source, end, time, trace, time_line)) = self.previous.take()
                && source == index
                && end + 1 == event.line
                && (0..=5000).contains(&stamp.saturating_sub(time))
                && (event.trace.is_empty() || trace.is_empty() || trace == event.trace)
                && !event.fields.contains_key("route")
                && (event.message.contains("失败")
                    || event.message.to_ascii_lowercase().contains("failed"))
            {
                db.prepare_cached("INSERT INTO links VALUES(?,?,?),(?,?,?)")?
                    .execute(params![
                        index, event.line, time_line, index, time_line, event.line
                    ])?;
                self.linked += 1;
            }
            if event.fields.contains_key("route") {
                self.previous = Some((index, event.end, stamp, event.trace.clone(), event.line));
            }
        }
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
    fn cluster(
        &mut self,
        db: &Connection,
        event: &Event,
        settings: &Settings,
    ) -> rusqlite::Result<i64> {
        let threshold = settings.threshold();
        let (label, signature) = normalized(event, threshold.is_some());
        let insert_pattern = |label: &str| {
            db.prepare_cached("INSERT INTO patterns(service,label) VALUES(?,?)")?
                .insert(params![event.service, label])
        };
        let id = if let Some(threshold) = threshold {
            let tokens = label
                .split_whitespace()
                .map(str::to_owned)
                .collect::<Vec<_>>();
            let candidates = self
                .buckets
                .entry((
                    event.service.clone(),
                    format!("{}\n{}", event.level, signature),
                    tokens.len(),
                ))
                .or_default();
            let best = candidates
                .iter_mut()
                .map(|candidate| {
                    let score = candidate
                        .tokens
                        .iter()
                        .zip(&tokens)
                        .filter(|(before, after)| before == after && informative(after))
                        .count();
                    let lost = candidate
                        .tokens
                        .iter()
                        .zip(&tokens)
                        .filter(|(before, after)| informative(before) && !informative(after))
                        .count();
                    (candidate, score, std::cmp::Reverse(lost))
                })
                .max_by_key(|(_, score, lost)| (*score, *lost));
            if let Some((candidate, score, _)) = best
                && (candidate.tokens == tokens
                    || score > 0
                        && score as f64
                            >= threshold
                                * tokens.iter().filter(|token| informative(token)).count() as f64)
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
        Ok(id)
    }
}
pub fn finish(db: &Connection) -> rusqlite::Result<usize> {
    db.execute_batch("CREATE INDEX by_pattern ON members(pattern,stamp DESC);
    CREATE TABLE groups AS SELECT pattern,count(*) AS total,min(stamp) AS first,max(stamp) AS last,count(DISTINCT trace) AS traces,min(source) AS first_source,max(source) AS last_source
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
            let mut statement=db.prepare("SELECT pattern,service,label,total,first,last,traces,(SELECT min(rowid)-1 FROM ranked WHERE ranked.pattern=groups.pattern),level,first_source,last_source
                FROM groups JOIN patterns ON patterns.rowid=pattern WHERE groups.rowid>? ORDER BY groups.rowid LIMIT 32")?;
            let rows = statement
                .query_map([start], |row| {
                    let parent = |index: usize| {
                        result
                            .sources
                            .get(index)?
                            .path
                            .parent()?
                            .file_name()?
                            .to_str()
                    };
                    let first: usize = row.get(9)?;
                    let last: usize = row.get(10)?;
                    let source_name = parent(first)
                        .filter(|name| (first..=last).all(|index| parent(index) == Some(*name)));
                    Ok(json!({
                        "id":row.get::<_,usize>(0)?, "service":row.get::<_,String>(1)?,
                        "message":row.get::<_,String>(2)?, "total":row.get::<_,usize>(3)?,
                        "first":row.get::<_,Option<i64>>(4)?, "last":row.get::<_,Option<i64>>(5)?,
                        "traces":row.get::<_,usize>(6)?, "start":row.get::<_,usize>(7)?,
                        "level":row.get::<_,Option<String>>(8)?,
                        "sourceName":source_name
                    }))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(json!(rows))
        })();
        page.map(masked).map_err(|error| error.to_string())
    }
}
