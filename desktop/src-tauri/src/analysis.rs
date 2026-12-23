use crate::{Event, Mark, Source, filter, query::Fallible};
use regex::Regex;
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::sync::{Arc, LazyLock};

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Settings {
    kind: String,
    threshold: Option<f64>,
    normalize_route: Option<bool>,
    slow: bool,
    group: String,
    selected: Option<String>,
    begin: String,
    end: String,
    keys: String,
    authority: String,
}
pub struct Collector<'settings> {
    settings: &'settings Settings,
    begin: Regex,
    end: Regex,
    keys: Vec<String>,
    custom: bool,
}
#[derive(Default, Serialize, Deserialize)]
struct Call {
    source: usize,
    line: u64,
    offset: u64,
    stamp: Option<i64>,
    accepted: bool,
    label: String,
    service: String,
    database: String,
    method: String,
    direction: String,
    identified: bool,
    status: Option<u16>,
    timeout: bool,
    failed: bool,
    known: bool,
    explicit: Option<f64>,
    measured: Option<f64>,
    reason: String,
    start: Option<(usize, u64, u64, bool)>,
}

fn normalize_route(path: &str) -> String {
    static UUID: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$").unwrap());
    let (origin, route) = path
        .split_once("://")
        .and_then(|(_, rest)| {
            rest.find('/')
                .map(|index| path.split_at(path.len() - rest.len() + index))
        })
        .unwrap_or(("", path));
    let segments = route
        .split('/')
        .map(|segment| {
            if !segment.is_empty() && segment.bytes().all(|byte| byte.is_ascii_digit()) {
                "{id}"
            } else if UUID.is_match(segment) {
                "{uuid}"
            } else if segment.len() >= 16 && segment.bytes().all(|byte| byte.is_ascii_hexdigit()) {
                "{hash}"
            } else {
                segment
            }
        })
        .collect::<Vec<_>>();
    format!("{origin}{}", segments.join("/"))
}

fn field<'event>(event: &'event Event, keys: &[&str]) -> &'event str {
    keys.iter()
        .find_map(|key| event.fields.get(*key).map(String::as_str))
        .unwrap_or("")
}
fn interval(source: &Source, event: &Event) -> Option<f64> {
    let start = field(event, &["start", "start_time", "started_at"]);
    if start.is_empty() {
        return None;
    }
    let end = field(event, &["end", "end_time", "ended_at"]);
    let anchor = source
        .parser
        .timestamp(if end.is_empty() { &event.time } else { end })?;
    let begin = if let Ok(time) = chrono::NaiveTime::parse_from_str(start, "%H:%M:%S%.f") {
        anchor.with_time(time).single()?
    } else {
        source.parser.timestamp(start)?
    };
    Some((anchor - begin).num_microseconds()? as f64 / 1000.)
}
pub(crate) fn request_method(event: &Event) -> &str {
    field(
        event,
        &[
            "method",
            "http.method",
            "http.request.method",
            "request.method",
            "request_method",
            "requestMethod",
            "Properties.Method",
        ],
    )
}
pub(crate) static ACCESS: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#""([A-Z]+) (\S+) HTTP/\S+" (\d{3})"#).unwrap());
pub(crate) static STACK: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?m)^(?:[\w.$]+(?:Exception|Error):|\s+at \S+\()").unwrap());
static LITERAL: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"'(?:''|[^'])*'|\b\d+(?:\.\d+)?\b").unwrap());

impl<'settings> Collector<'settings> {
    pub fn new(db: &Connection, settings: &'settings Settings) -> Fallible<Self> {
        let custom =
            !settings.begin.is_empty() || !settings.end.is_empty() || !settings.keys.is_empty();
        let (begin, end, keys) = if custom {
            if settings.begin.is_empty()
                || settings.end.is_empty()
                || settings.keys.trim().is_empty()
            {
                return Err("请同时填写开始、结束正则和组合标识".into());
            }
            (
                settings.begin.as_str(),
                settings.end.as_str(),
                settings.keys.as_str(),
            )
        } else {
            (
                r"(?i)(?:^|\s)(?:phase=)?(?:begin|start)(?:\s|$)",
                r"(?i)(?:^|\s)(?:phase=)?(?:end|finish)(?:\s|$)",
                "trace,span",
            )
        };
        let keys: Vec<_> = keys.split(',').map(|key| key.trim().to_owned()).collect();
        if keys.iter().any(String::is_empty)
            || keys.iter().all(|key| {
                matches!(
                    key.as_str(),
                    "trace" | "trace_id" | "traceId" | "requestId" | "service" | "source"
                )
            })
        {
            return Err("需要调用级标识，例如 span，不能只用请求标识".into());
        }
        if settings.threshold.is_some_and(|value| value < 0.0) {
            return Err("阈值不能为负数".into());
        }
        db.execute_batch("CREATE TABLE links(trace,stamp,source,line,offset);
            CREATE TABLE edges(identity TEXT, opening INTEGER, data TEXT);
            CREATE TABLE calls(source,line,offset,stamp,ms,reason,category,status,timeout,failed,known,detail);")?;
        Ok(Self {
            settings,
            begin: Regex::new(begin)?,
            end: Regex::new(end)?,
            keys,
            custom,
        })
    }
    pub fn record(
        &self,
        db: &Connection,
        index: usize,
        source: &Source,
        event: &Event,
        accepted: bool,
    ) -> rusqlite::Result<()> {
        let kind = &self.settings.kind;
        if !event.trace.is_empty() {
            db.prepare_cached("INSERT INTO links VALUES(?,?,?,?,?)")?
                .execute(params![
                    event.trace,
                    event.order,
                    index,
                    event.line,
                    event.offset
                ])?;
        }
        if kind == "errors" {
            if accepted
                && (matches!(event.level.as_str(), "ERROR" | "FATAL") || STACK.is_match(&event.raw))
            {
                self.save(
                    db,
                    Call {
                        source: index,
                        line: event.line,
                        offset: event.offset,
                        stamp: event.order,
                        service: event.service.clone(),
                        label: event.message.chars().take(160).collect(),
                        ..Call::default()
                    },
                )?
            }
            return Ok(());
        }
        let sql = field(event, &["sql", "statement", "db.statement"]);
        let method = request_method(event);
        let route = field(event, &["route", "Properties.Route", "http.route"]);
        let path = field(event, &["path", "url", "http.target"]);
        let access = if kind == "http" && method.is_empty() {
            ACCESS.captures(&event.raw)
        } else {
            None
        };
        let http = !method.is_empty()
            || !path.is_empty()
            || !route.is_empty()
            || access.is_some()
            || field(event, &["kind"]) == "http";
        let declared = field(event, &["kind"]);
        let phase = field(event, &["phase"]);
        let prefix = event
            .raw
            .split_once("sql=")
            .map_or(event.raw.as_str(), |(text, _)| text);
        let markers = if self.custom { &event.raw } else { prefix };
        let opening =
            self.begin.is_match(markers) || (!self.custom && matches!(phase, "begin" | "start"));
        let closing =
            self.end.is_match(markers) || (!self.custom && matches!(phase, "end" | "finish"));
        let endpoint = opening || closing;
        let relevant = if kind == "sql" {
            !sql.is_empty() || declared == "sql"
        } else {
            http
        };
        if !relevant
            && (!endpoint || (!self.custom && (!declared.is_empty() || !sql.is_empty() || http)))
        {
            return Ok(());
        }
        if !accepted && !endpoint {
            return Ok(());
        }
        let method = access
            .as_ref()
            .map_or(method, |capture| capture.get(1).unwrap().as_str());
        let path = access
            .as_ref()
            .map_or(path, |capture| capture.get(2).unwrap().as_str());
        let status = field(event, &["status", "status_code", "http.status_code"])
            .parse::<u16>()
            .ok()
            .or_else(|| access.as_ref().and_then(|capture| capture[3].parse().ok()))
            .filter(|code| (100..600).contains(code));
        let outcome = field(event, &["result", "outcome"]).to_ascii_lowercase();
        let timeout = matches!(status, Some(408 | 504))
            || outcome == "timeout"
            || field(event, &["timeout"]) == "true";
        let failed = timeout
            || status.is_some_and(|code| code >= 500)
            || matches!(outcome.as_str(), "failure" | "failed" | "error")
            || field(event, &["success"]) == "false";
        let label = if kind == "sql" {
            sql
        } else if !route.is_empty() {
            route
        } else {
            path.split('?').next().unwrap_or("")
        };
        let dual = http && !sql.is_empty();
        let explicit = if dual && kind == "sql" {
            field(event, &["sql_duration_ms"])
                .parse::<f64>()
                .ok()
                .filter(|value| value.is_finite() && *value >= 0.)
        } else {
            event.ms
        };
        let mut call = Call {
            source: index,
            line: event.line,
            offset: event.offset,
            stamp: event.order,
            accepted,
            label: if kind == "http"
                && route.is_empty()
                && self.settings.normalize_route.unwrap_or(true)
            {
                normalize_route(label)
            } else {
                label.into()
            },
            service: event.service.clone(),
            database: field(event, &["database", "db", "db.name"]).into(),
            method: method.to_ascii_uppercase(),
            direction: field(event, &["direction"]).into(),
            identified: relevant || self.custom,
            status,
            timeout,
            failed,
            known: failed
                || status.is_some()
                || outcome == "success"
                || field(event, &["success"]) == "true",
            explicit,
            measured: if dual && kind == "sql" {
                None
            } else {
                interval(source, event)
            },
            ..Call::default()
        };
        if endpoint {
            if opening && closing {
                call.reason = "起止标记冲突".into()
            }
            let mut parts = vec![];
            for key in &self.keys {
                let value = match key.as_str() {
                    "source" => source.id.to_string(),
                    "span" => field(event, &["span", "spanId", "span_id"]).to_owned(),
                    _ => {
                        let mut part = String::new();
                        filter::any_value(event, key, |value| {
                            part = value.into();
                            true
                        });
                        part
                    }
                };
                if value.is_empty() || value == "null" {
                    call.reason = format!("缺少标识 {key}");
                    break;
                }
                parts.push(value);
            }
            if call.reason.is_empty() {
                db.prepare_cached("INSERT INTO edges VALUES(?,?,?)")?
                    .execute(params![
                        json!(parts).to_string(),
                        opening,
                        json!(call).to_string()
                    ])?;
                return Ok(());
            }
        } else if kind == "sql"
            && explicit.is_none()
            && call.measured.is_none()
            && field(
                event,
                &[
                    "duration",
                    "took",
                    "elapsed",
                    "cost",
                    "duration_ms",
                    "result",
                    "success",
                    "sql_duration_ms",
                ],
            )
            .is_empty()
        {
            call.reason = "仅识别到语句".into()
        }
        if accepted {
            self.save(db, call)?
        }
        Ok(())
    }
    fn save(&self, db: &Connection, mut call: Call) -> rusqlite::Result<()> {
        let config = self.settings;
        let mut ms = call.explicit.or(call.measured);
        if call.measured.is_some_and(|value| value < 0.) {
            call.reason = "结束早于开始".into()
        } else if let (Some(explicit), Some(measured)) = (call.explicit, call.measured)
            && (explicit - measured).abs() > 1e-6
        {
            match config.authority.as_str() {
                "explicit" => ms = Some(explicit),
                "interval" => ms = Some(measured),
                _ => call.reason = "显式耗时与起止冲突".into(),
            }
        }
        if !call.reason.is_empty() {
            ms = None
        }
        let group = match config.group.as_str() {
            "service" => call.service.clone(),
            "database" => call.database.clone(),
            "template" => LITERAL.replace_all(&call.label, "?").into_owned(),
            _ if config.kind == "http" => format!(
                "{} · {} {} {}",
                call.service, call.direction, call.method, call.label
            ),
            _ if config.kind == "errors" => call.service.clone(),
            _ => call.label.clone(),
        };
        let group = if group.is_empty() {
            "未指定".to_owned()
        } else {
            group
        };
        if config
            .selected
            .as_ref()
            .is_some_and(|selected| selected != &group)
        {
            return Ok(());
        }
        db.prepare_cached("INSERT INTO calls VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")?.execute(params![
            call.source,call.line,call.offset,call.stamp,ms,call.reason,group,call.status,call.timeout,call.failed,call.known,
            json!({"start":call.start,"explicit":call.explicit,"measured":call.measured,"label":call.label,"method":call.method,"database":call.database}).to_string()
        ])?;
        Ok(())
    }
    pub fn finish(self, db: &Connection) -> Fallible<Value> {
        let mut pairs = db.prepare(
            "SELECT identity,sum(opening),sum(1-opening),max(CASE WHEN opening THEN data END),
            coalesce(max(CASE WHEN NOT opening AND json_extract(data,'$.accepted') THEN data END),
            max(CASE WHEN NOT opening THEN data END)) FROM edges GROUP BY identity",
        )?;
        let mut rows = pairs.query([])?;
        while let Some(row) = rows.next()? {
            let starts = row.get::<_, usize>(1)?;
            let ends = row.get::<_, usize>(2)?;
            let begin = row
                .get::<_, Option<String>>(3)?
                .map(|text| serde_json::from_str::<Call>(&text))
                .transpose()?;
            let finish = row
                .get::<_, Option<String>>(4)?
                .map(|text| serde_json::from_str::<Call>(&text))
                .transpose()?;
            let mut call = if let Some(end) = finish {
                end
            } else {
                begin
                    .as_ref()
                    .map(|start| Call {
                        source: start.source,
                        line: start.line,
                        offset: start.offset,
                        stamp: start.stamp,
                        label: start.label.clone(),
                        accepted: start.accepted,
                        ..Call::default()
                    })
                    .unwrap()
            };
            if !call.accepted {
                continue;
            }
            if self.settings.kind == "http"
                && !call.identified
                && !begin.as_ref().is_some_and(|start| start.identified)
            {
                continue;
            }
            if starts > 1 || ends > 1 {
                call.reason = format!("多候选 · {starts} 起 {ends} 止")
            } else if ends == 0 {
                call.reason = "缺少结束".into()
            } else if let Some(start) = begin {
                call.start = Some((start.source, start.line, start.offset, start.accepted));
                if call.label.is_empty() {
                    call.label = start.label
                }
                if call.service.is_empty() {
                    call.service = start.service
                }
                if call.method.is_empty() {
                    call.method = start.method
                }
                if call.database.is_empty() {
                    call.database = start.database
                }
                if call.direction.is_empty() {
                    call.direction = start.direction
                }
                if let (Some(from), Some(to)) = (start.stamp, call.stamp) {
                    call.measured = Some((to - from) as f64 / 1000.)
                } else {
                    call.reason = "缺少起止时间".into()
                }
            } else {
                call.reason = "缺少开始".into()
            }
            self.save(db, call)?;
        }
        drop(rows);
        drop(pairs);
        let threshold = self
            .settings
            .threshold
            .unwrap_or(if self.settings.kind == "http" {
                1000.
            } else {
                500.
            });
        let mut stats=db.query_row("SELECT count(*),count(ms),sum(ms),avg(ms),max(ms),count(*) FILTER(WHERE ms>=?),
            count(*) FILTER(WHERE status BETWEEN 400 AND 499),count(*) FILTER(WHERE status>=500),
            total(timeout),total(failed),total(known),count(*) FILTER(WHERE reason<>'' AND reason NOT IN ('结束早于开始','显式耗时与起止冲突')),
            count(*) FILTER(WHERE start IS NOT NULL) FROM (SELECT *,json_extract(detail,'$.start') AS start FROM calls)",[threshold],|row|{
            Ok(json!({"total":row.get::<_,u64>(0)?,"valid":row.get::<_,u64>(1)?,"sum":row.get::<_,Option<f64>>(2)?,"average":row.get::<_,Option<f64>>(3)?,"max":row.get::<_,Option<f64>>(4)?,
                "slow":row.get::<_,u64>(5)?,"client":row.get::<_,u64>(6)?,"server":row.get::<_,u64>(7)?,"timeouts":row.get::<_,f64>(8)?,
                "failed":row.get::<_,f64>(9)?,"known":row.get::<_,f64>(10)?,"pending":row.get::<_,u64>(11)?,"paired":row.get::<_,u64>(12)?}))
        })?;
        db.execute_batch(
            "CREATE INDEX by_duration ON calls(ms);
            CREATE INDEX by_trace ON links(trace,stamp,source,line);",
        )?;
        let valid = stats["valid"].as_u64().unwrap();
        if valid > 0 {
            for percent in [50, 95, 99] {
                let value: f64 = db.query_row(
                    "SELECT ms FROM calls WHERE ms IS NOT NULL ORDER BY ms LIMIT 1 OFFSET ?",
                    [(valid * percent).div_ceil(100) - 1],
                    |row| row.get(0),
                )?;
                stats[format!("p{percent}")] = json!(value)
            }
        }
        let mut groups=db.prepare("SELECT category,count(*),count(ms),sum(ms),max(ms),avg(ms),count(*) FILTER(WHERE ms>=?) FROM calls GROUP BY category ORDER BY sum(ms) DESC,category LIMIT 100")?;
        let groups=groups.query_map([threshold],|row|Ok(json!({"label":row.get::<_,String>(0)?,"count":row.get::<_,u64>(1)?,
            "valid":row.get::<_,u64>(2)?,"sum":row.get::<_,Option<f64>>(3)?,"max":row.get::<_,Option<f64>>(4)?,"average":row.get::<_,Option<f64>>(5)?,"slow":row.get::<_,u64>(6)?})))?.collect::<rusqlite::Result<Vec<_>>>()?;
        db.execute_batch(
            "CREATE TABLE ranked(source,line,offset,hit,ms,reason,status,detail,failed);",
        )?;
        let count=db.execute("INSERT INTO ranked SELECT source,line,offset,0,ms,reason,status,detail,failed FROM calls
            WHERE ?=0 OR ms>=? ORDER BY ms DESC NULLS LAST,stamp ASC NULLS LAST,source,offset",params![self.settings.slow,threshold])?;
        db.execute_batch("DROP TABLE edges; DROP TABLE calls; COMMIT;")?;
        Ok(
            json!({"analysisKind":self.settings.kind,"count":count,"threshold":threshold,"stats":stats,"groups":groups}),
        )
    }
}

pub fn decorate(
    db: &Connection,
    sources: &[Arc<Source>],
    start: usize,
    rows: &mut [Value],
) -> Fallible<()> {
    for (position, event) in rows.iter_mut().enumerate() {
        let (detail, ms, reason, status, failed) = db.query_row(
            "SELECT detail,ms,reason,status,failed FROM ranked WHERE rowid=?",
            [start + position + 1],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<f64>>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, Option<u16>>(3)?,
                    row.get::<_, bool>(4)?,
                ))
            },
        )?;
        let mut call: Value = serde_json::from_str(&detail)?;
        if let Some(mark) = call["start"].as_array() {
            let source = &sources[mark[0].as_u64().unwrap() as usize];
            let location = Mark {
                line: mark[1].as_u64().unwrap(),
                offset: mark[2].as_u64().unwrap(),
            };
            let mut evidence = Value::Null;
            source.walk(location, false, |_, _, raw, _| {
                evidence = json!({"id":source.id,"line":location.line,"raw":raw,"inScope":mark[3]});
                false
            })?;
            call["start"] = evidence
        }
        call["reason"] = json!(reason);
        call["status"] = json!(status);
        call["failed"] = json!(failed);
        event["call"] = call;
        event["ms"] = json!(ms);
    }
    Ok(())
}
