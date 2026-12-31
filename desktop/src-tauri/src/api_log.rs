use regex::Regex;
use serde_json::Value;
use std::{collections::BTreeMap, sync::LazyLock};

static REQUEST: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)(?:^|\s)(?:webapi|url|请求地址)\s*[:：]?\s*(https?://[^\s?&#]+|/[^\s?&#]+)")
        .unwrap()
});
static PAIR: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)(?:^|\s)ID:\s*([\w.-]{1,96})\s+(?:Url:|Time:\s*\d+(?:\.\d+)?(?:ms|s)?\s+Res:)")
        .unwrap()
});
static ELAPSED: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)(?:^|\s)Time:\s*(\d+(?:\.\d+)?)(ms|s)?(?:\s|$)").unwrap());

fn response(line: &str) -> Option<&str> {
    let (label, value) = line.trim_start().split_once([':', '：'])?;
    (label.eq_ignore_ascii_case("Result") || matches!(label, "返回结果" | "响应结果"))
        .then(|| value.trim_start())
}

pub fn continuation(line: &str, raw: &str) -> bool {
    let Some((label, value)) = line.split_once([':', '：']) else {
        return false;
    };
    if !(matches!(label, "请求参数" | "返回结果" | "响应结果")
        || label.eq_ignore_ascii_case("Result")
        || label.eq_ignore_ascii_case("Time") && ELAPSED.is_match(line))
        || value.trim().is_empty()
    {
        return false;
    }
    let first = raw.lines().next().unwrap_or_default();
    REQUEST.is_match(first) && crate::parse::LEVEL.is_match(first)
}

pub fn candidate(raw: &str) -> bool {
    raw.contains("://") || raw.contains("Url:") || raw.contains("Res:") || raw.contains("请求地址")
}

pub fn request(first: &str) -> bool {
    candidate(first) && REQUEST.is_match(first)
}

pub fn extract<'a>(raw: &'a str, fields: &mut BTreeMap<String, String>) -> Option<&'a str> {
    let first = raw.lines().next()?;
    let pair = PAIR.captures(first);
    let request = REQUEST.captures(first);
    if pair.is_none() && request.is_none() {
        return None;
    }
    if let Some(pair) = pair {
        fields
            .entry("requestId".into())
            .or_insert_with(|| pair[1].to_owned());
    }
    if let Some(request) = request {
        let address = &request[1];
        let route = url::Url::parse(address)
            .map(|url| url.path().to_owned())
            .unwrap_or_else(|_| address.to_owned());
        fields
            .entry("route".into())
            .or_insert_with(|| crate::analysis::normalize_route(&route));
    }
    let mut body = None;
    for line in raw.lines().skip(1) {
        if let Some(result) = response(line) {
            body = Some(result);
        }
    }
    let header = first.split_once("Res:").map_or(first, |(prefix, _)| prefix);
    if let Some(time) = ELAPSED.captures(header).or_else(|| {
        raw.lines()
            .skip(1)
            .filter(|line| line.starts_with("Time:"))
            .find_map(|line| ELAPSED.captures(line))
    }) {
        let unit = time.get(2).map_or("ms", |unit| unit.as_str());
        fields
            .entry("duration".into())
            .or_insert_with(|| format!("{}{}", &time[1], unit.to_ascii_lowercase()));
    }
    if let Some(body) = body {
        if let Ok(Value::Object(object)) = serde_json::from_str(body) {
            for key in [
                "StatusCode",
                "ErrorCode",
                "Info",
                "Message",
                "status",
                "code",
                "message",
                "error",
            ] {
                if let Some(value) = object.get(key).and_then(scalar) {
                    fields.entry(key.into()).or_insert(value);
                }
            }
        }
    } else if raw.ends_with(crate::TRUNCATED)
        && let Some((_, body)) = first.split_once("Res:")
    {
        prefix_fields(body, fields);
    }
    if let Some(status) = fields.get("StatusCode").cloned() {
        fields.entry("status".into()).or_insert(status);
    }
    fields.entry("kind".into()).or_insert_with(|| "http".into());
    Some(header)
}

fn scalar(value: &Value) -> Option<String> {
    match value {
        Value::String(text) => Some(text.clone()),
        Value::Number(number) => Some(number.to_string()),
        _ => None,
    }
}

fn prefix_fields(body: &str, fields: &mut BTreeMap<String, String>) {
    let Some(mut rest) = body.trim_start().strip_prefix('{') else {
        return;
    };
    while !rest.is_empty() {
        let mut keys = serde_json::Deserializer::from_str(rest).into_iter::<String>();
        let Some(Ok(key)) = keys.next() else { break };
        let Some(value) = rest[keys.byte_offset()..].trim_start().strip_prefix(':') else {
            break;
        };
        let mut values = serde_json::Deserializer::from_str(value).into_iter::<Value>();
        let Some(Ok(item)) = values.next() else { break };
        if matches!(
            key.as_str(),
            "StatusCode" | "ErrorCode" | "Info" | "Message" | "status" | "code"
        ) && let Some(text) = scalar(&item)
        {
            fields.entry(key).or_insert(text);
        }
        let Some(next) = value[values.byte_offset()..].trim_start().strip_prefix(',') else {
            break;
        };
        rest = next;
    }
}
