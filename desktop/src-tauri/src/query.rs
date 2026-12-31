use crate::{Event, Library, Mark, PAGE, Result, Source, filter, metrics};
use regex::RegexBuilder;
use rusqlite::{Connection, params, types::Value as Key};
use serde::Deserialize;
use serde_json::{Value, json};
mod bitmap;
pub(crate) mod columnar;
#[cfg(test)]
mod groups;
#[cfg(feature = "storage-lab")]
pub mod lab;
mod long_text;
mod page;
mod projection;
impl Truncations {
    fn record(&mut self, id: u32, mark: Mark, bytes: u64, selected: bool) {
        self.total += 1;
        self.selected += usize::from(selected);
        if self.examples.len() < 12 {
            self.examples.push(json!({"id":id,"line":mark.line,"offset":mark.offset,"bytes":bytes,"selected":selected}));
        }
    }
}

#[derive(Default, serde::Serialize)]
struct Truncations {
    total: usize,
    selected: usize,
    examples: Vec<Value>,
}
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
    pub full_text: bool,
    pub analysis: Option<crate::analysis::Settings>,
    pub cluster: Option<crate::clusters::Settings>,
    pub related: Option<String>,
    pub instance: Option<crate::incident::Instance>,
    pub ids: Vec<u32>,
    pub lane: Option<usize>,
    pub after_lines: Option<BTreeMap<u32, u64>>,
    pub pins: Option<std::collections::BTreeSet<(u32, u64)>>,
    pub text: String,
    pub field: String,
    pub regex: bool,
    pub sensitive: bool,
    pub find: bool,
    pub within: Vec<Keyword>,
    #[serde(default)]
    pub facet_fields: Vec<String>,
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
    pub(crate) fn context_filter(&self) -> Result<impl Fn(&Event) -> bool + '_> {
        let condition = self.condition()?;
        let matcher = pattern(&self.text, self.regex, self.sensitive)?;
        Ok(move |event: &Event| {
            let hit = filter::any_value(event, &self.field, |value| matcher.is_match(value));
            self.accepts(event, hit, &condition)
        })
    }

    pub(crate) fn condition(&self) -> Result<impl Fn(&Event) -> bool + use<>> {
        self.with_predicate(filter::compile(&self.expression)?)
    }
    fn with_predicate(
        &self,
        condition: filter::Predicate,
    ) -> Result<impl Fn(&Event) -> bool + use<>> {
        let pins = self.pins.clone();
        let boundaries = self.after_lines.clone();
        let mut keywords = Vec::new();
        for term in &self.within {
            let matcher = pattern(&term.text, term.regex, term.sensitive)?;
            keywords.push((term.field.clone(), matcher));
        }
        Ok(move |event: &Event| {
            boundaries.as_ref().is_none_or(|limits| {
                limits
                    .get(&event.id)
                    .is_some_and(|first| event.line >= *first)
            }) && pins
                .as_ref()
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
impl Library {
    pub(crate) fn query_storage(&self) -> (u64, usize) {
        let mut bytes = 0;
        let mut indexes = 0;
        for source in &self.sources {
            if let Some(index) = &source.progress.lock().unwrap().columns {
                bytes += index.bytes as u64;
            }
        }
        if let Some(base) = &self.base {
            indexes += base.cache.bytes();
        }
        for (_, output) in self.queries.iter().filter_map(|slot| slot.current.as_ref()) {
            let output = output.lock().unwrap();
            if let Some(scratch) = &output._scratch {
                bytes += scratch.as_file().metadata().map_or(0, |info| info.len());
            }
        }
        (bytes, indexes)
    }
    pub fn refresh_live_query(&mut self, token: u64) -> Result<Value> {
        self.live_status();
        let Ok(mut output) = self.result(token) else {
            return Ok(json!({"incremental":false}));
        };
        let mut sources = vec![];
        for previous in &output.sources {
            let source = &self.sources[self.find(previous.id)?];
            match (&previous.snapshot, &source.snapshot) {
                (Some(old), Some(new))
                    if previous.watermark.1 == source.watermark.1
                        && previous.watermark.2 == source.watermark.2
                        && source.watermark.0.checked_sub(previous.watermark.0)
                            == new.len().checked_sub(old.len()).map(|delta| delta as u64)
                        && old.last().is_none_or(|row| {
                            new.get(old.len() - 1)
                                .is_some_and(|last| Arc::ptr_eq(row, last))
                        }) => {}
                (None, None) if Arc::ptr_eq(previous, source) => source.check()?,
                _ => return Ok(json!({"incremental":false})),
            }
            sources.push(source.clone());
        }
        output.append(sources).map_err(|error| error.to_string())
    }
}
struct LiveQuery {
    query: Query,
    condition: filter::Predicate,
    included: Option<Vec<String>>,
    excluded: Option<Vec<String>>,
}
impl Output {
    fn append(&mut self, sources: Vec<Arc<Source>>) -> Fallible<Value> {
        let Some(LiveQuery {
            query,
            condition,
            included,
            excluded,
        }) = &self.live
        else {
            return Ok(json!({"incremental":false}));
        };
        let mut summary = self.summary.clone();
        let mut known = std::collections::BTreeSet::new();
        let mut added = 0;
        let mut timed = Vec::new();
        let db = self.db.transaction()?;
        let mut additions = Vec::new();
        for (index, source) in sources.iter().enumerate() {
            let Some(rows) = &source.snapshot else {
                continue;
            };
            let start = self.sources[index].snapshot.as_ref().unwrap().len();
            for (offset, row) in rows.iter().enumerate().skip(start) {
                additions.push((index, offset, row));
            }
        }
        if sources.len() > 1 && sources.iter().all(|source| source.snapshot.is_some()) {
            additions.sort_unstable_by_key(|(_, _, row)| row.sequence);
        }
        for (index, offset, row) in additions {
            let source = &sources[index];
            let event = source.parse(
                Mark {
                    line: row.line,
                    offset: offset as u64,
                },
                row.end,
                &crate::strip_ansi(&row.raw),
                row.malformed,
            );
            let hit = self.pattern.as_ref().is_some_and(|regex| {
                filter::any_value(&event, &query.field, |value| regex.is_match(value))
            });
            if !query.accepts(&event, hit, condition) {
                continue;
            }
            let level = &event.level;
            if !level.is_empty()
                && (summary["levels"].as_object().unwrap().len() < 25
                    || summary["levels"].get(level).is_some())
            {
                increment(&mut summary["levels"][level])
            }
            increment(&mut summary["levelTotal"]);
            let selected = |values: &Vec<String>| !level.is_empty() && values.contains(level);
            if !included.as_ref().is_none_or(selected) || excluded.as_ref().is_some_and(selected) {
                continue;
            }
            discover(&db, event.fields.keys(), &mut known)?;
            metrics::append_facets(&db, &query.facet_fields, &event)?;
            if let Some(stamp) = event.order {
                timed.push((stamp, level.clone()))
            } else {
                increment(&mut summary["missing"])
            }
            db.prepare_cached("INSERT INTO matches VALUES(?,?,?,?,?,?,?,?,?,?,NULL,NULL,?,?,?)")?
                .execute(params![
                    index,
                    event.line,
                    event.offset,
                    event.order,
                    level,
                    event.service,
                    filter::status(&event),
                    event.fields.get("kind"),
                    event.fields.get("type"),
                    hit,
                    event.end,
                    event.trace,
                    event.ms
                ])?;
            let position = db
                .prepare_cached("INSERT INTO ranked VALUES(?,?,?,?,?,?,?)")?
                .insert(params![
                    index,
                    event.line,
                    event.offset,
                    hit,
                    event.order,
                    matches!(level.as_str(), "ERROR" | "FATAL"),
                    event.end
                ])?;
            if hit {
                increment(&mut summary["hits"]);
                if query.find {
                    db.prepare_cached("INSERT INTO found VALUES(?)")?
                        .execute([position])?;
                }
            }
            for (column, available) in [
                ("service", !event.service.is_empty()),
                ("trace", !event.trace.is_empty()),
                ("duration", event.ms.is_some()),
            ] {
                if available {
                    summary["columns"][column] = json!(true)
                }
            }
            increment(&mut summary["count"]);
            added += 1;
        }
        if added > 0 {
            field_summary(&db, &query.facet_fields, &mut summary)?;
            append_bins(&mut summary, timed);
        }
        db.commit()?;
        self.sources = sources;
        self.summary = summary;
        Ok(json!({"summary":self.summary,"incremental":true,"added":added}))
    }
}
fn increment(value: &mut Value) {
    *value = json!(value.as_u64().unwrap_or_default() + 1)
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

type Cache = columnar::Base;
#[derive(Default)]
struct Job {
    cache: Option<Arc<Cache>>,
    ids: Vec<u32>,
    cancelled: Arc<AtomicBool>,
    progress: Mutex<Value>,
    result: Mutex<Option<Result<Output>>>,
}
#[cfg(test)]
type Window = Box<dyn Fn(usize, usize) -> Vec<u64> + Send + Sync>;

type PagePositions = (usize, Option<usize>, Vec<(usize, Mark, bool)>);

pub(crate) struct Output {
    pub(crate) columns: Option<Arc<columnar::ColumnarResult>>,
    pub(crate) db: Connection,
    _scratch: Option<Arc<tempfile::NamedTempFile>>,
    cache: Option<Arc<Cache>>,
    pub(crate) sources: Vec<Arc<Source>>,
    pub(crate) summary: Value,
    pattern: Option<regex::Regex>,
    live: Option<LiveQuery>,
}
#[derive(Default)]
pub(crate) struct Queries {
    snapshot: u64,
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
    cache: Arc<Cache>,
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
    pub fn search(&mut self, token: u64, query: Query) -> Result<()> {
        self.search_with_notify(token, query, || {})
    }

    pub fn search_with_notify(
        &mut self,
        token: u64,
        mut query: Query,
        notify: impl FnOnce() + Send + 'static,
    ) -> Result<()> {
        let instance = query.instance.take();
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
        } else if let Some(lane) = query.lane {
            if lane >= 3 || query.ids.len() != 1 {
                return Err("并排阅读栏无效".into());
            }
            3 + lane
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
            .map(|base| base.cache.clone())
            .or_else(|| {
                sources
                    .iter()
                    .map(|source| source.progress.lock().unwrap().columns.clone())
                    .collect::<Option<Vec<_>>>()
                    .map(|files| Arc::new(Cache::new(files)))
            });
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
                if slot == 0
                    && output.columns.is_none()
                    && output.live.is_none()
                    && output.summary["count"]
                        .as_u64()
                        .is_some_and(|count| count <= 2048)
                    && output
                        .sources
                        .iter()
                        .all(|source| source.size() <= 2_000_000 && source.snapshot.is_none())
                {
                    let mut counts = crate::incident::Counts::default();
                    let mut visited = 0usize;
                    let read = output.visit(|event| {
                        if job.cancelled.load(Relaxed) {
                            return Err("已取消".into());
                        }
                        visited += 1;
                        counts.add(&event);
                        Ok(())
                    });
                    if read.is_ok() && output.summary["count"] == visited {
                        output.summary["http"] = counts.http();
                        output.summary["error_events"] = json!(counts.errors);
                        output.summary["error_rate"] =
                            json!((visited > 0).then(|| counts.errors as f64 / visited as f64));
                    }
                }
                if slot >= 3 && output.columns.is_none() {
                    output
                        .db
                        .execute_batch(
                            "CREATE INDEX lane_time ON ranked(stamp) WHERE stamp IS NOT NULL",
                        )
                        .map_err(|error| error.to_string())?;
                    output.cache = None;
                }
                if slot == 2 {
                    output
                        .trace_profile(&job, instance)
                        .map_err(|error| error.to_string())?
                }
                Ok(output)
            })();
            *job.result.lock().unwrap() = Some(result);
            if !job.cancelled.load(Relaxed) {
                notify();
            }
        });
        Ok(())
    }
    pub fn trace_content(&self, token: u64, copy: bool) -> Result<Value> {
        self.prepare_trace_content(token)?(copy)
    }
    pub fn prepare_trace_content(
        &self,
        token: u64,
    ) -> Result<impl FnOnce(bool) -> Result<Value> + Send + use<>> {
        let (_, output) = self.queries[2]
            .current
            .as_ref()
            .filter(|(active, _)| *active == token)
            .ok_or("请求已更新")?;
        let output = output.clone();
        Ok(move |copy| {
            let output = output.lock().unwrap();
            let count = output.summary["count"].as_u64().unwrap_or_default() as usize;
            let mut pins = vec![];
            let mut text = String::new();
            for start in (0..count).step_by(PAGE) {
                let page = output
                    .page_limit(start, None, PAGE, true)
                    .map_err(|error| error.to_string())?;
                for row in page["rows"].as_array().ok_or("读取失败")? {
                    if copy {
                        text.push_str(row["raw"].as_str().unwrap_or_default());
                        text.push('\n');
                        if text.len() > 8 * 1024 * 1024 {
                            return Err("链路超过 8 MiB，请使用证据包".into());
                        }
                    } else {
                        pins.push(json!([row["id"], row["line"]]))
                    }
                }
            }
            Ok(json!({"pins":pins,"text":text}))
        })
    }
    pub fn locate(&self, token: u64, target: Value) -> Result<usize> {
        let slot = match target.get("lane").and_then(Value::as_u64) {
            None => 0,
            Some(lane @ 0..=2) => 3 + lane as usize,
            Some(_) => return Err("并排阅读栏无效".into()),
        };
        let (active, result) = self.queries[slot]
            .current
            .as_ref()
            .ok_or("请先生成查询结果")?;
        if *active != token {
            return Err("结果已更新".into());
        }
        let output = result.lock().unwrap();
        let kind = target["kind"].as_str().unwrap_or_default();
        let value = target["position"].as_i64().unwrap_or(-1).saturating_add(1);
        if let Some(columns) = &output.columns {
            return columns.locate(&output.sources, &target, kind, value);
        }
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
            for source in &self.sources {
                source.progress.lock().unwrap().columns = None;
            }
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
        if token == 0 {
            for source in &self.sources {
                columnar::cache::clear(source);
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
        if let Some(cache) = &output.cache {
            for (source, file) in output.sources.iter().zip(&cache.files) {
                source.progress.lock().unwrap().columns = Some(file.clone());
            }
            self.base = Some(Base {
                sources: output.sources.iter().map(Arc::downgrade).collect(),
                cache: cache.clone(),
            });
        }
        let summary = output.summary.clone();
        static NEXT_SNAPSHOT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        queries.snapshot = NEXT_SNAPSHOT.fetch_add(1, Relaxed);
        queries.current = Some((token, Arc::new(Mutex::new(output))));
        Ok(json!({"summary":summary}))
    }
    pub fn query_page(&self, token: u64, start: usize, hit: Option<usize>) -> Result<Value> {
        self.query_window(token, start, PAGE, hit)
    }
    pub fn validate_prefetched(&self, token: u64, (snapshot, epoch): (u64, u64)) -> Result<bool> {
        let Some((active, output)) = &self.queries[0].current else {
            return Ok(false);
        };
        if *active != token
            || snapshot != self.queries[0].snapshot
            || epoch != crate::privacy::generation()
        {
            return Ok(false);
        }
        let output = output.lock().unwrap();
        if output.live.is_some() {
            return Ok(false);
        }
        for source in &output.sources {
            source.check()?;
        }
        Ok(epoch == crate::privacy::generation())
    }
    pub fn query_columns(
        &self,
        token: u64,
        start: usize,
        limit: usize,
        hit: Option<usize>,
        columns: &[String],
    ) -> Result<Value> {
        let visible = columns
            .iter()
            .map(String::as_str)
            .chain(["method", "path"])
            .collect::<std::collections::HashSet<_>>();
        self.buffered_window(token, start, limit, hit, Some(&visible))
    }
    pub fn buffered_window(
        &self,
        token: u64,
        start: usize,
        limit: usize,
        hit: Option<usize>,
        visible: Option<&std::collections::HashSet<&str>>,
    ) -> Result<Value> {
        let epoch = crate::privacy::generation();
        let mut page = self.window_with_columns(token, start, limit, hit, visible)?;
        if epoch != crate::privacy::generation() {
            return Err("隐私设置已更新，请重新查询".into());
        }
        if hit.is_none() && limit >= PAGE {
            page["pageEpoch"] = json!([self.queries[0].snapshot, epoch]);
        }
        Ok(page)
    }
    pub fn query_window(
        &self,
        token: u64,
        start: usize,
        limit: usize,
        hit: Option<usize>,
    ) -> Result<Value> {
        self.window_with_columns(token, start, limit, hit, None)
    }
    fn window_with_columns(
        &self,
        token: u64,
        start: usize,
        limit: usize,
        hit: Option<usize>,
        visible: Option<&std::collections::HashSet<&str>>,
    ) -> Result<Value> {
        let (_, output) = self
            .queries
            .iter()
            .filter_map(|queries| queries.current.as_ref())
            .find(|(active, _)| *active == token)
            .ok_or("结果已更新")?;
        let output = output.lock().unwrap();
        let mut page = output
            .page_limit(start, hit, limit.clamp(1, 512), true)
            .map_err(|error| error.to_string())?;
        decorate_window(&mut page, visible, output.pattern.as_ref());
        Ok(page)
    }

    pub fn reader_query(&self, token: u64) -> Result<ReaderQuery> {
        let (slot, output) = self
            .queries
            .iter()
            .find_map(|q| {
                let (active, output) = q.current.as_ref()?;
                (*active == token).then_some((q, output))
            })
            .ok_or("结果已更新")?;
        Ok(ReaderQuery {
            snapshot: slot.snapshot,
            output: output.clone(),
            epoch: crate::privacy::generation(),
        })
    }

    pub fn current_reader_query(&self, request: &ReaderQuery) -> bool {
        request.epoch == crate::privacy::generation()
            && self.queries.iter().any(|q| {
                q.snapshot == request.snapshot
                    && q.current
                        .as_ref()
                        .is_some_and(|(_, out)| Arc::ptr_eq(out, &request.output))
            })
    }
}

pub struct ReaderQuery {
    output: Arc<Mutex<Output>>,
    snapshot: u64,
    epoch: u64,
}

impl ReaderQuery {
    pub fn read(
        &self,
        start: usize,
        limit: usize,
        hit: Option<usize>,
        columns: Option<&[String]>,
        reuse: Option<(u64, u64)>,
        kv: bool,
    ) -> Result<Value> {
        let output = self.output.lock().unwrap();
        let epoch = (self.snapshot, self.epoch);
        let stable = output.live.is_none();
        if stable && hit.is_none() && reuse == Some(epoch) {
            let sources = output.sources.clone();
            drop(output);
            for source in sources {
                source.check()?;
            }
            return Ok(json!({"reuse":true}));
        }
        let limit = limit.clamp(1, 512);
        let pattern = output.pattern.clone();
        let mut page =
            if stable && output.summary["profile"] != true && output.summary.get("stats").is_none()
            {
                let (start, focus, positions) = output
                    .positions(start, hit, limit)
                    .map_err(|err| err.to_string())?;
                let sources = output.sources.clone();
                let cache = output.cache.clone();
                drop(output);
                let rows = if crate::privacy::mask_reading()
                    && let Some(cache) = cache
                {
                    cache
                        .pages
                        .read(&sources, positions, start)
                        .map_err(|err| err.to_string())?
                } else {
                    let rows = page::read(&sources, positions).map_err(|err| err.to_string())?;
                    crate::privacy::reading(Value::Array(rows))
                        .as_array_mut()
                        .map(std::mem::take)
                        .unwrap()
                };
                page::response(rows, start, focus)
            } else {
                let page = output
                    .page_limit(start, hit, limit, false)
                    .map_err(|err| err.to_string())?;
                drop(output);
                crate::privacy::reading(page)
            };
        let visible = columns.map(|keys| {
            keys.iter()
                .map(String::as_str)
                .chain(["method", "path"])
                .collect()
        });
        if kv {
            for row in page["rows"].as_array_mut().unwrap() {
                crate::reading::compact_fields(row, pattern.as_ref());
            }
        }
        decorate_window(&mut page, visible.as_ref(), pattern.as_ref());
        if stable && hit.is_none() && limit >= PAGE {
            page["pageEpoch"] = json!(epoch);
        }
        Ok(page)
    }
}

fn decorate_window(
    page: &mut Value,
    visible: Option<&std::collections::HashSet<&str>>,
    pattern: Option<&regex::Regex>,
) {
    if let Some(visible) = visible {
        for row in page["rows"].as_array_mut().unwrap() {
            if let Some(fields) = row["fields"].as_object_mut() {
                let count = fields.len();
                fields.retain(|key, _| visible.contains(key.as_str()));
                if count != fields.len() {
                    row["partial"] = json!(true);
                }
            }
        }
    }
    if let Some(regex) = pattern {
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
}

pub(crate) type Fallible<T> = std::result::Result<T, Box<dyn std::error::Error>>;

struct BatchInsert<'db> {
    statement: rusqlite::Statement<'db>,
    bound: usize,
}
impl<'db> BatchInsert<'db> {
    fn new(db: &'db Connection) -> Fallible<Self> {
        let rows = ["(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"; 32].join(",");
        let statement = db.prepare(&format!(
            "INSERT INTO matches SELECT * FROM (VALUES {rows}) WHERE column2 IS NOT NULL"
        ))?;
        Ok(Self {
            statement,
            bound: 0,
        })
    }

    fn push(&mut self, row: &[&dyn rusqlite::ToSql]) -> Fallible<()> {
        for value in row {
            self.bound += 1;
            self.statement.raw_bind_parameter(self.bound, *value)?;
        }
        if self.bound == self.statement.parameter_count() {
            self.statement.raw_execute()?;
            self.statement.clear_bindings();
            self.bound = 0;
        }
        Ok(())
    }

    fn finish(mut self) -> Fallible<()> {
        if self.bound != 0 {
            self.statement.raw_execute()?;
        }
        Ok(())
    }
}
fn check_capacity(rows: u64, quota: u64) -> Fallible<()> {
    let minimum = rows.saturating_mul(20);
    if minimum > quota {
        return Err(format!(
            "已定位 {rows} 条记录，字段库至少需要 {} MiB，当前单库配额为 {} MiB。请缩小来源范围或在设置中调整缓存配额，仍可浏览和搜索原文。",
            minimum.div_ceil(1 << 20), quota >> 20
        ).into());
    }
    Ok(())
}

#[test]
fn capacity_preflight_respects_single_database_quota() {
    assert!(check_capacity(20_000_000, 2048 << 20).is_ok());
    assert!(check_capacity(200_000_000, 2048 << 20).is_err());
    assert!(check_capacity(200_000_000, 16384 << 20).is_ok());
}

impl Job {
    fn run(&self, query: Query, sources: Vec<Arc<Source>>) -> Result<Output> {
        self.execute(query, sources)
            .map_err(|error| error.to_string())
    }
    fn execute(&self, mut query: Query, sources: Vec<Arc<Source>>) -> Fallible<Output> {
        let arrival_order = query.sort.is_empty()
            && sources.len() > 1
            && sources.iter().all(|source| source.snapshot.is_some());
        let (predicate, pipeline) = filter::parse(&query.expression)?;

        query
            .facet_fields
            .retain(|field| !metrics::DEFAULTS.contains(&field.as_str()) && !field.is_empty());
        query.facet_fields.sort();
        query.facet_fields.dedup();
        let pattern = (!query.text.is_empty())
            .then(|| pattern(&query.text, query.regex, query.sensitive))
            .transpose()?;
        let reuse = self.cache.is_some() && query.analysis.is_none() && query.cluster.is_none();
        if columnar::eligible(&query, &predicate, pipeline.as_ref())
            && sources.iter().all(|source| source.snapshot.is_none())
        {
            let cache = if reuse {
                self.cache.clone()
            } else {
                let quota =
                    u64::from(crate::settings::load().unwrap_or_default().cache_quota_mib) << 20;
                check_capacity(
                    sources
                        .iter()
                        .map(|source| source.progress.lock().unwrap().count as u64)
                        .sum(),
                    quota,
                )?;
                columnar::build(self, &sources)?
            };
            if let Some(cache) = cache
                && columnar::supports(&cache, &query, &predicate, pipeline.as_ref())
            {
                for source in &sources {
                    source.check()?
                }
                let (result, mut summary) = columnar::ColumnarResult::execute(
                    cache.clone(),
                    &sources,
                    &query,
                    &predicate,
                    self,
                )?;
                if let Some(pipe) = &pipeline {
                    summary["statsTable"] = result.pipeline(pipe, &self.cancelled)?
                }
                if query.lane.is_none()
                    && result.len() <= 2048
                    && sources.iter().all(|source| source.size() <= 2_000_000)
                {
                    result.small_summary(&mut summary);
                }
                for source in &sources {
                    source.check()?
                }
                let publish = reuse
                    || query.expression.is_empty()
                        && query.include.is_empty()
                        && query.exclude.is_empty()
                        && query.range.is_none()
                        && query.pins.is_none()
                        && query.after_lines.is_none();
                return Ok(Output {
                    columns: Some(Arc::new(result)),
                    db: Connection::open_in_memory()?,
                    _scratch: None,
                    cache: publish.then_some(cache),
                    sources,
                    summary,
                    pattern: None,
                    live: None,
                });
            }
        }
        let mut referenced = Vec::new();
        predicate.referenced_fields(&mut referenced);
        let mut present = vec![false; referenced.len()];
        let condition = query.with_predicate(predicate.compile())?;
        let (scratch, quota) = crate::settings::cache_file()?;
        let scratch = Arc::new(scratch);
        let db = Connection::open(scratch.path())?;
        let page_size: u64 = db.pragma_query_value(None, "page_size", |row| row.get(0))?;
        db.pragma_update(None, "max_page_count", quota / page_size)?;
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
            CREATE TABLE facet_items(field TEXT,val TEXT);
            CREATE TABLE known(name TEXT PRIMARY KEY);
            CREATE TABLE matches(source, line, offset, stamp, level, service, status, kind, type, hit, first_key, second_key, end_line,trace,ms);")?;
        let mut known = std::collections::BTreeSet::new();
        let pipeline_insert = pipeline.as_ref().map(|pipe| pipe.init(&db)).transpose()?;
        let total: u64 = sources.iter().map(|source| source.size()).sum();
        let mut read = 0;
        let mut count = 0u64;
        let mut hits = 0u64;

        let mut leaders = Vec::<(f64, u32, u64)>::new();
        let mut errors = vec![];
        let mut truncations = BTreeMap::new();
        if let Some(settings) = &query.cluster {
            crate::clusters::init(&db, settings)?
        }
        let mut insert = BatchInsert::new(&db)?;
        let included = query.include.remove("level");
        let excluded = query.exclude.remove("level");
        let mut levels = BTreeMap::<String, u64>::new();
        let mut level_total = 0u64;
        let (mut service, mut trace, mut duration) = (false, false, false);

        let mut drain = crate::clusters::Drain::default();
        let mut counts = crate::incident::Counts::default();
        let analysis = query
            .analysis
            .as_ref()
            .map(|settings| crate::analysis::Collector::new(&db, settings))
            .transpose()?;
        {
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
                present: Vec<bool>,
                rows: Vec<Row>,
                levels: Vec<String>,
                truncated: Vec<(Mark, u64, bool)>,
                error: Option<String>,
                bytes: usize,
                scanned: usize,
                offset: u64,
            }
            let literal = Literal::new(&query);
            let full_text = query.full_text
                && !query.regex
                && !query.find
                && query.field.is_empty()
                && !query.text.is_empty();

            let mut parsed = 0u64;
            let mut write_time = std::time::Duration::ZERO;
            let started = std::time::Instant::now();
            let secondary =
                if query.second.is_empty() && !query.sort.is_empty() && query.sort != "time" {
                    "time"
                } else {
                    &query.second
                };
            let collect = |batch: &mut Batch,
                           index: usize,
                           mark: Mark,
                           end: u64,
                           raw: &str,
                           bad: bool,
                           bytes: u64| {
                batch.scanned += 1;
                batch.offset = mark.offset;
                let truncated = bad && raw.ends_with(crate::TRUNCATED);
                if truncated {
                    batch.truncated.push((mark, bytes, false));
                }
                let plain;
                let raw = if raw.contains('\x1b') {
                    plain = crate::strip_ansi(raw);
                    plain.as_str()
                } else {
                    raw
                };
                if !(truncated && full_text)
                    && literal
                        .as_ref()
                        .is_some_and(|term| !term.possible(raw.as_bytes()))
                {
                    return;
                }
                let raw_hit = if truncated && full_text {
                    match long_text::contains(
                        &sources[index],
                        mark.offset,
                        bytes,
                        pattern.as_ref().unwrap(),
                        query.text.len(),
                        &self.cancelled,
                    ) {
                        Ok(hit) => hit,
                        Err(error) => {
                            batch.error = Some(error);
                            return;
                        }
                    }
                } else {
                    pattern
                        .as_ref()
                        .is_some_and(|regex| query.field.is_empty() && regex.is_match(raw))
                };
                if query.analysis.is_none()
                    && !query.find
                    && query.field.is_empty()
                    && pattern.is_some()
                    && !raw_hit
                {
                    return;
                }
                let event = sources[index].parse(mark, end, raw, bad);
                if !referenced.is_empty() {
                    batch.present.resize(referenced.len(), false);
                    for (seen, field) in batch.present.iter_mut().zip(&referenced) {
                        *seen = *seen || filter::any_value(&event, field, |_| true);
                    }
                }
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
                let selected =
                    |values: &Vec<String>| !event.level.is_empty() && values.contains(&event.level);
                let accepted = eligible
                    && included.as_ref().is_none_or(selected)
                    && !excluded.as_ref().is_some_and(selected)
                    && query.cluster.as_ref().is_none_or(|settings| {
                        settings.all()
                            || matches!(event.level.as_str(), "ERROR" | "FATAL")
                            || crate::analysis::STACK.is_match(&event.raw)
                    });
                if truncated && accepted {
                    batch.truncated.last_mut().unwrap().2 = true;
                }
                if !accepted && query.analysis.is_none() {
                    return;
                }
                batch.bytes += raw.len();
                let first = if arrival_order {
                    Key::Integer(
                        sources[index].snapshot.as_ref().unwrap()[mark.offset as usize].sequence
                            as i64,
                    )
                } else {
                    key(&event, &query.sort)
                };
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
            let mut last_report = None::<std::time::Instant>;
            let mut write = |(index, batch): (usize, Batch)| -> Fallible<()> {
                let writing = std::time::Instant::now();
                parsed += batch.rows.len() as u64;
                for (seen, found) in present.iter_mut().zip(batch.present) {
                    *seen |= found;
                }
                let source = &sources[index];
                if self.cancelled.load(Relaxed) {
                    return Err("已取消".into());
                }
                for (mark, bytes, selected) in batch.truncated {
                    let stats = truncations
                        .entry(source.id)
                        .or_insert_with(Truncations::default);
                    stats.record(source.id, mark, bytes, selected);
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
                    {
                        let event = &event;
                        if let Some(settings) = &query.cluster {
                            if accepted {
                                drain.record(&db, index, event, settings)?;
                                count += 1
                            }
                            continue;
                        }
                        if let Some(collector) = &analysis {
                            if accepted {
                                counts.add(event);
                            }
                            collector.record(&db, index, source, event, accepted)?;
                            count += u64::from(accepted);
                            continue;
                        }
                        metrics::record_facets(&db, &query.facet_fields, event)?;
                        if let (Some(pipe), Some(sql)) = (&pipeline, &pipeline_insert) {
                            pipe.record(&db, sql, event)?;
                        }
                    }
                    service |= !event.service.trim().is_empty();
                    trace |= !event.trace.trim().is_empty();
                    duration |= event.ms.is_some();
                    discover(&db, event.fields.keys(), &mut known)?;
                    if query.sort == "duration"
                        && query.desc
                        && let Some(ms) = event.ms
                    {
                        let rank = leaders.partition_point(|leader| leader.0 >= ms);
                        if rank < 3 {
                            leaders.insert(rank, (ms, source.id, event.line));
                            leaders.truncate(3);
                        }
                    }
                    let mark = Mark {
                        line: event.line,
                        offset: event.offset,
                    };
                    let end = event.end;
                    {
                        insert.push(params![
                            index,
                            mark.line,
                            mark.offset,
                            event.order,
                            event.level,
                            event.service,
                            filter::status(&event),
                            event.fields.get("kind"),
                            event.fields.get("type"),
                            hit,
                            first,
                            second,
                            end,
                            event.trace,
                            event.ms
                        ])?;
                        count += 1;
                        hits += u64::from(hit);
                    }
                }
                write_time += writing.elapsed();
                read += sources[previous..index]
                    .iter()
                    .map(|item| item.size())
                    .sum::<u64>();
                previous = index;
                if last_report.is_some_and(|last| last.elapsed().as_millis() < 50) {
                    return Ok(());
                }
                last_report = Some(std::time::Instant::now());
                let bytes = db
                    .query_row(
                        "SELECT page_size*page_count FROM pragma_page_size,pragma_page_count",
                        [],
                        |row| row.get::<_, u64>(0),
                    )
                    .unwrap_or_default();
                let consumed = read + batch.offset;
                let estimate = total / 4;
                *self.progress.lock().unwrap() = json!({"disk":bytes,"estimate":estimate,"quota":quota,"read":consumed,"total":total,"count":count,"hits":hits,"file":index+1,"leaders":leaders,"writeMs":write_time.as_millis(),"elapsedMs":started.elapsed().as_millis(),"parsedRows":parsed,"grouped":false});
                Ok(())
            };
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
                    let mut accept = |mark, end, raw: &str, bad, bytes| {
                        if self.cancelled.load(Relaxed) {
                            return false;
                        }
                        collect(&mut batch, index, mark, end, raw, bad, bytes);
                        if batch.error.is_some() {
                            return false;
                        }
                        if batch.scanned >= 2048 || batch.bytes >= 2_097_152 {
                            return send((index, std::mem::take(&mut batch)));
                        }
                        true
                    };
                    let source = &sources[index];
                    let result = if let Some(term) = &literal
                        && source.snapshot.is_none()
                        && source.encoding == crate::UTF_8
                        && source.parser.single_line()
                        && source.parser.header.is_empty()
                    {
                        term.scan(
                            source,
                            Block {
                                index,
                                start,
                                until,
                            },
                            &self.cancelled,
                            accept,
                        )
                    } else if source.snapshot.is_none() && !source.structured() {
                        source.check().and_then(|()| {
                            source.walk_text(start, false, until.min(source.size()), accept)
                        })
                    } else {
                        source.walk(start, false, |mark, end, raw, bad| {
                            accept(mark, end, raw, bad, 0)
                        })
                    };
                    batch.error = batch.error.or_else(|| result.err());
                    if batch.scanned > 0 || batch.error.is_some() {
                        send((index, batch));
                    }
                },
                &mut write,
            )?;
            if self.cancelled.load(Relaxed) {
                return Err("已取消".into());
            }
            read = total;
        }
        insert.finish()?;
        if let Some(settings) = &query.cluster {
            let groups = crate::clusters::finish(&db)?;
            let mut summary = json!({"count":count,"groups":groups,"linkedPairs":drain.linked,"errors":errors,"truncations":truncations});
            if matches!(
                settings,
                crate::clusters::Settings::Options { dedup: Some(_), .. }
            ) {
                let repeated: usize =
                    db.query_row("SELECT count(*) FROM groups WHERE total>1", [], |row| {
                        row.get(0)
                    })?;
                summary["repeated"] = json!(repeated);
            }
            return Ok(Output {
                columns: None,
                _scratch: Some(scratch),
                db,
                sources,
                summary,
                live: None,
                pattern: None,
                cache: None,
            });
        }
        if let Some(collector) = analysis {
            *self.progress.lock().unwrap() =
                json!({"read":read,"total":total,"count":count,"sorting":true});
            let mut summary = collector.finish(&db)?;
            summary["http"] = counts.http();
            summary["error_events"] = json!(counts.errors);
            summary["error_rate"] = json!((count > 0).then(|| counts.errors as f64 / count as f64));
            summary["events"] = json!(count);
            summary["errors"] = json!(errors);
            summary["truncations"] = json!(truncations);
            return Ok(Output {
                columns: None,
                _scratch: Some(scratch),
                db,
                sources,
                summary,
                live: None,
                pattern: None,
                cache: None,
            });
        }
        *self.progress.lock().unwrap() = json!({"read":read,"total":total,"count":count,"hits":hits,"sorting":true,"leaders":leaders});
        let direction = |desc| if desc { "DESC" } else { "ASC" };
        let order = if arrival_order {
            "ORDER BY first_key".to_string()
        } else if query.sort.is_empty() {
            String::new()
        } else {
            format!(
                "ORDER BY first_key {} NULLS LAST, second_key {} NULLS LAST, rowid ASC",
                direction(query.desc),
                direction(query.second_desc)
            )
        };
        {
            db.execute_batch(&format!(
                "CREATE TABLE ranked(source,line,offset,hit,stamp,fault,end_line);
                INSERT INTO ranked SELECT source,line,offset,hit,stamp,level IN ('ERROR','FATAL'),end_line FROM matches {order};
                CREATE INDEX faults ON ranked(fault) WHERE fault;"
            ))?;
        }
        if query.find {
            db.execute_batch("CREATE TABLE found(position);INSERT INTO found SELECT rowid FROM ranked WHERE hit=1 ORDER BY rowid;")?;
        }
        db.execute_batch("CREATE INDEX facet_index ON facet_items(field,val)")?;
        let mut summary = json!({"truncations":truncations,"reused":reuse,"count":count,"hits":hits,"errors":errors,"levels":levels,"levelTotal":level_total,"columns":{"service":service,"trace":trace,"duration":duration}});
        metrics::index_facets(&db)?;
        distributions(&db, &query.facet_fields, &mut summary)?;
        if count == 0 && query.text.is_empty() && !referenced.is_empty() {
            let missing = referenced
                .iter()
                .zip(present)
                .filter_map(|(field, seen)| (!seen && field != "_http_status").then_some(field))
                .collect::<Vec<_>>();
            if !missing.is_empty() {
                summary["missingFields"] = crate::privacy::public(json!(missing));
            }
        }
        if let Some(pipe) = pipeline.as_ref() {
            summary["statsTable"] = pipe.table(&db)?;
            db.execute_batch("DROP TABLE samples")?;
        }
        db.execute_batch("COMMIT;")?;
        let cache = self.cache.clone();
        let live = if query.sort.is_empty()
            && query.second.is_empty()
            && pipeline.is_none()
            && sources.iter().any(|source| source.snapshot.is_some())
        {
            db.pragma_update(None, "journal_mode", "DELETE")?;
            Some(LiveQuery {
                query,
                condition: Box::new(condition),
                included,
                excluded,
            })
        } else {
            None
        };
        Ok(Output {
            columns: None,
            _scratch: Some(scratch),
            live,
            db,
            sources,
            summary,
            pattern,
            cache,
        })
    }
}
fn discover<'a>(
    db: &Connection,
    names: impl Iterator<Item = &'a String>,
    known: &mut std::collections::BTreeSet<String>,
) -> Fallible<()> {
    for field in names {
        if known.len() == 64 {
            break;
        }
        if !known.contains(field) {
            known.insert(field.clone());
            db.prepare_cached("INSERT OR IGNORE INTO known VALUES(?)")?
                .execute([field])?;
        }
    }
    Ok(())
}
fn field_summary(db: &Connection, fields: &[String], summary: &mut Value) -> Fallible<()> {
    let names = db
        .prepare("SELECT name FROM known ORDER BY name LIMIT 64")?
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    summary["knownFields"] = crate::privacy::public(json!(names));
    summary["facets"] = metrics::facets(db, fields)?;
    Ok(())
}
fn axis(min: i64, max: i64) -> (i64, i64, usize) {
    let mut width = 1i64;
    while (i128::from(max) - i128::from(min)) / i128::from(width) >= 80 {
        width *= 10
    }
    let origin = min.div_euclid(width).saturating_mul(width);
    let count = ((i128::from(max) - i128::from(origin)) / i128::from(width) + 1) as usize;
    (origin, width, count)
}
fn append_bins(summary: &mut Value, timed: Vec<(i64, String)>) {
    let Some(&(stamp, _)) = timed.first() else {
        return;
    };
    let first = timed
        .iter()
        .map(|item| item.0)
        .fold(summary["firstStamp"].as_i64().unwrap_or(stamp), i64::min);
    let last = timed
        .iter()
        .map(|item| item.0)
        .fold(summary["lastStamp"].as_i64().unwrap_or(stamp), i64::max);
    let (origin, width, count) = axis(first, last);
    let mut bins = vec![json!({}); count];
    let slot = |stamp: i64| ((i128::from(stamp) - i128::from(origin)) / i128::from(width)) as usize;
    let previous = summary["origin"].as_i64().unwrap();
    let step = summary["width"].as_i64().unwrap();
    for (index, bin) in summary["bins"].as_array().unwrap().iter().enumerate() {
        let index = slot(previous.saturating_add(step.saturating_mul(index as i64)));
        for (level, total) in bin.as_object().unwrap() {
            let cell = &mut bins[index][level];
            *cell = json!(cell.as_u64().unwrap_or_default() + total.as_u64().unwrap());
        }
    }
    for (stamp, level) in timed {
        increment(&mut bins[slot(stamp)][level]);
    }
    summary["origin"] = json!(origin);
    summary["width"] = json!(width);
    summary["firstStamp"] = json!(first);
    summary["lastStamp"] = json!(last);
    summary["bins"] = json!(bins);
}
fn distributions(db: &Connection, fields: &[String], summary: &mut Value) -> Fallible<()> {
    field_summary(db, fields, summary)?;
    let (first, last, missing): (Option<i64>, Option<i64>, u64) = db.query_row(
        "SELECT min(stamp),max(stamp),count(*)-count(stamp) FROM matches",
        [],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )?;
    let mut bins = vec![];
    let mut origin = 0;
    let mut width = 1;
    if let (Some(min), Some(max)) = (first, last) {
        let count;
        (origin, width, count) = axis(min, max);
        bins.resize_with(count, BTreeMap::new);
        let mut stmt=db.prepare("SELECT CAST((stamp-?1)/?2 AS INTEGER),level,count(*) FROM matches WHERE stamp IS NOT NULL GROUP BY 1,2")?;
        let mut rows = stmt.query(params![origin, width])?;
        while let Some(row) = rows.next()? {
            bins[row.get::<_, usize>(0)?].insert(row.get::<_, String>(1)?, row.get::<_, u64>(2)?);
        }
    }

    summary["origin"] = json!(origin);
    summary["width"] = json!(width);
    summary["missing"] = json!(missing);
    summary["firstStamp"] = json!(first);
    summary["lastStamp"] = json!(last);
    summary["bins"] = json!(bins);
    Ok(())
}
impl Output {
    pub(crate) fn visit(&self, mut visit: impl FnMut(Event) -> Fallible<()>) -> Fallible<()> {
        if let Some(columns) = &self.columns {
            let mut positions = columns.positions(0, usize::MAX);
            return Self::visit_positions(&self.sources, || Ok(positions.next()), visit);
        }
        let mut statement = self
            .db
            .prepare("SELECT source,line,offset FROM ranked ORDER BY rowid")?;
        let mut rows = statement.query([])?;
        let mut position = || -> Fallible<_> {
            Ok(if let Some(row) = rows.next()? {
                Some((
                    row.get::<_, usize>(0)?,
                    Mark {
                        line: row.get(1)?,
                        offset: row.get(2)?,
                    },
                ))
            } else {
                None
            })
        };
        Self::visit_positions(&self.sources, &mut position, &mut visit)
    }
    pub(crate) fn visit_positions(
        sources: &[Arc<Source>],
        mut position: impl FnMut() -> Fallible<Option<(usize, Mark)>>,
        mut visit: impl FnMut(Event) -> Fallible<()>,
    ) -> Fallible<()> {
        let mut next = position()?;
        while let Some((index, start)) = next {
            let source = &sources[index];
            let mut result = Ok(());
            let mut advanced = false;
            source.walk(start, false, |mark, end, raw, bad| {
                if next.is_none_or(|(other, pos)| {
                    index != other || pos.line != mark.line || pos.offset != mark.offset
                }) {
                    return false;
                }
                advanced = true;
                result =
                    visit(source.parse(mark, end, &crate::strip_ansi(raw), bad)).and_then(|()| {
                        next = position()?;
                        Ok(())
                    });
                result.is_ok()
                    && next.is_some_and(|(other, pos)| index == other && pos.line == end + 1)
            })?;
            result?;
            if !advanced {
                return Err("记录位置失效".into());
            }
        }
        Ok(())
    }
    fn trace_profile(
        &mut self,
        job: &Job,
        selection: Option<crate::incident::Instance>,
    ) -> Fallible<()> {
        let count = self.summary["count"].as_u64().unwrap_or_default() as usize;
        let mut nodes = Vec::with_capacity(count);
        let mut records = Vec::with_capacity(count);
        let instance = selection.unwrap_or(crate::incident::Instance {
            all: true,
            ..Default::default()
        });
        for start in (0..count).step_by(PAGE) {
            if job.cancelled.load(Relaxed) {
                return Err("已取消".into());
            }
            let page = self.page(start, None)?;
            for row in page["rows"].as_array().ok_or("关联结果无效")? {
                let index = self
                    .sources
                    .iter()
                    .position(|source| row["id"] == source.id)
                    .ok_or("来源已失效")?;
                let sql = ["sql", "statement", "db.statement"]
                    .iter()
                    .find_map(|name| row["fields"][*name].as_str())
                    .map(str::to_owned);
                records.push((index, row["line"].as_u64(), row["offset"].as_u64(), sql));
                nodes.push(crate::incident::node(row, &self.sources[index], &instance));
            }
        }
        let (selected, info) = crate::incident::select(&nodes, &instance)?;
        self.summary["instances"] = crate::privacy::public(info["instances"].clone());
        self.summary["active_instance"] = info["active_instance"].clone();
        self.summary["count"] = json!(selected.len());
        let mut ids = std::collections::BTreeSet::new();
        let filtered = selected.len() != count;
        if filtered {
            self.columns = None;
            self.cache = None;
            self.db = Connection::open_in_memory()?;
            self.db
                .execute_batch("CREATE TABLE ranked(source,line,offset,hit);")?;
        }
        self.db.execute_batch("BEGIN;CREATE TABLE spans(span TEXT,ms REAL,start INTEGER,finish INTEGER,statement TEXT);")?;
        let mut insert = self.db.prepare("INSERT INTO spans VALUES(?,?,?,?,?)")?;
        let mut chosen = Vec::with_capacity(selected.len());
        for index in selected {
            let node = nodes[index].take();
            let (source, line, offset, sql) = &records[index];
            ids.insert(self.sources[*source].id);
            if filtered {
                self.db
                    .prepare_cached("INSERT INTO ranked VALUES(?,?,?,0)")?
                    .execute(params![source, line, offset])?;
            }
            insert.execute(params![
                node["span"].as_str(),
                node["ms"].as_f64(),
                node["start"].as_i64(),
                node["finish"].as_i64(),
                sql
            ])?;
            chosen.push(node)
        }
        self.summary["source_ids"] = json!(ids);
        let nodes = chosen;
        drop(insert);
        self.db
            .execute_batch("CREATE INDEX span_id ON spans(span);COMMIT")?;
        let analysis = crate::waterfall::profile(nodes);
        self.summary["tree_truncated"] = analysis["tree_truncated"].clone();
        self.summary["tree"] = analysis["tree"].clone();
        self.summary["from"] = analysis["from"].clone();
        self.summary["until"] = analysis["until"].clone();
        self.summary["trace_analysis"] = json!({
            "elapsed_ms": analysis["trace_elapsed_ms"],
            "request_ms":analysis["request_ms"],
            "coverage": analysis["coverage"],
            "quality": analysis["quality"]
        });
        self.summary["profile"] = json!(true);
        let mut sql=self.db.prepare("SELECT statement,count(*),sum(ms) FROM spans WHERE statement IS NOT NULL GROUP BY statement HAVING count(*)>1 ORDER BY sum(ms) DESC LIMIT 20")?;
        let repeated=sql.query_map([],|row|Ok(json!({"sql":row.get::<_,String>(0)?,"count":row.get::<_,usize>(1)?,"ms":row.get::<_,Option<f64>>(2)?})))?.collect::<rusqlite::Result<Vec<_>>>()?;
        self.summary["repeated"] = crate::privacy::public(json!(repeated));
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
            columns: None,
            _scratch: None,
            db,
            sources: self.sources.clone(),
            summary: json!({"count":count,"errors":[],"indexed":true}),
            live: None,
            pattern: None,
            cache: None,
        }))
    }
    pub(crate) fn page(&self, start: usize, hit: Option<usize>) -> Fallible<Value> {
        self.page_limit(start, hit, PAGE, false)
    }
    fn positions(
        &self,
        mut start: usize,
        hit: Option<usize>,
        limit: usize,
    ) -> Fallible<PagePositions> {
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
        let position = |row: &rusqlite::Row<'_>| {
            Ok((
                row.get::<_, usize>(0)?,
                Mark {
                    line: row.get(1)?,
                    offset: row.get(2)?,
                },
                row.get::<_, bool>(3)?,
            ))
        };
        let positions = if let Some(columns) = &self.columns {
            columns
                .positions(start, limit)
                .map(|(index, mark)| (index, mark, false))
                .collect()
        } else {
            self.db.prepare_cached(
                "SELECT source,line,offset,hit FROM ranked WHERE rowid>? ORDER BY rowid LIMIT ?")?
                .query_map(params![start.min(i64::MAX as usize), limit],position)?
                .collect::<rusqlite::Result<Vec<_>>>()?
        };
        Ok((start, focus, positions))
    }
    pub(crate) fn page_limit(
        &self,
        start: usize,
        hit: Option<usize>,
        limit: usize,
        masked: bool,
    ) -> Fallible<Value> {
        let (start, focus, positions) = self.positions(start, hit, limit)?;
        if masked
            && self.live.is_none()
            && self.summary["profile"] != true
            && self.summary.get("stats").is_none()
            && let Some(cache) = &self.cache
        {
            let rows = cache.pages.read(&self.sources, positions, start)?;
            return Ok(page::response(rows, start, focus));
        }
        let mut rows = page::read(&self.sources, positions)?;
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
        if self.summary["linkedPairs"].as_u64().unwrap_or_default() > 0 {
            let mut links=self.db.prepare("SELECT ranked.rowid, links.other FROM ranked JOIN links USING(source,line) WHERE ranked.rowid BETWEEN ? AND ?")?;
            let mut matches = links.query(params![start + 1, start + rows.len()])?;
            while let Some(item) = matches.next()? {
                rows[item.get::<_, usize>(0)? - start - 1]["linkedLine"] =
                    json!(item.get::<_, u64>(1)?);
            }
        }
        let page = page::response(rows, start, focus);
        Ok(if masked { crate::masked(page) } else { page })
    }
}
