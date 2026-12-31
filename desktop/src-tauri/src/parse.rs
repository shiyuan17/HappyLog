use chrono::{DateTime, Datelike, FixedOffset, NaiveDate, NaiveDateTime, NaiveTime, TimeZone};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::BTreeMap, sync::LazyLock, time::SystemTime};

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default)]
pub struct Rule {
    pub encoding: String,
    pub format: String,
    pub start: String,
    pub pattern: String,
    pub fields: BTreeMap<String, String>,
    pub time_format: String,
    pub zone: String,
    pub unit: String,
    pub time_shift_ms: i64,
}
#[derive(Clone)]
pub struct Parser {
    pub rule: Rule,
    pub header: Vec<String>,
    pub start: Option<Regex>,
    pattern: Option<Regex>,
    zone: FixedOffset,
    reference_time: Option<DateTime<FixedOffset>>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Event {
    pub id: u32,
    pub line: u64,
    pub end: u64,
    pub offset: u64,
    pub raw: String,
    pub fields: BTreeMap<String, String>,
    pub time: String,
    pub level: String,
    pub service: String,
    pub trace: String,
    pub message: String,
    pub ms: Option<f64>,
    pub issue: String,
    #[serde(rename = "stamp")]
    pub order: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shift_ms: Option<i64>,
}

fn compile(s: &str) -> Result<Option<Regex>, String> {
    if s.is_empty() {
        return Ok(None);
    }
    Regex::new(s).map(Some).map_err(|e| e.to_string())
}

pub(crate) static TS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"^\[?((?:\d{4}[-/]\d\d[-/]\d\d[T ])?\d\d:\d\d:\d\d(?:[.,]\d+)?(?:Z|[+-]\d\d:?\d\d| UTC)?|\d{10}(?:\d{6}|\d{3}|\.\d+)?\b|\d{1,2}/[A-Za-z]{3}/\d{4}:\d\d:\d\d:\d\d [+-]\d{4}|[A-Za-z]{3}\s+\d{1,2} \d\d:\d\d:\d\d)",
    )
    .unwrap()
});
pub(crate) static LEVEL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(TRACE|DEBUG|INFO|INFORMATION|WARN|WARNING|ERROR|FATAL|CRITICAL)\b").unwrap()
});
pub(crate) static PAIR: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"([\w.]+)=(?:"([^"]*)"|([^\s]+))"#).unwrap());
static COLON_NUMBER: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?:^|\s)([A-Za-z_][\w.]*):[ \t]*(-?\d+(?:\.\d+)?)(?:\s|$)").unwrap()
});
static PAYLOAD: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"(?:[:=]|\s)\s*(\{\s*["}]|\[\s*[\[{"\d\]tfn-])"#).unwrap());

pub(crate) fn mixed_candidate(raw: &str) -> bool {
    if crate::api_log::candidate(raw) {
        return true;
    }
    raw.trim_end().ends_with(['}', ']']) || (raw.contains(':') && COLON_NUMBER.is_match(raw))
}

pub(crate) fn payload(raw: &str) -> Option<(&str, Value)> {
    if !raw.trim_end().ends_with(['}', ']']) {
        return None;
    }
    let start = PAYLOAD.captures(raw)?.get(1)?.start();
    Some((&raw[..start], serde_json::from_str(&raw[start..]).ok()?))
}

fn mixed_fields<'a>(raw: &'a str, fields: &mut BTreeMap<String, String>) -> &'a str {
    let mut header = raw;
    if let Some((prefix, body)) = payload(raw) {
        header = prefix;
        let mut payload = BTreeMap::new();
        flatten_bounded(&body, "", &mut payload, 512);
        for (key, value) in payload {
            fields.entry(key).or_insert(value);
        }
    }
    let mut offset = 0;
    while let Some(found) = COLON_NUMBER.captures_at(header, offset) {
        fields.insert(found[1].into(), found[2].into());
        offset = found.get(2).unwrap().end();
    }
    header
}
static STACK: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(?:Caused by:|Suppressed:|[\w.$]+(?:Exception|Error)(?::|$)|(?i:FROM|WHERE|JOIN|GROUP BY|ORDER BY)\s)").unwrap()
});
pub(crate) const DURATIONS: &[&str] = &[
    "duration_ms",
    "durationMs",
    "http.duration_ms",
    "took",
    "cost",
    "duration",
    "elapsed",
    "properties.elapsedmilliseconds",
    "properties.elapsed",
    "request_time",
    "Query_time",
];
pub(crate) static SQL_TIME: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"duration:\s*([\d.]+\s*(?:ms|s|us))\b").unwrap());

fn flatten(value: &Value, key: &str, fields: &mut BTreeMap<String, String>) {
    flatten_bounded(value, key, fields, usize::MAX);
}

fn flatten_bounded(value: &Value, key: &str, fields: &mut BTreeMap<String, String>, limit: usize) {
    if limit != usize::MAX && key.len() > 1024 {
        return;
    }
    match value {
        Value::Object(obj) if !obj.is_empty() => {
            for (k, v) in obj
                .iter()
                .filter(|(_, item)| limit == usize::MAX || (!item.is_object() && !item.is_array()))
                .chain(obj.iter().filter(|(_, item)| {
                    limit != usize::MAX && (item.is_object() || item.is_array())
                }))
            {
                if fields.len() >= limit {
                    break;
                }
                let path = if key.is_empty() {
                    k.clone()
                } else {
                    format!("{key}.{k}")
                };
                flatten_bounded(v, &path, fields, limit);
            }
        }
        Value::Array(items) if !items.is_empty() => {
            for (i, v) in items.iter().take(limit).enumerate() {
                if fields.len() >= limit {
                    break;
                }
                flatten_bounded(v, &format!("{key}[{i}]"), fields, limit);
            }
        }
        _ => {
            fields.insert(
                key.to_string(),
                value
                    .as_str()
                    .map(str::to_owned)
                    .unwrap_or_else(|| value.to_string()),
            );
        }
    }
}

pub(crate) const HTTP_ALIASES: &[(&str, &[&str])] = &[
    (
        "method",
        &[
            "http.method",
            "http.request.method",
            "request.method",
            "request_method",
            "requestMethod",
            "Properties.Method",
        ],
    ),
    (
        "path",
        &[
            "url",
            "http.target",
            "request_uri",
            "uri",
            "url.path",
            "http.url",
            "request.path",
        ],
    ),
    (
        "status",
        &[
            "status_code",
            "statusCode",
            "http.status_code",
            "http.response.status_code",
        ],
    ),
    ("ip", &["client_ip", "remote_addr", "client.address"]),
    (
        "bytes",
        &[
            "body_bytes_sent",
            "bytes_sent",
            "response_size",
            "http.response.body.size",
            "response_bytes",
        ],
    ),
];
fn normalize_http(fields: &mut BTreeMap<String, String>, rule: &Rule) {
    for &(key, names) in HTTP_ALIASES {
        let mapped = rule
            .fields
            .get(key)
            .and_then(|name| fields.get(name))
            .filter(|value| !value.is_empty());
        if mapped.is_none() && fields.get(key).is_some_and(|value| !value.is_empty()) {
            continue;
        }
        if let Some(value) = mapped
            .or_else(|| {
                names
                    .iter()
                    .find_map(|name| fields.get(*name).filter(|value| !value.is_empty()))
            })
            .cloned()
            && let Some(previous) = fields.insert(key.into(), value.clone())
            && previous != value
        {
            fields.entry(format!("original.{key}")).or_insert(previous);
        }
    }
    if let Some(line) = fields
        .get("request")
        .or_else(|| fields.get("request_line"))
        .or_else(|| fields.get("http.request.line"))
    {
        let mut parts = line.split_ascii_whitespace();
        if let (Some(method), Some(path), Some(protocol)) =
            (parts.next(), parts.next(), parts.next())
            && protocol.starts_with("HTTP/")
            && method.bytes().all(|byte| byte.is_ascii_uppercase())
        {
            let (method, path) = (method.to_owned(), path.to_owned());
            fields.entry("method".into()).or_insert(method);
            fields.entry("path".into()).or_insert(path);
        }
    }
}

impl Parser {
    pub fn new(rule: Rule) -> Result<Self, String> {
        Self::new_with_context(rule, None, None)
    }

    pub fn new_with_context(
        rule: Rule,
        default_zone: Option<&str>,
        reference_modified: Option<SystemTime>,
    ) -> Result<Self, String> {
        let zone = if rule.zone.is_empty() {
            default_zone.unwrap_or("+00:00")
        } else {
            &rule.zone
        };
        let zone = zone
            .parse::<FixedOffset>()
            .map_err(|_| "时区请使用 +08:00 或 -05:00")?;
        if chrono::format::StrftimeItems::new(&rule.time_format)
            .any(|f| matches!(f, chrono::format::Item::Error))
        {
            return Err("时间格式无效".into());
        }
        let reference_time = reference_modified
            .map(|value| DateTime::<chrono::Utc>::from(value).with_timezone(&zone));
        Ok(Self {
            zone,
            header: vec![],
            start: compile(&rule.start)?,
            pattern: compile(&rule.pattern)?,
            rule,
            reference_time,
        })
    }

    pub fn effective_zone(&self) -> String {
        self.zone.to_string()
    }

    pub fn joins(&self, line: &str, raw: &str) -> bool {
        if self.rule.format == "mysql_slow" && self.start.is_none() {
            return !line.starts_with("# Time:")
                && (!line.starts_with("# User@Host:")
                    || raw.starts_with("# Time:")
                        && !raw.contains("# User@Host:")
                        && !raw.contains("# Query_time:"));
        }
        self.continuation(line)
            || self.start.is_none()
                && matches!(self.rule.format.as_str(), "" | "text")
                && crate::api_log::continuation(line, raw)
    }
    pub fn single_line(&self) -> bool {
        self.start.is_none()
            && matches!(
                self.rule.format.as_str(),
                "lines"
                    | "jsonl"
                    | "ndjson"
                    | "csv"
                    | "tsv"
                    | "syslog"
                    | "k8s_cri"
                    | "nginx_access"
                    | "nginx_error"
                    | "redis"
                    | "iis_w3c"
            )
    }
    pub fn continuation(&self, s: &str) -> bool {
        let plain;
        let s = if s.contains('\x1b') {
            plain = crate::strip_ansi(s);
            &plain
        } else {
            s
        };
        if let Some(re) = &self.start {
            return !re.is_match(s);
        }
        if self.single_line() {
            return false;
        }
        let t = s.trim_start();
        if t.starts_with('{') {
            return false;
        }
        (s.len() != t.len() && !TS.is_match(t)) || STACK.is_match(s)
    }

    pub(crate) fn duration(&self, key: &str, text: &str) -> Option<f64> {
        let end = text
            .bytes()
            .take_while(|byte| byte.is_ascii_digit() || *byte == b'.')
            .count();
        let (digits, suffix) = text.split_at(end);
        if digits.is_empty() || digits.starts_with('.') || digits.ends_with('.') {
            return None;
        }
        let scale = match suffix.trim_start() {
            "s" => 1000.,
            "ms" => 1.,
            "us" | "µs" | "μs" => 0.001,
            "ns" => 0.000001,
            "" if !self.rule.unit.is_empty() => match self.rule.unit.as_str() {
                "s" => 1000.,
                "ms" => 1.,
                "us" | "µs" | "μs" => 0.001,
                "ns" => 0.000001,
                _ => return None,
            },
            "" if matches!(key, "request_time" | "Query_time") => 1000.,
            "" if matches!(key, "duration_ms" | "durationMs" | "http.duration_ms")
                || key.eq_ignore_ascii_case("properties.elapsedmilliseconds") =>
            {
                1.
            }
            _ => return None,
        };
        let value = digits.parse::<f64>().ok()? * scale;
        value.is_finite().then_some(value)
    }
    fn ascii_time(&self, value: &str) -> Option<DateTime<FixedOffset>> {
        fn pair(bytes: &[u8]) -> Option<u32> {
            let [high, low, ..] = bytes else { return None };
            (high.is_ascii_digit() && low.is_ascii_digit())
                .then(|| u32::from(high - b'0') * 10 + u32::from(low - b'0'))
        }
        let bytes = value.as_bytes();
        let (date, clock) = if bytes.get(2) == Some(&b':') {
            (NaiveDate::from_ymd_opt(1970, 1, 1)?, bytes)
        } else {
            if bytes.len() < 19
                || !matches!(
                    (bytes[4], bytes[7], bytes[10]),
                    (b'-', b'-', b'T' | b' ') | (b'/', b'/', b' ')
                )
            {
                return None;
            }
            let year = pair(bytes)? * 100 + pair(&bytes[2..])?;
            (
                NaiveDate::from_ymd_opt(year as i32, pair(&bytes[5..])?, pair(&bytes[8..])?)?,
                &bytes[11..],
            )
        };
        if clock.len() < 8 || clock[2] != b':' || clock[5] != b':' {
            return None;
        }
        let mut suffix = &clock[8..];
        let mut nanos = 0;
        if matches!(suffix.first(), Some(b'.' | b',')) {
            suffix = &suffix[1..];
            let len = suffix
                .iter()
                .take_while(|byte| byte.is_ascii_digit())
                .count();
            if len == 0 {
                return None;
            }
            for byte in suffix[..len]
                .iter()
                .copied()
                .chain(std::iter::repeat(b'0'))
                .take(9)
            {
                nanos = nanos * 10 + u32::from(byte - b'0');
            }
            suffix = &suffix[len..];
        }
        let zone = match suffix {
            b"" => self.zone,
            _ if bytes.len() == clock.len() || bytes[4] == b'/' => return None,
            b"Z" | b" UTC" => FixedOffset::east_opt(0)?,
            [sign @ (b'+' | b'-'), _, _, b':', _, _] => {
                let minutes = pair(&suffix[4..])?;
                if minutes >= 60 {
                    return None;
                }
                let seconds = (pair(&suffix[1..])? * 3600 + minutes * 60) as i32;
                FixedOffset::east_opt(if *sign == b'-' { -seconds } else { seconds })?
            }
            _ => return None,
        };
        zone.from_local_datetime(&date.and_hms_nano_opt(
            pair(clock)?,
            pair(&clock[3..])?,
            pair(&clock[6..])?,
            nanos,
        )?)
        .single()
    }
    pub(crate) fn timestamp(&self, value: &str) -> Option<DateTime<FixedOffset>> {
        let fmt = &self.rule.time_format;
        if !fmt.is_empty() {
            if let Ok(dt) = DateTime::parse_from_str(value, fmt) {
                return Some(dt);
            }
            return NaiveDateTime::parse_from_str(value, fmt)
                .ok()
                .and_then(|time| self.zone.from_local_datetime(&time).single());
        }
        if value.is_empty() {
            return None;
        }
        let (seconds, fraction) = value.split_once('.').unwrap_or((value, ""));
        if seconds.bytes().all(|byte| byte.is_ascii_digit())
            && fraction.bytes().all(|byte| byte.is_ascii_digit())
            && matches!(seconds.len(), 10 | 13 | 16)
        {
            let number = seconds.parse::<i64>().ok()?;
            let micros = match seconds.len() {
                10 => {
                    number * 1_000_000
                        + fraction
                            .bytes()
                            .chain(std::iter::repeat(b'0'))
                            .take(6)
                            .fold(0, |acc, byte| acc * 10 + i64::from(byte - b'0'))
                }
                13 => number * 1000,
                _ => number,
            };
            return DateTime::from_timestamp_micros(micros).map(|time| time.fixed_offset());
        }
        if let Some(parsed) = self.ascii_time(value) {
            return Some(parsed);
        }
        if self.rule.format == "postgres"
            && let Some((local, zone)) = value.rsplit_once(' ')
        {
            match zone {
                "CST" => return self.ascii_time(&format!("{local}+08:00")),
                offset if offset.starts_with(['+', '-']) => {
                    return DateTime::parse_from_str(value, "%Y-%m-%d %H:%M:%S%.f %#z").ok();
                }
                _ => {}
            }
        }
        if let Ok(local) = NaiveDateTime::parse_from_str(value, "%d %b %Y %H:%M:%S%.f") {
            return self.zone.from_local_datetime(&local).single();
        }
        if let Ok(dt) = DateTime::parse_from_str(value, "%d/%b/%Y:%H:%M:%S %z") {
            return Some(dt);
        }
        if value
            .as_bytes()
            .first()
            .is_some_and(u8::is_ascii_alphabetic)
        {
            let parse_year = |year| {
                let local =
                    NaiveDateTime::parse_from_str(&format!("{year} {value}"), "%Y %b %e %H:%M:%S")
                        .ok()?;
                self.zone.from_local_datetime(&local).single()
            };
            let Some(reference) = self.reference_time else {
                return parse_year(1970);
            };
            let year = reference.year();
            // Feb 29 may need the previous leap year, even across a skipped century.
            let lookback = if value
                .get(..3)
                .is_some_and(|m| m.eq_ignore_ascii_case("Feb"))
            {
                8
            } else {
                1
            };
            return (year - lookback..=year)
                .rev()
                .filter_map(parse_year)
                .find(|parsed| *parsed - reference <= chrono::Duration::hours(24));
        }
        let t = value.replace(',', ".").replace(" UTC", "Z");
        if let Ok(dt) = DateTime::parse_from_rfc3339(&t) {
            return Some(dt);
        }
        if let Ok(dt) = DateTime::parse_from_str(&t, "%Y-%m-%d %H:%M:%S%.f%z") {
            return Some(dt);
        }
        for layout in [
            "%Y/%m/%d %H:%M:%S%.f",
            "%Y-%m-%d %H:%M:%S%.f",
            "%Y-%m-%dT%H:%M:%S%.f",
        ] {
            if let Ok(dt) = NaiveDateTime::parse_from_str(&t, layout) {
                return self.zone.from_local_datetime(&dt).single();
            }
        }
        let time = NaiveTime::parse_from_str(&t, "%H:%M:%S%.f").ok()?;
        self.zone
            .from_local_datetime(&NaiveDate::from_ymd_opt(1970, 1, 1)?.and_time(time))
            .single()
    }

    // Resolve an explicit trace start against the record's own finish time.
    // Time-only fields borrow the finish date and UTC offset (including across
    // midnight); full timestamps and epoch values keep their declared instant.
    pub(crate) fn trace_start(&self, value: &str, finish: &str) -> Option<i64> {
        let declared = self.timestamp(value.trim())?;
        let time_only = value.contains(':')
            && !value.contains('-')
            && !value.contains('/')
            && !value.contains(' ')
            && !value.contains('T');
        let resolved = if time_only {
            let end = self.timestamp(finish)?;
            let offset = *end.offset();
            let time = declared.naive_local().time();
            let mut local = end.with_timezone(&offset).date_naive().and_time(time);
            if local > end.with_timezone(&offset).naive_local() {
                local -= chrono::Duration::days(1);
            }
            offset.from_local_datetime(&local).single()?
        } else {
            declared
        };
        Some(
            resolved
                .timestamp_micros()
                .saturating_add(self.rule.time_shift_ms.saturating_mul(1000)),
        )
    }

    pub fn event(&self, id: u32, line: u64, end: u64, offset: u64, raw: String) -> Event {
        let original = raw.contains('\x1b').then(|| crate::strip_ansi(&raw));
        let raw_text = raw;
        let raw = original.as_ref().unwrap_or(&raw_text);
        let mut fields = BTreeMap::new();
        let mut issue = String::new();
        if self
            .start
            .as_ref()
            .is_some_and(|r| !r.is_match(raw.lines().next().unwrap_or("")))
        {
            issue = "未匹配起始行".into();
        }
        if matches!(self.rule.format.as_str(), "xml" | "evtx") {
            if let Err(error) = crate::document::fields(raw, &mut fields) {
                issue = error
            }
        } else if self.rule.format == "array" {
            if let Ok(value) = serde_json::from_str::<Value>(raw) {
                flatten(&value, "", &mut fields)
            }
        } else if matches!(self.rule.format.as_str(), "jsonl" | "ndjson")
            || (self.rule.format.is_empty() && raw.trim_start().starts_with('{'))
        {
            match serde_json::from_str::<Value>(raw) {
                Ok(obj) if obj.is_object() => flatten(&obj, "", &mut fields),
                _ => issue = "JSON 行无效".into(),
            }
        } else if !matches!(
            self.rule.format.as_str(),
            "csv" | "tsv" | "mysql_slow" | "iis_w3c"
        ) {
            if self.rule.format != "postgres"
                && let Some(c) = TS.captures(raw.trim_start())
            {
                fields.insert("timestamp".into(), c[1].into());
            }
            if let Some(c) = LEVEL.captures(raw.lines().next().unwrap_or("")) {
                fields.insert("level".into(), c[1].into());
            }
            let header = if matches!(self.rule.format.as_str(), "" | "lines" | "text")
                && mixed_candidate(raw)
            {
                let first = raw.lines().next().unwrap_or(raw);
                let header = if raw.contains('\n') && crate::api_log::request(first) {
                    first
                } else {
                    raw
                };
                let parsed = mixed_fields(header, &mut fields);
                if crate::api_log::candidate(first) {
                    crate::api_log::extract(raw, &mut fields).unwrap_or(parsed)
                } else {
                    parsed
                }
            } else {
                raw.as_str()
            };
            for c in PAIR.captures_iter(header) {
                fields.insert(
                    c[1].into(),
                    c.get(2).or_else(|| c.get(3)).unwrap().as_str().into(),
                );
            }
            if let Some((_, sql)) = header
                .split_once("sql=")
                .or_else(|| header.split_once("statement: "))
            {
                fields.insert("sql".into(), sql.replace("\r\n", "\n"));
            }
            if let Some(c) = SQL_TIME.captures(header) {
                fields.insert("duration".into(), c[1].into());
            }
        }
        if !crate::presets::extract(&self.rule.format, &self.header, raw, &mut fields) {
            issue = "格式预设未匹配".into()
        }
        for value in fields.values_mut() {
            if value.contains('\x1b') {
                *value = crate::strip_ansi(value)
            }
        }
        if let Some(pattern) = &self.pattern {
            if let Some(c) = pattern.captures(raw) {
                for name in pattern.capture_names().flatten() {
                    if let Some(v) = c.name(name) {
                        fields.insert(name.into(), v.as_str().into());
                    }
                }
            } else {
                issue = "提取规则未匹配".into()
            }
        }
        if !fields.is_empty() {
            normalize_http(&mut fields, &self.rule);
            if fields.contains_key("method") && fields.contains_key("path") {
                fields.entry("kind".into()).or_insert_with(|| "http".into());
            }
        }
        let get = |name: &str, keys: &[&str]| {
            let key = self
                .rule
                .fields
                .get(name)
                .filter(|s| !s.is_empty())
                .map(String::as_str)
                .or_else(|| {
                    keys.iter().find_map(|key| {
                        fields
                            .keys()
                            .find(|field| field.eq_ignore_ascii_case(key))
                            .map(String::as_str)
                    })
                })
                .unwrap_or_default();
            (key, fields.get(key).map(String::as_str).unwrap_or_default())
        };
        let (_, time) = get("time", &["ts", "timestamp", "time", "@timestamp"]);
        let dt = self.timestamp(time);
        if !time.is_empty() && dt.is_none() && issue.is_empty() {
            issue = "时间格式不匹配".into()
        }
        let order = dt.map(|d| {
            d.timestamp_micros()
                .saturating_add(self.rule.time_shift_ms.saturating_mul(1000))
        });
        let (_, level) = get("level", &["level", "severity", "loglevel"]);
        let level = fields
            .get("level")
            .filter(|_| matches!(self.rule.format.as_str(), "xml" | "evtx"))
            .map(String::as_str)
            .unwrap_or(level);
        let level = match level.to_uppercase().as_str() {
            "WARNING" => "WARN",
            "INFORMATION" => "INFO",
            "CRITICAL" => "FATAL",
            value => value,
        }
        .to_string();
        let (_, service) = get(
            "service",
            &["service", "app", "logger", "properties.service"],
        );
        let (_, trace) = get(
            "trace",
            &[
                "trace",
                "traceId",
                "trace_id",
                "requestId",
                "properties.traceid",
            ],
        );
        let (_, message) = get(
            "message",
            &["message", "msg", "sql", "messagetemplate", "path"],
        );
        let message = if message.is_empty() {
            raw.lines().next().unwrap_or_default()
        } else {
            message
        };
        let (key, duration) = get("duration", DURATIONS);
        let ms = self.duration(key, duration);
        Event {
            id,
            line,
            end,
            offset,
            time: time.into(),
            level,
            service: service.into(),
            trace: trace.into(),
            message: message.into(),
            raw: raw_text,
            fields,
            ms,
            issue,
            order,
            shift_ms: (self.rule.time_shift_ms != 0).then_some(self.rule.time_shift_ms),
        }
    }
}
