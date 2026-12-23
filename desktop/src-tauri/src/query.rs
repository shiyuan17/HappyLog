use crate::{Event, Library, Mark, PAGE, Result, Source, filter};
use regex::RegexBuilder;
use rusqlite::{Connection, params, types::Value as Key};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering::Relaxed},
    },
};

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Keyword {
    text: String,
    field: String,
    regex: bool,
    sensitive: bool,
}

fn pattern(text: &str, regex: bool, sensitive: bool) -> Result<regex::Regex> {
    let term = if regex {
        text.to_owned()
    } else {
        regex::escape(text)
    };
    RegexBuilder::new(&term)
        .case_insensitive(!sensitive)
        .build()
        .map_err(|error| error.to_string())
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Query {
    pub analysis: Option<crate::analysis::Settings>,
    pub cluster: Option<crate::clusters::Settings>,
    pub related: Option<String>,
    pub ids: Vec<u32>,
    pub pins: Option<std::collections::BTreeSet<(u32, u64)>>,
    pub text: String,
    pub field: String,
    pub regex: bool,
    pub sensitive: bool,
    pub find: bool,
    pub within: Vec<Keyword>,
    pub expression: String,
    pub include: BTreeMap<String, Vec<String>>,
    pub exclude: BTreeMap<String, Vec<String>>,
    pub range: Option<[i64; 2]>,
    pub sort: String,
    pub desc: bool,
    pub second: String,
    pub second_desc: bool,
}

impl Query {
    pub(crate) fn condition(&self) -> Result<impl Fn(&Event) -> bool + use<>> {
        let pins = self.pins.clone();
        let condition = filter::compile(&self.expression)?;
        let mut keywords = Vec::new();
        for term in &self.within {
            let matcher = pattern(&term.text, term.regex, term.sensitive)?;
            keywords.push((term.field.clone(), matcher));
        }
        Ok(move |event: &Event| {
            pins.as_ref()
                .is_none_or(|positions| positions.contains(&(event.id, event.line)))
                && condition(event)
                && keywords.iter().all(|(field, matcher)| {
                    filter::any_value(event, field, |value| matcher.is_match(value))
                })
        })
    }

    pub(crate) fn accepts(
        &self,
        event: &Event,
        hit: bool,
        condition: &dyn Fn(&Event) -> bool,
    ) -> bool {
        let selected = |field: &String, values: &Vec<String>| {
            filter::any_value(event, field, |value| {
                values.iter().any(|item| {
                    if field == "method" {
                        item.eq_ignore_ascii_case(value)
                    } else {
                        item == value
                    }
                })
            })
        };
        (self.find || self.text.is_empty() || hit)
            && self
                .range
                .is_none_or(|[from, to]| event.order.is_some_and(|time| from <= time && time < to))
            && condition(event)
            && self
                .include
                .iter()
                .all(|(field, values)| selected(field, values))
            && !self
                .exclude
                .iter()
                .any(|(field, values)| selected(field, values))
    }
}
fn key(event: &Event, field: &str) -> Key {
    match field {
        "time" => event.order.into(),
        "duration" => event.ms.into(),
        "level" => ["TRACE", "DEBUG", "INFO", "WARN", "ERROR", "FATAL"]
            .iter()
            .position(|level| *level == event.level)
            .map(|rank| rank as i64)
            .into(),
        "" => Key::Null,
        _ => {
            let mut result = Key::Null;
            filter::any_value(event, field, |value| {
                result = Key::Text(value.to_owned());
                true
            });
            result
        }
    }
}

#[derive(Default)]
struct Job {
    cache: Option<Arc<tempfile::NamedTempFile>>,
    ids: Vec<u32>,
    cancelled: Arc<AtomicBool>,
    progress: Mutex<Value>,
    result: Mutex<Option<Result<Output>>>,
}
pub(crate) struct Output {
    pub(crate) db: Connection,
    cache: Option<Arc<tempfile::NamedTempFile>>,
    pub(crate) sources: Vec<Arc<Source>>,
    pub(crate) summary: Value,
    pattern: Option<regex::Regex>,
}
#[derive(Default)]
pub(crate) struct Queries {
    pending: Option<(u64, Arc<Job>)>,
    pub(crate) current: Option<(u64, Arc<Mutex<Output>>)>,
}
impl Queries {
    pub fn invalidate_source(&mut self, id: u32) {
        if let Some((_, job)) = &self.pending
            && job.ids.contains(&id)
        {
            job.cancelled.store(true, Relaxed);
            self.pending = None;
        }
        if self.current.as_ref().is_some_and(|(_, output)| {
            output
                .lock()
                .unwrap()
                .sources
                .iter()
                .any(|source| source.id == id)
        }) {
            self.current = None;
        }
    }

    pub fn clear(&mut self) {
        if let Some((_, job)) = self.pending.take() {
            job.cancelled.store(true, Relaxed)
        }
        self.current = None;
    }
}
impl Drop for Queries {
    fn drop(&mut self) {
        self.clear()
    }
}

pub(crate) struct Base {
    sources: Vec<std::sync::Weak<Source>>,
    file: Arc<tempfile::NamedTempFile>,
}

impl Base {
    fn matches(&self, sources: &[Arc<Source>]) -> bool {
        self.sources.len() == sources.len()
            && self
                .sources
                .iter()
                .zip(sources)
                .all(|(saved, current)| saved.as_ptr() == Arc::as_ptr(current))
    }
}

impl Library {
    pub fn search(&mut self, token: u64, mut query: Query) -> Result<()> {
        let slot = if let Some(trace) = query.related.take() {
            if trace.is_empty() {
                return Err("缺少请求标识".into());
            }
            query = Query {
                ids: self.sources.iter().map(|source| source.id).collect(),
                sort: "time".into(),
                include: BTreeMap::from([("trace".into(), vec![trace])]),
                ..Query::default()
            };
            2
        } else if query.analysis.is_some() || query.cluster.is_some() {
            1
        } else {
            0
        };
        let sources: Vec<_> = self
            .sources
            .iter()
            .filter(|source| query.ids.contains(&source.id))
            .cloned()
            .collect();
        if sources.is_empty() {
            return Err("未选择来源".into());
        }
        let cache = self
            .base
            .as_ref()
            .filter(|base| base.matches(&sources))
            .map(|base| base.file.clone());
        let job = Arc::new(Job {
            cache,
            ids: query.ids.clone(),
            progress: Mutex::new(json!({})),
            ..Default::default()
        });
        if let Some((_, old)) = self.queries[slot].pending.replace((token, job.clone())) {
            old.cancelled.store(true, Relaxed)
        }
        let existing = self.queries[1]
            .current
            .as_ref()
            .map(|(_, output)| output.clone());
        std::thread::spawn(move || {
            let result = (|| -> Result<Output> {
                let mut linked = None;
                if slot == 2
                    && let Some(existing) = existing
                    && let Ok(analysis) = existing.lock()
                    && analysis.sources.len() == sources.len()
                    && analysis
                        .sources
                        .iter()
                        .zip(&sources)
                        .all(|(left, right)| Arc::ptr_eq(left, right))
                    && analysis.summary.get("stats").is_some()
                    && analysis.summary["errors"] == json!([])
                {
                    linked = analysis
                        .linked(&query.include["trace"][0])
                        .map_err(|error| error.to_string())?;
                }
                let mut output = match linked {
                    Some(output) => output,
                    None => job.run(query, sources)?,
                };
                if slot == 2 {
                    output
                        .trace_profile(&job)
                        .map_err(|error| error.to_string())?
                }
                Ok(output)
            })();
            *job.result.lock().unwrap() = Some(result);
        });
        Ok(())
    }
    pub fn locate(&self, token: u64, target: Value) -> Result<usize> {
        let (active, result) = self.queries[0].current.as_ref().ok_or("请先生成查询结果")?;
        if *active != token {
            return Err("结果已更新".into());
        }
        let output = result.lock().unwrap();
        let kind = target["kind"].as_str().unwrap_or_default();
        let value = target["position"].as_i64().unwrap_or(-1) + 1;
        let destination = match kind {
            "line" => {
                let index = output
                    .sources
                    .iter()
                    .position(|source| target["id"] == source.id)
                    .ok_or("来源已关闭")?;
                let line = target["line"].as_u64().ok_or("无效行号")?;
                output.db.query_row(
                    "SELECT rowid FROM ranked WHERE source=? AND line<=? AND end_line>=? LIMIT 1",
                    params![index, line, line],
                    |row| row.get::<_, usize>(0),
                )
            }
            "time" => output.db.query_row(
                "SELECT rowid FROM ranked WHERE stamp>=? ORDER BY stamp,rowid LIMIT 1",
                [target["stamp"].as_i64().ok_or("无效时间")?],
                |row| row.get(0),
            ),
            "next" | "previous" => {
                let (comparison, order) = if kind == "next" {
                    (">", "ASC")
                } else {
                    ("<", "DESC")
                };
                output.db.query_row(
                    &format!("SELECT coalesce((SELECT rowid FROM ranked WHERE fault AND rowid{comparison}? ORDER BY rowid {order} LIMIT 1),(SELECT rowid FROM ranked WHERE fault ORDER BY rowid {order} LIMIT 1))"),
                    [value],
                    |row| row.get(0),
                )
            }
            "position" if value > 0 => {
                output
                    .db
                    .query_row("SELECT rowid FROM ranked WHERE rowid=?", [value], |row| {
                        row.get(0)
                    })
            }
            _ => return Err("无效定位".into()),
        };
        destination
            .map(|index| index - 1)
            .map_err(|_| "当前结果中未找到目标".into())
    }
    pub fn cancel_query(&mut self, token: u64) {
        if token == 0 {
            self.base = None;
        }
        for queries in &mut self.queries {
            if token == 0
                || queries
                    .current
                    .as_ref()
                    .is_some_and(|(active, _)| *active == token)
            {
                queries.clear()
            } else if let Some((active, job)) = &queries.pending
                && *active == token
            {
                job.cancelled.store(true, Relaxed);
                queries.pending = None;
            }
        }
    }
    pub fn poll_query(&mut self, token: u64) -> Result<Value> {
        let queries = self
            .queries
            .iter_mut()
            .find(|queries| {
                queries
                    .pending
                    .as_ref()
                    .is_some_and(|(active, _)| *active == token)
            })
            .ok_or("查询已停止")?;
        let (_, job) = queries.pending.as_ref().unwrap();
        let result = job.result.lock().unwrap().take();
        let Some(result) = result else {
            return Ok(json!({"progress":*job.progress.lock().unwrap()}));
        };
        queries.pending = None;
        let output = result.map_err(|message| {
            if message.contains("disk is full")
                || message.contains("No space left")
                || message.contains("os error 28")
            {
                "临时空间不足，请清除查询缓存后重试。原始日志仍可读取。".to_owned()
            } else {
                message
            }
        })?;
        if let Some(file) = &output.cache {
            self.base = Some(Base {
                sources: output.sources.iter().map(Arc::downgrade).collect(),
                file: file.clone(),
            });
        }
        let summary = output.summary.clone();
        queries.current = Some((token, Arc::new(Mutex::new(output))));
        Ok(json!({"summary":summary}))
    }
    pub fn query_page(&self, token: u64, start: usize, hit: Option<usize>) -> Result<Value> {
        self.query_window(token, start, PAGE, hit)
    }
    pub fn query_window(
        &self,
        token: u64,
        start: usize,
        limit: usize,
        hit: Option<usize>,
    ) -> Result<Value> {
        let (_, output) = self
            .queries
            .iter()
            .filter_map(|queries| queries.current.as_ref())
            .find(|(active, _)| *active == token)
            .ok_or("结果已更新")?;
        let output = output.lock().unwrap();
        let page = output
            .page_limit(start, hit, limit.clamp(1, 512))
            .map_err(|error| error.to_string())?;
        let mut page = crate::masked(page);
        if let Some(regex) = &output.pattern {
            let marks = |text: &str| {
                regex
                    .find_iter(text)
                    .filter(|part| !part.is_empty())
                    .take(200)
                    .map(|part| [part.start(), part.end()])
                    .collect::<Vec<_>>()
            };
            for row in page["rows"].as_array_mut().unwrap() {
                if row["matched"] != true {
                    continue;
                }
                row["marks"] = json!(marks(&crate::strip_ansi(row["raw"].as_str().unwrap())));
                if row["message"] != row["raw"] {
                    row["messageMarks"] = json!(marks(row["message"].as_str().unwrap()));
                }
                let mut fields = json!({});
                for (name, value) in row["fields"].as_object().unwrap().iter().take(40) {
                    let ranges = marks(value.as_str().unwrap());
                    if !ranges.is_empty() {
                        fields[name] = json!(ranges);
                    }
                }
                row["fieldMarks"] = fields;
            }
        }
        Ok(page)
    }
}

pub(crate) type Fallible<T> = std::result::Result<T, Box<dyn std::error::Error>>;
impl Job {
    fn run(&self, query: Query, sources: Vec<Arc<Source>>) -> Result<Output> {
        self.execute(query, sources)
            .map_err(|error| error.to_string())
    }
    fn execute(&self, mut query: Query, sources: Vec<Arc<Source>>) -> Fallible<Output> {
        let condition = query.condition()?;
        let pattern = (!query.text.is_empty())
            .then(|| pattern(&query.text, query.regex, query.sensitive))
            .transpose()?;
        let eligible = query.analysis.is_none()
            && query.cluster.is_none()
            && query.text.is_empty()
            && query.within.is_empty()
            && query.expression.is_empty()
            && query.pins.is_none()
            && !query.find
            && query
                .include
                .keys()
                .chain(query.exclude.keys())
                .all(|field| {
                    matches!(
                        field.as_str(),
                        "trace" | "level" | "service" | "status" | "kind" | "type"
                    )
                })
            && [&query.sort, &query.second].iter().all(|field| {
                matches!(
                    field.as_str(),
                    "" | "time" | "duration" | "level" | "service" | "trace"
                )
            });
        let direct = eligible && self.cache.is_some();
        let reuse = self.cache.is_some() && query.analysis.is_none() && query.cluster.is_none();
        let build = eligible
            && self.cache.is_none()
            && query.include.is_empty()
            && query.exclude.is_empty()
            && query.range.is_none()
            && sources.iter().all(|source| source.snapshot.is_none());
        let mut cache = self.cache.clone();
        let db = if build {
            let file = Arc::new(tempfile::NamedTempFile::new()?);
            let database = Connection::open(file.path())?;
            cache = Some(file);
            database
        } else {
            Connection::open("")?
        };
        if reuse {
            for source in &sources {
                source.check()?
            }
            db.execute(
                "ATTACH DATABASE ? AS base",
                [cache.as_ref().unwrap().path().to_string_lossy()],
            )?;
        }
        let cancel = self.cancelled.clone();
        db.progress_handler(2048, Some(move || cancel.load(Relaxed)));
        let cores = std::thread::available_parallelism().map_or(1, usize::from);
        let budget = if cores <= 4 {
            8192
        } else if cores <= 8 {
            32768
        } else {
            65536
        };
        db.pragma_update(None, "cache_size", -budget)?;
        db.execute_batch("PRAGMA temp_store=FILE; PRAGMA journal_mode=OFF; BEGIN;
            CREATE TABLE matches(source, line, offset, stamp, level, service, status, kind, type, hit, first_key, second_key, end_line,trace,ms);")?;
        let total: u64 = sources.iter().map(|source| source.size()).sum();
        let mut read = 0;
        let mut count = 0u64;
        let mut hits = 0u64;

        let mut leaders = Vec::<(f64, u32, u64)>::new();
        let mut errors = vec![];
        if query.cluster.is_some() {
            crate::clusters::init(&db)?
        }
        let mut insert =
            db.prepare("INSERT INTO matches VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")?;
        let included = query.include.remove("level");
        let excluded = query.exclude.remove("level");
        let mut levels = BTreeMap::<String, u64>::new();
        let mut level_total = 0u64;
        let (mut service, mut trace, mut duration) = (false, false, false);
        let (mut kind, mut event_type) = (false, false);
        let mut drain = crate::clusters::Drain::default();
        let analysis = query
            .analysis
            .as_ref()
            .map(|settings| crate::analysis::Collector::new(&db, settings))
            .transpose()?;
        let mut predicates = vec!["1".to_owned()];
        let mut values = Vec::<Key>::new();
        if let Some([from, to]) = query.range {
            predicates.push("stamp>=? AND stamp<?".to_owned());
            values.extend([Key::from(from), Key::from(to)]);
        }
        for (filters, negate) in [(&query.include, false), (&query.exclude, true)] {
            for (field, entries) in filters {
                if !matches!(
                    field.as_str(),
                    "service" | "trace" | "kind" | "type" | "status"
                ) {
                    continue;
                }
                let placeholders = vec!["?"; entries.len()].join(",");
                let predicate = if matches!(field.as_str(), "service" | "trace") {
                    format!("({field}<>'' AND {field} IN ({placeholders}))")
                } else {
                    format!("coalesce({field} IN ({placeholders}),0)")
                };
                predicates.push(format!("{}{predicate}", if negate { "NOT " } else { "" }));
                values.extend(entries.iter().cloned().map(Key::Text));
            }
        }
        if direct {
            let condition = predicates.join(" AND ");
            let sql = format!(
                "SELECT level,count(*) FROM base.matches WHERE {condition} GROUP BY level ORDER BY min(rowid)"
            );
            let mut statement = db.prepare(&sql)?;
            let mut rows = statement.query(rusqlite::params_from_iter(&values))?;
            while let Some(row) = rows.next()? {
                let level: String = row.get(0)?;
                let quantity: u64 = row.get(1)?;
                level_total += quantity;
                if !level.is_empty() && levels.len() < 25 {
                    levels.insert(level, quantity);
                }
            }
            for (selection, negate) in [(included.as_ref(), false), (excluded.as_ref(), true)] {
                if let Some(entries) = selection {
                    predicates.push(format!(
                        "{}(level<>'' AND level IN ({}))",
                        if negate { "NOT " } else { "" },
                        vec!["?"; entries.len()].join(",")
                    ));
                    values.extend(entries.iter().cloned().map(Key::Text));
                }
            }
            let sort_key = |field: &str| match field {
                "duration" => "ms",
                "time" => "stamp",
                "service" => "nullif(service,'')",
                "trace" => "nullif(trace,'')",
                "level" => {
                    "CASE level WHEN 'TRACE' THEN 0 WHEN 'DEBUG' THEN 1 WHEN 'INFO' THEN 2 WHEN 'WARN' THEN 3 WHEN 'ERROR' THEN 4 WHEN 'FATAL' THEN 5 END"
                }
                _ => "NULL",
            };
            let secondary =
                if query.second.is_empty() && !query.sort.is_empty() && query.sort != "time" {
                    "time"
                } else {
                    &query.second
                };
            let sql = format!(
                "INSERT INTO matches SELECT source,line,offset,stamp,level,service,status,kind,type,hit,{},{},end_line,trace,ms FROM base.matches WHERE {} ORDER BY rowid",
                sort_key(&query.sort),
                sort_key(secondary),
                predicates.join(" AND ")
            );
            count = db.execute(&sql, rusqlite::params_from_iter(&values))? as u64;
            (service,trace,duration,kind,event_type)=db.query_row("SELECT coalesce(max(trim(service)<>''),0),coalesce(max(trim(trace)<>''),0),count(ms)>0,count(kind)>0,count(type)>0 FROM matches",[],|row|Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?,row.get(4)?)))?;
            read = total;
        }
        if !direct {
            use crate::engine::{self, Block, Literal};
            struct Row {
                event: Event,
                hit: bool,
                accepted: bool,
                first: Key,
                second: Key,
            }
            #[derive(Default)]
            struct Batch {
                rows: Vec<Row>,
                levels: Vec<String>,
                truncated: bool,
                error: Option<String>,
                bytes: usize,
                scanned: usize,
                offset: u64,
            }
            let literal = Literal::new(&query);
            let secondary =
                if query.second.is_empty() && !query.sort.is_empty() && query.sort != "time" {
                    "time"
                } else {
                    &query.second
                };
            let collect =
                |batch: &mut Batch, index: usize, mark: Mark, end: u64, raw: &str, bad: bool| {
                    batch.scanned += 1;
                    batch.offset = mark.offset;
                    batch.truncated |= bad && raw.ends_with(crate::TRUNCATED);
                    let plain;
                    let raw = if raw.contains('\x1b') {
                        plain = crate::strip_ansi(raw);
                        plain.as_str()
                    } else {
                        raw
                    };
                    if literal
                        .as_ref()
                        .is_some_and(|term| !term.possible(raw.as_bytes()))
                    {
                        return;
                    }
                    let raw_hit = pattern
                        .as_ref()
                        .is_some_and(|regex| query.field.is_empty() && regex.is_match(raw));
                    if query.analysis.is_none()
                        && !query.find
                        && query.field.is_empty()
                        && pattern.is_some()
                        && !raw_hit
                    {
                        return;
                    }
                    let event = sources[index].parse(mark, end, raw, bad);
                    let hit = raw_hit
                        || pattern.as_ref().is_some_and(|regex| {
                            !query.field.is_empty()
                                && filter::any_value(&event, &query.field, |value| {
                                    regex.is_match(value)
                                })
                        });
                    let eligible = query.accepts(&event, hit, &condition);
                    if eligible && query.analysis.is_none() {
                        batch.levels.push(event.level.clone());
                    }
                    let selected = |values: &Vec<String>| {
                        !event.level.is_empty() && values.contains(&event.level)
                    };
                    let accepted = eligible
                        && included.as_ref().is_none_or(selected)
                        && !excluded.as_ref().is_some_and(selected);
                    if !accepted && query.analysis.is_none() {
                        return;
                    }
                    batch.bytes += raw.len();
                    let first = key(&event, &query.sort);
                    let second = key(&event, secondary);
                    batch.rows.push(Row {
                        event,
                        hit,
                        accepted,
                        first,
                        second,
                    });
                };
            let mut previous = 0;
            let mut write = |(index, batch): (usize, Batch)| -> Fallible<()> {
                let source = &sources[index];
                if self.cancelled.load(Relaxed) {
                    return Err("已取消".into());
                }
                if batch.truncated {
                    let warning = format!("{} · 超过 1 MiB 的记录已截短", source.path.display());
                    if !errors.contains(&warning) {
                        errors.push(warning)
                    }
                }
                if let Some(error) = batch.error {
                    errors.push(format!("{} · {error}", source.path.display()));
                }
                for level in batch.levels {
                    level_total += 1;
                    if !level.is_empty() && (levels.len() < 25 || levels.contains_key(&level)) {
                        *levels.entry(level).or_default() += 1;
                    }
                }
                for Row {
                    event,
                    hit,
                    accepted,
                    first,
                    second,
                } in batch.rows
                {
                    if let Some(settings) = &query.cluster {
                        if accepted
                            && (settings.all()
                                || matches!(event.level.as_str(), "ERROR" | "FATAL")
                                || crate::analysis::STACK.is_match(&event.raw))
                        {
                            drain.record(&db, index, &event, settings)?;
                            count += 1
                        }
                        continue;
                    }
                    if let Some(collector) = &analysis {
                        collector.record(&db, index, source, &event, accepted)?;
                        count += u64::from(accepted);
                        continue;
                    }
                    service |= !event.service.trim().is_empty();
                    trace |= !event.trace.trim().is_empty();
                    duration |= event.ms.is_some();
                    kind |= event.fields.contains_key("kind");
                    event_type |= event.fields.contains_key("type");
                    if query.sort == "duration"
                        && query.desc
                        && let Some(ms) = event.ms
                    {
                        let rank = leaders.partition_point(|leader| leader.0 >= ms);
                        if rank < 3 {
                            leaders.insert(rank, (ms, event.id, event.line));
                            leaders.truncate(3);
                        }
                    }
                    insert.execute(params![
                        index,
                        event.line,
                        event.offset,
                        event.order,
                        event.level,
                        event.service,
                        event.fields.get("status"),
                        event.fields.get("kind"),
                        event.fields.get("type"),
                        hit,
                        first,
                        second,
                        event.end,
                        event.trace,
                        event.ms
                    ])?;
                    count += 1;
                    hits += u64::from(hit);
                }
                read += sources[previous..index]
                    .iter()
                    .map(|item| item.size())
                    .sum::<u64>();
                previous = index;
                let bytes = db
                    .query_row(
                        "SELECT page_size*page_count FROM pragma_page_size,pragma_page_count",
                        [],
                        |row| row.get::<_, u64>(0),
                    )
                    .unwrap_or_default();
                *self.progress.lock().unwrap() = json!({"disk":bytes,"estimate":total/4,"read":read+batch.offset,"total":total,"count":count,"hits":hits,"file":index+1,"leaders":leaders});
                Ok(())
            };
            if reuse {
                let sql = format!(
                    "SELECT source,offset,line,end_line FROM base.matches WHERE {} ORDER BY rowid",
                    predicates.join(" AND ")
                );
                let mut statement = db.prepare(&sql)?;
                let mut candidates = statement
                    .query_map(rusqlite::params_from_iter(&values), |row| {
                        Ok((
                            row.get::<_, usize>(0)?,
                            Mark {
                                offset: row.get(1)?,
                                line: row.get(2)?,
                            },
                            row.get::<_, u64>(3)?,
                        ))
                    })?
                    .peekable();
                while let Some(candidate) = candidates.next() {
                    let (index, start, last) = candidate?;
                    let mut expected = (start.offset, last);
                    let mut batch = Batch::default();
                    let mut invalid = false;
                    sources[index].walk(start, false, |mark, end, raw, bad| {
                        if expected != (mark.offset, end) {
                            invalid = true;
                            return false;
                        }
                        collect(&mut batch, index, mark, end, raw, bad);
                        if self.cancelled.load(Relaxed)
                            || batch.scanned >= 2048
                            || batch.bytes >= 2_097_152
                        {
                            return false;
                        }
                        if let Some(Ok((next, pos, until))) = candidates.peek()
                            && *next == index
                            && pos.line == end + 1
                        {
                            expected = (pos.offset, *until);
                            candidates.next();
                            return true;
                        }
                        false
                    })?;
                    if invalid || batch.scanned == 0 {
                        return Err("缓存位置失效，请重新查询".into());
                    }
                    write((index, batch))?;
                }
            } else {
                engine::ordered(
                    &sources,
                    &self.cancelled,
                    |Block {
                         index,
                         start,
                         until,
                     },
                     send| {
                        let mut batch = Batch::default();
                        let mut accept = |mark, end, raw: &str, bad| {
                            if self.cancelled.load(Relaxed) {
                                return false;
                            }
                            collect(&mut batch, index, mark, end, raw, bad);
                            if batch.scanned >= 2048 || batch.bytes >= 2_097_152 {
                                return send((index, std::mem::take(&mut batch)));
                            }
                            true
                        };
                        let source = &sources[index];
                        let result = if until < source.size() {
                            source.check().and_then(|()| {
                                source.walk_text(start, false, until, |mark, end, raw, bad, _| {
                                    accept(mark, end, raw, bad)
                                })
                            })
                        } else {
                            source.walk(start, false, accept)
                        };
                        batch.error = result.err();
                        if batch.scanned > 0 || batch.error.is_some() {
                            send((index, batch));
                        }
                    },
                    &mut write,
                )?;
            }
            if self.cancelled.load(Relaxed) {
                return Err("已取消".into());
            }
            read = total;
        }
        drop(insert);
        if query.cluster.is_some() {
            let groups = crate::clusters::finish(&db)?;
            let summary = json!({"count":count,"groups":groups,"errors":errors});
            return Ok(Output {
                db,
                sources,
                summary,
                pattern: None,
                cache: None,
            });
        }
        if let Some(collector) = analysis {
            *self.progress.lock().unwrap() =
                json!({"read":read,"total":total,"count":count,"sorting":true});
            let mut summary = collector.finish(&db)?;
            summary["events"] = json!(count);
            summary["errors"] = json!(errors);
            return Ok(Output {
                db,
                sources,
                summary,
                pattern: None,
                cache: None,
            });
        }
        *self.progress.lock().unwrap() = json!({"read":read,"total":total,"count":count,"hits":hits,"sorting":true,"leaders":leaders});
        let direction = |desc| if desc { "DESC" } else { "ASC" };
        let order = if query.sort.is_empty() {
            String::new()
        } else {
            format!(
                "ORDER BY first_key {} NULLS LAST, second_key {} NULLS LAST, rowid ASC",
                direction(query.desc),
                direction(query.second_desc)
            )
        };
        db.execute_batch(&format!(
            "CREATE TABLE ranked(source,line,offset,hit,stamp,fault,end_line);
            INSERT INTO ranked SELECT source,line,offset,hit,stamp,level IN ('ERROR','FATAL'),end_line FROM matches {order};
            CREATE INDEX faults ON ranked(fault) WHERE fault;"
        ))?;
        if query.find && hits > 0 {
            db.execute_batch("CREATE TABLE found(position);INSERT INTO found SELECT rowid FROM ranked WHERE hit=1 ORDER BY rowid;")?;
        }
        let mut facets = BTreeMap::new();
        for field in ["level", "service", "status", "kind", "type"] {
            if (field == "kind" && !kind) || (field == "type" && !event_type) {
                continue;
            }
            let mut stmt=db.prepare(&format!("SELECT {field},count(*) FROM matches WHERE {field}<>'' GROUP BY {field} ORDER BY count(*) DESC,{field} LIMIT 25"))?;
            let values = stmt
                .query_map([], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, u64>(1)?))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            facets.insert(field, values);
        }
        let (first, last, missing): (Option<i64>, Option<i64>, u64) = db.query_row(
            "SELECT min(stamp),max(stamp),count(*)-count(stamp) FROM matches",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )?;
        let mut bins = vec![];
        let mut origin = 0;
        let mut width = 1;
        if let (Some(min), Some(max)) = (first, last) {
            while (i128::from(max) - i128::from(min)) / i128::from(width) >= 80 {
                width *= 10
            }
            origin = min.div_euclid(width).saturating_mul(width);
            bins.resize_with(
                ((i128::from(max) - i128::from(origin)) / i128::from(width) + 1) as usize,
                BTreeMap::new,
            );
            let mut stmt=db.prepare("SELECT CAST((stamp-?1)/?2 AS INTEGER),level,count(*) FROM matches WHERE stamp IS NOT NULL GROUP BY 1,2")?;
            let mut rows = stmt.query(params![origin, width])?;
            while let Some(row) = rows.next()? {
                bins[row.get::<_, usize>(0)?]
                    .insert(row.get::<_, String>(1)?, row.get::<_, u64>(2)?);
            }
        }
        if build && errors.is_empty() {
            db.execute_batch("CREATE INDEX by_trace ON matches(trace) WHERE trace<>'';COMMIT;")?;
        } else {
            db.execute_batch("DROP TABLE matches;COMMIT;")?;
            if build {
                cache = None
            }
        }
        if reuse {
            db.execute_batch("DETACH DATABASE base;")?;
        }
        let summary = json!({"reused":reuse,"count":count,"hits":hits,"facets":facets,"origin":origin,"width":width,"bins":bins,"missing":missing,"errors":errors,
            "firstStamp":first,"lastStamp":last,"levels":levels,"levelTotal":level_total,"columns":{"service":service,"trace":trace,"duration":duration}});
        Ok(Output {
            db,
            sources,
            summary,
            pattern,
            cache,
        })
    }
}
impl Output {
    fn trace_profile(&mut self, job: &Job) -> Fallible<()> {
        self.db.execute_batch("BEGIN;CREATE TABLE spans(span TEXT,ms REAL,start INTEGER,finish INTEGER,statement TEXT);")?;
        let count = self.summary["count"].as_u64().unwrap_or_default() as usize;
        let mut insert = self.db.prepare("INSERT INTO spans VALUES(?,?,?,?,?)")?;
        for start in (0..count).step_by(PAGE) {
            if job.cancelled.load(Relaxed) {
                return Err("已取消".into());
            }
            let page = self.page(start, None)?;
            for row in page["rows"].as_array().unwrap() {
                let fields = &row["fields"];
                let field = |keys: &[&str]| {
                    keys.iter()
                        .find_map(|key| fields[*key].as_str().filter(|text| !text.is_empty()))
                };
                let end = row["stamp"].as_i64();
                let ms = row["ms"].as_f64();
                let begin = end.map(|stamp| {
                    stamp.saturating_sub((ms.unwrap_or_default() * 1000.).round() as i64)
                });
                insert.execute(params![
                    field(&["span", "spanId", "span_id"]),
                    ms,
                    begin,
                    end,
                    field(&["sql", "statement", "db.statement"])
                ])?;
            }
        }
        drop(insert);
        self.db
            .execute_batch("CREATE INDEX span_id ON spans(span);COMMIT")?;
        let (from, until): (Option<i64>, Option<i64>) =
            self.db
                .query_row("SELECT min(start),max(finish) FROM spans", [], |row| {
                    Ok((row.get(0)?, row.get(1)?))
                })?;
        self.summary["from"] = json!(from);
        self.summary["until"] = json!(until);
        self.summary["profile"] = json!(true);
        let mut sql=self.db.prepare("SELECT statement,count(*),sum(ms) FROM spans WHERE statement IS NOT NULL GROUP BY statement HAVING count(*)>1 ORDER BY sum(ms) DESC LIMIT 20")?;
        let repeated=sql.query_map([],|row|Ok(json!({"sql":row.get::<_,String>(0)?,"count":row.get::<_,usize>(1)?,"ms":row.get::<_,Option<f64>>(2)?})))?.collect::<rusqlite::Result<Vec<_>>>()?;
        self.summary["repeated"] = crate::masked(json!(repeated));
        Ok(())
    }
    fn linked(&self, trace: &str) -> Fallible<Option<Self>> {
        for source in &self.sources {
            source.check()?
        }
        let mut select=self.db.prepare("SELECT source,line,offset FROM links WHERE trace=? ORDER BY stamp NULLS LAST,source,line LIMIT 1001")?;
        let mut matches = select.query([trace])?;
        let db = Connection::open_in_memory()?;
        db.execute_batch("CREATE TABLE ranked(source,line,offset,hit);")?;
        let mut count = 0;
        while let Some(row) = matches.next()? {
            if count == 1000 {
                return Ok(None);
            }
            db.prepare_cached("INSERT INTO ranked VALUES(?,?,?,0)")?
                .execute(params![
                    row.get::<_, usize>(0)?,
                    row.get::<_, u64>(1)?,
                    row.get::<_, u64>(2)?
                ])?;
            count += 1
        }
        Ok(Some(Self {
            db,
            sources: self.sources.clone(),
            summary: json!({"count":count,"errors":[],"indexed":true}),
            pattern: None,
            cache: None,
        }))
    }
    pub(crate) fn disk_bytes(&self) -> u64 {
        let retained = self
            .cache
            .as_ref()
            .filter(|file| self.db.path() != file.path().to_str())
            .and_then(|file| file.as_file().metadata().ok())
            .map_or(0, |info| info.len());
        retained
            + self
                .db
                .query_row(
                    "SELECT page_size*page_count FROM pragma_page_size,pragma_page_count",
                    [],
                    |row| row.get::<_, u64>(0),
                )
                .unwrap_or_default()
    }
    pub(crate) fn page(&self, start: usize, hit: Option<usize>) -> Fallible<Value> {
        self.page_limit(start, hit, PAGE)
    }
    pub(crate) fn page_limit(
        &self,
        mut start: usize,
        hit: Option<usize>,
        limit: usize,
    ) -> Fallible<Value> {
        let mut focus = None;
        if let Some(number) = hit {
            let position: usize = self.db.query_row(
                "SELECT position FROM found WHERE rowid=?",
                [number.saturating_add(1)],
                |row| row.get(0),
            )?;
            start = (position - 1) / limit * limit;
            focus = Some(position - 1 - start);
        }
        let mut stmt = self.db.prepare(
            "SELECT source,line,offset,hit FROM ranked WHERE rowid>? ORDER BY rowid LIMIT ?",
        )?;
        let positions = stmt
            .query_map(params![start.min(i64::MAX as usize), limit], |row| {
                Ok((
                    row.get::<_, usize>(0)?,
                    Mark {
                        line: row.get(1)?,
                        offset: row.get(2)?,
                    },
                    row.get::<_, bool>(3)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut rows = Vec::with_capacity(positions.len());
        while let Some(&(index, mark, _)) = positions.get(rows.len()) {
            let source = &self.sources[index];
            let before = rows.len();
            source.walk(mark, false, |pos, end, raw, bad| {
                let Some(&(next, expected, matched)) = positions.get(rows.len()) else {
                    return false;
                };
                if index != next || expected.offset != pos.offset || expected.line != pos.line {
                    return false;
                }
                let event = source.parse(pos, end, raw, bad);
                let mut data = json!(event);
                data["matched"] = json!(matched);
                rows.push(data);
                positions
                    .get(rows.len())
                    .is_some_and(|(next, expected, _)| *next == index && expected.line == end + 1)
            })?;
            if rows.len() == before {
                return Err("记录位置失效，请重新查询".into());
            }
        }
        if self.summary["profile"] == true {
            let mut find = self
                .db
                .prepare("SELECT min(ms),count(*) FROM spans WHERE span=?")?;
            for row in &mut rows {
                let fields = &row["fields"];
                if let Some(parent) = ["parent", "parentSpanId", "parent_span_id"]
                    .iter()
                    .find_map(|name| fields[*name].as_str().filter(|text| !text.is_empty()))
                {
                    let (ms, count): (Option<f64>, usize) =
                        find.query_row([parent], |record| Ok((record.get(0)?, record.get(1)?)))?;
                    row["parents"] = json!(count);
                    if count == 1 {
                        row["parentMs"] = json!(ms)
                    }
                }
            }
        }
        if self.summary.get("stats").is_some() {
            crate::analysis::decorate(&self.db, &self.sources, start, &mut rows)?;
        }
        Ok(json!({"rows":rows,"start":start,"focus":focus}))
    }
}
