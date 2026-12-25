use super::Mark;
use crate::{Source, incident, parse};
use std::borrow::Cow;

pub(super) struct Projection<'a> {
    pub values: [Option<&'a str>; 6],
    pub stamp: Option<i64>,
    pub ms: Option<f64>,
    pub outcome: u8,
    pub status: Option<u16>,
    pub operation: Option<(&'static str, Cow<'a, str>)>,
}

fn string<'a>(input: &mut &'a str) -> Option<&'a str> {
    let tail = input.strip_prefix('"')?;
    let end = memchr::memchr(b'"', tail.as_bytes())?;
    let value = &tail[..end];
    if value.bytes().any(|byte| byte < 32 || byte == b'\\') {
        return None;
    }
    *input = &tail[end + 1..];
    Some(value)
}
fn space(text: &str) -> &str {
    text.trim_start_matches([' ', '\r', '\n', '\t'])
}

type Pair<'a> = (&'a str, &'a str);

fn json<'a>(raw: &'a str, fields: &mut [Pair<'a>]) -> Option<usize> {
    let mut input = space(raw).strip_prefix('{')?;
    for (index, slot) in fields.iter_mut().enumerate() {
        input = space(input);
        let key = string(&mut input)?;
        if key.is_empty() || key.starts_with("$serde_json") {
            return None;
        }
        input = space(space(input).strip_prefix(':')?);
        let value = if input.starts_with('"') {
            string(&mut input)?
        } else {
            let end = memchr::memchr2(b',', b'}', input.as_bytes())?;
            let value = input[..end].trim_end_matches([' ', '\r', '\n', '\t']);
            input = &input[end..];
            if !matches!(value, "true" | "false" | "null") {
                let digits = value.strip_prefix('-').unwrap_or(value);
                let (whole, part) = digits.split_once('.').unwrap_or((digits, "0"));
                if whole.is_empty()
                    || part.is_empty()
                    || whole.len() > 1 && whole.starts_with('0')
                    || value == "-0"
                    || !whole
                        .bytes()
                        .chain(part.bytes())
                        .all(|byte| byte.is_ascii_digit())
                {
                    return None;
                }
            }
            value
        };
        *slot = (key, value);
        input = space(input);
        if let Some(rest) = input.strip_prefix('}') {
            return space(rest).is_empty().then_some(index + 1);
        }
        input = input.strip_prefix(',')?;
    }
    None
}

fn plain<'a>(raw: &'a str, fields: &mut [Pair<'a>]) -> Option<usize> {
    if parse::mixed_candidate(raw)
        || raw.contains(['\r', '\n'])
        || raw.contains("sql=")
        || raw.contains("statement: ")
        || raw.contains("duration:")
    {
        return None;
    }
    let mut used = 0;
    if let Some(found) = parse::TS.captures(raw.trim_start()) {
        fields[used] = ("timestamp", found.get(1)?.as_str());
        used += 1;
    }
    if let Some(found) = parse::LEVEL.captures(raw) {
        fields[used] = ("level", found.get(1)?.as_str());
        used += 1;
    }
    if raw.contains('=') {
        for found in parse::PAIR.captures_iter(raw) {
            *fields.get_mut(used)? = (
                found.get(1)?.as_str(),
                found.get(2).or_else(|| found.get(3))?.as_str(),
            );
            used += 1;
        }
    }
    Some(used)
}

fn project<'a>(
    scratch: &'a mut String,
    source: &Source,
    raw: &'a str,
    fields: &mut [Pair<'a>],
) -> Option<(Projection<'a>, usize)> {
    let parser = &source.parser;
    let rule = &parser.rule;
    if !rule.start.is_empty()
        || !rule.pattern.is_empty()
        || !rule.time_format.is_empty()
        || !rule.fields.is_empty()
        || raw.contains('\x1b')
    {
        return None;
    }
    let mut len = match rule.format.as_str() {
        "jsonl" | "ndjson" => json(raw, fields)?,
        "" if raw.trim_start().starts_with('{') => json(raw, fields)?,
        "" | "lines" | "text" => plain(raw, fields)?,
        _ => return None,
    };
    for &(name, aliases) in parse::HTTP_ALIASES {
        if fields[..len].iter().any(|&(key, _)| key == name) {
            continue;
        }
        if let Some(value) = aliases.iter().find_map(|alias| {
            fields[..len]
                .iter()
                .find(|(key, value)| key == alias && !value.is_empty())
                .map(|pair| pair.1)
        }) {
            *fields.get_mut(len)? = (name, value);
            len += 1;
        }
    }
    if !fields[..len].iter().any(|pair| pair.0 == "kind")
        && ["method", "path"]
            .iter()
            .all(|name| fields[..len].iter().any(|pair| pair.0 == *name))
    {
        *fields.get_mut(len)? = ("kind", "http");
        len += 1;
    }
    let fields = &mut fields[..len];
    fields.sort_unstable_by_key(|pair| pair.0);
    if fields.windows(2).any(|pair| pair[0].0 == pair[1].0)
        || fields.iter().any(|&(key, value)| {
            matches!(key, "request" | "request_line" | "http.request.line")
                || value.is_empty() && matches!(key, "method" | "path" | "status" | "ip" | "bytes")
        })
    {
        return None;
    }
    let get = |name: &str| fields.iter().find(|pair| pair.0 == name).map(|pair| pair.1);
    let pick = |names: &[&str]| {
        names
            .iter()
            .find_map(|name| fields.iter().find(|pair| pair.0.eq_ignore_ascii_case(name)))
            .copied()
            .unwrap_or_default()
    };
    let time = pick(&["ts", "timestamp", "time", "@timestamp"]).1;
    let stamp = parser.timestamp(time).map(|value| {
        value
            .timestamp_micros()
            .saturating_add(rule.time_shift_ms.saturating_mul(1000))
    });
    let level = pick(&["level", "severity", "loglevel"]).1;
    let level = match level {
        "warning" | "WARNING" => "WARN",
        "INFORMATION" | "information" => "INFO",
        "CRITICAL" | "critical" => "FATAL",
        "info" => "INFO",
        "warn" => "WARN",
        "debug" => "DEBUG",
        "trace" => "TRACE",
        "error" => "ERROR",
        "fatal" => "FATAL",
        other
            if other
                .bytes()
                .all(|byte| byte.is_ascii() && !byte.is_ascii_lowercase()) =>
        {
            other
        }
        _ => return None,
    };
    let service = pick(&["service", "app", "logger", "properties.service"]).1;
    let trace = pick(&[
        "trace",
        "traceId",
        "trace_id",
        "requestId",
        "properties.traceid",
    ])
    .1;
    let (key, duration) = pick(parse::DURATIONS);
    let ms = parser.duration(key, duration);
    let outcome = incident::outcome_code(level, raw, get);
    let status = ["status", "status_code", "http.status_code"]
        .iter()
        .find_map(|key| get(key)?.parse().ok())
        .filter(|code| (100..600).contains(code));
    let kind = fields
        .iter()
        .find(|pair| pair.0.eq_ignore_ascii_case("kind") || pair.0.eq_ignore_ascii_case("type"))
        .map(|pair| pair.1)
        .unwrap_or("");
    let operation = if kind.eq_ignore_ascii_case("http") {
        let route = get("route").or_else(|| get("path"))?.split('?').next()?;
        if route.len() > 240 {
            return None;
        }
        let label = if let Some(method) = get("method") {
            if !method.bytes().all(|byte| byte.is_ascii_uppercase())
                || method.len() + route.len() + 1 > 240
            {
                return None;
            }
            scratch.clear();
            scratch.push_str(method);
            scratch.push(' ');
            scratch.push_str(route);
            Cow::Borrowed(scratch.as_str())
        } else {
            Cow::Borrowed(route)
        };
        Some(("http", label))
    } else if kind.eq_ignore_ascii_case("sql") {
        let statement = get("sql")
            .or_else(|| get("statement"))
            .or_else(|| get("db.statement"))?;
        if statement.len() > 240
            || statement.trim() != statement
            || statement.contains("  ")
            || statement.chars().any(|ch| ch != ' ' && ch.is_whitespace())
        {
            return None;
        }
        Some(("sql", Cow::Borrowed(statement)))
    } else if !kind.is_ascii()
        || kind
            .as_bytes()
            .windows(4)
            .any(|part| part.eq_ignore_ascii_case(b"http"))
        || kind
            .as_bytes()
            .windows(8)
            .any(|part| part.eq_ignore_ascii_case(b"database"))
    {
        return None;
    } else {
        None
    };
    Some((
        Projection {
            values: [
                Some(level),
                Some(service),
                get("status").or_else(|| get("StatusCode")),
                get("kind"),
                get("type"),
                Some(trace),
            ],
            stamp,
            ms,
            outcome,
            status,
            operation,
        },
        len,
    ))
}
pub(super) fn read(
    scratch: &mut String,
    source: &Source,
    mark: Mark,
    end: u64,
    raw: &str,
    bad: bool,
    mut emit: impl FnMut(Projection<'_>, &[&str]),
) {
    let mut fields = [("", ""); 40];
    if !bad && let Some((row, len)) = project(scratch, source, raw, &mut fields) {
        let names = fields.map(|pair| pair.0);
        emit(row, &names[..len]);
    } else {
        let cleaned;
        let raw = if raw.contains('\x1b') {
            cleaned = crate::strip_ansi(raw);
            &cleaned
        } else {
            raw
        };
        let event = source.parse(mark, end, raw, bad);
        let get = |name: &str| event.fields.get(name).map(String::as_str);
        let operation =
            crate::metrics::operation_label(&event).map(|(kind, label)| (kind, Cow::Owned(label)));
        let status = ["status", "status_code", "http.status_code"]
            .iter()
            .find_map(|key| get(key)?.parse().ok())
            .filter(|code| (100..600).contains(code));
        let names = event
            .fields
            .keys()
            .take(64)
            .map(String::as_str)
            .collect::<Vec<_>>();
        emit(
            Projection {
                values: [
                    Some(&event.level),
                    Some(&event.service),
                    crate::filter::status(&event).map(String::as_str),
                    get("kind"),
                    get("type"),
                    Some(&event.trace),
                ],
                stamp: event.order,
                ms: event.ms,
                outcome: incident::outcome_code(&event.level, raw, get),
                status,
                operation,
            },
            &names,
        )
    }
}
