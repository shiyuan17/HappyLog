use crate::{Parser, Result, Rule};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex},
};

static FORMATS: LazyLock<Vec<(&str, Regex)>> = LazyLock::new(|| {
    [
    ("nginx_error",r"(?s)^(?P<time>\d{4}/\d\d/\d\d \d\d:\d\d:\d\d) \[(?P<level>emerg|alert|crit|error|warn|notice|info|debug)\] (?P<pid>\d+)#(?P<tid>\d+):\s*(?:\*(?P<cid>\d+)\s+)?(?P<message>.*)$"),
    ("redis",r"^(?P<pid>\d+):(?P<role>[A-Z])\s+(?P<time>\d{1,2} [A-Za-z]{3} \d{4} \d\d:\d\d:\d\d(?:\.\d+)?) (?P<level>[.*#-])\s+(?P<message>.*)$"),
    ("redis",r"^(?P<level>#)\s+(?P<message>WARNING\b.*)$"),
    ("postgres",r"(?s)^(?P<time>\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d+)?(?: (?:UTC|CST|[+-]\d\d(?::?\d\d)?))?) \[(?P<pid>\d+)\]\s+(?:(?P<user>[^\s@]+)@(?P<db>\S+)\s+)?(?P<level>PANIC|FATAL|ERROR|WARNING|LOG|INFO|NOTICE|DEBUG[1-5]):\s*(?P<message>.*)$"),
    ("nginx_access",r#"^(?P<ip>\S+) \S+ \S+ \[(?P<time>[^\]]+)\] "(?P<method>\S+) (?P<path>\S+)(?: [^"]*)?" (?P<status>\d{3}) (?P<bytes>\d+|-)(?: "(?P<referer>[^"]*)" "(?P<ua>(?:\\.|[^"\\])*)")?(?: (?:request_time=|rt=)?(?P<request_time>[\d.]+))?"#),
    ("log4j",r"(?s)^\[?(?P<time>\d{4}[-/]\d\d[-/]\d\d[T ]\d\d:\d\d:\d\d(?:[.,]\d+)?(?:Z|[+-]\d\d:?\d\d)?)\]?\s+(?:\[(?P<first>[^\]]+)\]\s+)?(?P<level>TRACE|DEBUG|INFO|WARN|ERROR|FATAL)\s+(?:\d+\s+---\s+)?(?:\[[^\]]+\]\s+)?\[(?P<thread>[^\]]+)\]\s+(?P<logger>[\w.$:-]+?)\s*[-:]\s*(?P<message>.*)$"),
    ("log4j",r"(?s)^\[?(?P<time>\d{4}[-/]\d\d[-/]\d\d[T ]\d\d:\d\d:\d\d(?:[.,]\d+)?)\]?\s+\[(?P<thread>[^\]]+)\]\s+(?P<level>TRACE|DEBUG|INFO|WARN|ERROR|FATAL)\s+(?P<logger>[\w.$:-]+?)\s*[-:]\s*(?P<message>.*)$"),
    ("syslog",r"^(?:<\d+>)?(?P<time>[A-Z][a-z]{2}\s+\d{1,2} \d\d:\d\d:\d\d) (?P<host>\S+) (?P<service>[^\s:\[]+)(?:\[(?P<pid>\d+)\])?:\s*(?P<message>.*)"),
    ("syslog",r"^(?:<\d+>)?1 (?P<time>\S+) (?P<host>\S+) (?P<service>\S+) (?P<pid>\S+) \S+ (?:-|(?:\[[^\]]*\])+)\s*(?P<message>.*)"),
    ("k8s_cri",r"^(?P<time>\d{4}-\d\d-\d\dT\S+) (?P<stream>stdout|stderr) (?P<flag>F|P) (?P<message>.*)"),
    ("mysql_slow",r"(?m)^# (?:Time:|User@Host:|Query_time:)"),
].into_iter().map(|(name,pattern)|(name,Regex::new(pattern).unwrap())).collect()
});

pub fn list_presets() -> Vec<&'static str> {
    vec![
        "nginx_access",
        "nginx_error",
        "iis_w3c",
        "redis",
        "postgres",
        "log4j",
        "syslog",
        "k8s_cri",
        "csv",
        "tsv",
        "mysql_slow",
    ]
}

fn columns(format: &str, line: &str) -> Vec<String> {
    csv::ReaderBuilder::new()
        .has_headers(false)
        .delimiter(if format == "tsv" { b'\t' } else { b',' })
        .from_reader(line.as_bytes())
        .records()
        .next()
        .and_then(|row| row.ok())
        .map(|row| row.iter().map(|value| value.trim().into()).collect())
        .unwrap_or_default()
}

pub(crate) fn detect(sample: &str) -> String {
    let lines: Vec<_> = sample.lines().take(32).collect();
    for line in &lines {
        if line.starts_with("#Fields:") {
            return "iis_w3c".into();
        }
        if let Some((name, _)) = FORMATS.iter().find(|(_, pattern)| pattern.is_match(line)) {
            return (*name).into();
        }
    }
    if let [header, second, ..] = lines.as_slice() {
        for format in ["csv", "tsv"] {
            let names = columns(format, header);
            if names.len() > 1
                && names.iter().all(|name| {
                    !name.is_empty()
                        && name
                            .chars()
                            .all(|ch| ch.is_alphanumeric() || " ._-@".contains(ch))
                })
                && names.len() == columns(format, second).len()
            {
                return format.into();
            }
        }
    }
    String::new()
}

pub(crate) fn header(format: &str, sample: &str) -> Vec<String> {
    if format == "iis_w3c" {
        sample
            .lines()
            .find_map(|line| line.strip_prefix("#Fields:"))
            .unwrap_or_default()
            .split_ascii_whitespace()
            .map(str::to_owned)
            .collect()
    } else if matches!(format, "csv" | "tsv") {
        columns(format, sample.lines().next().unwrap_or(""))
    } else {
        vec![]
    }
}

pub(crate) fn extract(
    format: &str,
    header: &[String],
    raw: &str,
    fields: &mut BTreeMap<String, String>,
) -> bool {
    if format == "text"
        || format.is_empty()
        || matches!(
            format,
            "lines" | "jsonl" | "ndjson" | "xml" | "evtx" | "array"
        )
    {
        return true;
    }
    if matches!(format, "csv" | "tsv") {
        let values = columns(format, raw);
        let valid = values.len() == header.len();
        fields.extend(header.iter().cloned().zip(values));
        return valid;
    }
    if format == "iis_w3c" {
        let mut values = raw.split_ascii_whitespace();
        for column in header {
            let Some(value) = values.next() else {
                return false;
            };
            let key = match column.as_str() {
                "cs-method" => "method",
                "cs-uri-stem" => "path",
                "sc-status" => "status",
                "c-ip" => "ip",
                "time-taken" => "duration_ms",
                other => other,
            };
            fields.insert(key.into(), value.into());
        }
        if let (Some(date), Some(time)) = (fields.get("date"), fields.get("time")) {
            fields.insert("time".into(), format!("{date} {time}"));
        }
        return !header.is_empty() && values.next().is_none();
    }
    if format == "mysql_slow" {
        static STATS: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(r"(Query_time|Lock_time|Rows_examined|Rows_sent):\s*([\d.]+)").unwrap()
        });
        for capture in STATS.captures_iter(raw) {
            fields.insert(capture[1].into(), capture[2].into());
        }
        if let Some(time) = raw.lines().find_map(|line| line.strip_prefix("# Time:")) {
            fields.insert("time".into(), time.trim().into());
        }
        if !fields.contains_key("time")
            && let Some(time) = raw
                .lines()
                .find_map(|line| line.strip_prefix("SET timestamp="))
        {
            fields.insert("time".into(), time.trim_end_matches(';').into());
        }
        let sql = raw
            .lines()
            .skip_while(|line| {
                line.starts_with('#')
                    || line.starts_with("SET timestamp=")
                    || line.starts_with("use ")
            })
            .collect::<Vec<_>>()
            .join("\n");
        fields.insert("sql".into(), sql);
        return fields.contains_key("Query_time");
    }
    for (name, pattern) in FORMATS.iter() {
        if *name == format
            && let Some(captures) = pattern.captures(raw)
        {
            for name in pattern.capture_names().flatten() {
                if let Some(value) = captures.name(name) {
                    fields.insert(name.into(), value.as_str().trim().into());
                }
            }
            if matches!(format, "nginx_error" | "redis" | "postgres") {
                let level = match &captures["level"] {
                    "emerg" | "alert" | "crit" | "PANIC" | "FATAL" => "FATAL",
                    "error" | "ERROR" => "ERROR",
                    "warn" | "#" | "WARNING" => "WARN",
                    "debug" | "." | "DEBUG1" | "DEBUG2" | "DEBUG3" | "DEBUG4" | "DEBUG5" => "DEBUG",
                    _ => "INFO",
                };
                fields.insert("level".into(), level.into());
            }
            if format == "nginx_error" {
                let message = &captures["message"];
                if let Some((_, rest)) = message.split_once(", client: ") {
                    let client = rest.split(',').next().unwrap().trim();
                    fields.insert("client".into(), client.into());
                    fields.insert("ip".into(), client.into());
                }
                if let Some((_, rest)) = message.split_once(", request: \"")
                    && let Some((request, _)) = rest.split_once('"')
                {
                    fields.insert("request".into(), request.into());
                }
            }
            return true;
        }
    }
    false
}

#[derive(Clone, Serialize, Deserialize)]
pub struct RuleTemplate {
    pub name: String,
    pub file_glob: String,
    pub rule: Rule,
}
fn path() -> Result<PathBuf> {
    std::env::var_os("HAPPYLOG_CONFIG_DIR")
        .map(PathBuf::from)
        .or_else(|| dirs::config_dir().map(|root| root.join("happylog")))
        .map(|dir| dir.join("rules.json"))
        .ok_or_else(|| "无法定位配置目录".into())
}
pub fn list_rule_templates() -> Result<Vec<RuleTemplate>> {
    match std::fs::File::open(path()?) {
        Ok(file) => serde_json::from_reader(file).map_err(|error| error.to_string()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(vec![]),
        Err(error) => Err(error.to_string()),
    }
}
fn update(name: &str, template: Option<RuleTemplate>) -> Result<()> {
    static LOCK: Mutex<()> = Mutex::new(());
    let _guard = LOCK.lock().unwrap();
    let mut rules = list_rule_templates()?;
    rules.retain(|rule| rule.name != name);
    if let Some(template) = template {
        rules.push(template)
    }
    let path = path()?;
    let dir = path.parent().unwrap();
    std::fs::create_dir_all(dir).map_err(|error| error.to_string())?;
    let mut file = tempfile::NamedTempFile::new_in(dir).map_err(|error| error.to_string())?;
    serde_json::to_writer_pretty(&mut file, &rules).map_err(|error| error.to_string())?;
    file.persist(path).map_err(|error| error.to_string())?;
    Ok(())
}
pub fn save_rule_template(template: RuleTemplate) -> Result<()> {
    if template.name.trim().is_empty() || template.file_glob.trim().is_empty() {
        return Err("请输入名称和文件匹配模式".into());
    }
    glob::Pattern::new(&template.file_glob).map_err(|error| error.to_string())?;
    Parser::new(template.rule.clone())?;
    update(&template.name.clone(), Some(template))
}
pub fn delete_rule_template(name: &str) -> Result<()> {
    update(name, None)
}

pub(crate) fn matching(templates: &[RuleTemplate], logical: &Path) -> Rule {
    let name = logical.file_name().unwrap_or_default().to_string_lossy();
    templates
        .iter()
        .rev()
        .find(|template| {
            glob::Pattern::new(&template.file_glob).is_ok_and(|pattern| pattern.matches(&name))
        })
        .map(|template| template.rule.clone())
        .unwrap_or_default()
}
