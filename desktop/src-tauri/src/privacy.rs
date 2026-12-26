use rayon::prelude::*;
use regex::Regex;
use serde_json::Value;
use std::sync::LazyLock;

const MASK: &str = "••••";

use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, RwLock};

static GENERATION: AtomicU64 = AtomicU64::new(0);

pub(crate) fn generation() -> u64 {
    GENERATION.load(Ordering::Acquire)
}

fn default_true() -> bool {
    true
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct PrivacyConfig {
    #[serde(default = "default_true")]
    pub mask_reading: bool,
    #[serde(default = "default_true")]
    pub mask_params: bool,
    pub phone: bool,
    pub email: bool,
    pub id_card: bool,
    pub bank_card: bool,
    pub private_ip: bool,
    pub custom_keys: Vec<String>,
    pub custom_patterns: Vec<String>,
}

impl Default for PrivacyConfig {
    fn default() -> Self {
        Self {
            mask_reading: false,
            mask_params: true,
            phone: false,
            email: false,
            id_card: false,
            bank_card: false,
            private_ip: false,
            custom_keys: vec![],
            custom_patterns: vec![],
        }
    }
}

struct Policy {
    config: PrivacyConfig,
    key: Regex,
    text: Regex,
    xml: Regex,
    patterns: Vec<Regex>,
}

struct Policies {
    local: Arc<Policy>,
    strict: Arc<Policy>,
}

impl Policies {
    fn compile(config: PrivacyConfig) -> Result<Self, regex::Error> {
        let local = Arc::new(Policy::compile(config)?);
        let strict = if local.config.mask_params {
            local.clone()
        } else {
            Arc::new(Policy::compile(PrivacyConfig {
                mask_params: true,
                ..local.config.clone()
            })?)
        };
        Ok(Self { local, strict })
    }
}

static POLICY: LazyLock<RwLock<Policies>> =
    LazyLock::new(|| RwLock::new(Policies::compile(Default::default()).unwrap()));
static CSI: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\x1b\[[0-9;?]*[A-Za-z]").unwrap());
static SGR: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\x1b\[[0-9;]*m").unwrap());

pub fn strip_ansi(text: &str) -> String {
    CSI.replace_all(text, "").into_owned()
}

pub(crate) fn sanitize(text: &str) -> String {
    static CONTROL: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"\x1b\[[0-9;]*m|[\p{Cc}&&[^\n\r\t]]").unwrap());
    CONTROL
        .replace_all(text, |capture: &regex::Captures| {
            if capture[0].len() > 2 {
                capture[0].to_string()
            } else {
                "�".into()
            }
        })
        .into_owned()
}

impl PrivacyConfig {
    pub(crate) fn validate(&self) -> crate::Result<()> {
        if *self != POLICY.read().unwrap().local.config {
            Policies::compile(self.clone()).map_err(|error| error.to_string())?;
        }
        Ok(())
    }
}

pub fn privacy_config(config: Option<PrivacyConfig>) -> crate::Result<PrivacyConfig> {
    if let Some(config) = config {
        if POLICY.read().unwrap().local.config == config {
            return Ok(config);
        }
        let policy = Policies::compile(config).map_err(|error| error.to_string())?;
        let mut active = POLICY.write().unwrap();
        *active = policy;
        GENERATION.fetch_add(1, Ordering::Release);
        return Ok(active.local.config.clone());
    }
    Ok(POLICY.read().unwrap().local.config.clone())
}

pub fn clean(text: &str) -> String {
    POLICY.read().unwrap().local.clean(text)
}

pub fn clean_strict(text: &str) -> String {
    POLICY.read().unwrap().strict.clean(text)
}

pub(crate) fn mask_reading() -> bool {
    POLICY.read().unwrap().local.config.mask_reading
}

fn sanitize_value(value: &mut Value) {
    match value {
        Value::Array(items) => items.iter_mut().for_each(sanitize_value),
        Value::Object(fields) => fields.values_mut().for_each(sanitize_value),
        Value::String(text) if text.chars().any(char::is_control) => *text = sanitize(text),
        _ => {}
    }
}

pub fn reading(mut value: Value) -> Value {
    let policy = POLICY.read().unwrap().local.clone();
    if policy.config.mask_reading {
        policy.redact(&mut value, false, false);
    } else {
        sanitize_value(&mut value);
    }
    value
}

pub(crate) fn clean_slice(before: &str, text: &str, after: &str) -> String {
    let context = format!("{before}{text}{after}");
    let policy = &POLICY.read().unwrap().local;
    let mut left = before.len();
    let mut right = left + text.len();
    static HEADER: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)\b(?:(?:set-)?cookie:[^\r\n]+|(?:Bearer|Basic)[ \t]+\S+)").unwrap()
    });
    for pattern in [&policy.text, &policy.xml, &HEADER]
        .into_iter()
        .chain(&policy.patterns)
    {
        for part in pattern.find_iter(&context) {
            if part.start() < left && part.end() > left {
                left = part.end().min(right)
            }
            if part.start() < right && part.end() > right {
                right = part.start().max(left)
            }
        }
    }
    let prefix = if left > before.len() { MASK } else { "" };
    let suffix = if right < before.len() + text.len() {
        MASK
    } else {
        ""
    };
    format!("{prefix}{}{suffix}", policy.clean(&context[left..right]))
}

impl Policy {
    fn compile(config: PrivacyConfig) -> Result<Self, regex::Error> {
        let mut keys = String::from(
            r"password|passwd|pwd|secret|client[_-]?secret|(?:access|auth|refresh|id)?[_-]?token|api[_-]?key|(?:set-)?cookie|authorization",
        );
        if config.mask_params {
            keys.push_str("|params?|parameters?|bindings?|binds?");
        }
        for key in &config.custom_keys {
            if !key.trim().is_empty() {
                keys.push('|');
                keys.push_str(&regex::escape(key.trim()))
            }
        }
        let key = Regex::new(&format!(r"(?i)(?:^|[.\[_-])(?:{keys})(?:$|[.\[])"))?;
        let text = Regex::new(&format!(
            r#"(?i)((?:\b|_)(?:(?:set-)?cookie["']?[ \t]*:[ \t]*|(?:{keys})["']?[ \t]*[:=][ \t]*))(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|(?:Bearer|Basic)[ \t]+\S+|\[[^\]\r\n]*\]|[^\s,;}}\]]+)"#
        ))?;
        let xml = Regex::new(&format!(
            r#"(?is)(<(?:[\w.-]+:)?(?:{keys}|Data\s+Name=["'](?:{keys})["'])\b?[^>]*>).*?(</[^>]+>)"#
        ))?;
        let mut patterns = vec![];
        for (enabled, pattern) in [
            (config.phone, r"\b(?:86[- ]?)?1[3-9][0-9]{9}\b"),
            (config.email, r"(?i)[\w.+-]+@[\w.-]+\.[a-z]{2,}"),
            (config.id_card, r"\b(?:[0-9]{17}[0-9Xx]|[0-9]{15})\b"),
            (
                config.bank_card,
                r"\b(?:[0-9]{13,19}|(?:[0-9]{4}[ -]){3}[0-9]{1,7})\b",
            ),
            (
                config.private_ip,
                r"\b(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01])|127\.\d{1,3})(?:\.\d{1,3}){2}\b",
            ),
        ] {
            if enabled {
                patterns.push(Regex::new(pattern)?)
            }
        }
        for pattern in &config.custom_patterns {
            if !pattern.is_empty() {
                patterns.push(Regex::new(pattern)?)
            }
        }
        Ok(Self {
            config,
            key,
            text,
            xml,
            patterns,
        })
    }

    fn clean(&self, text: &str) -> String {
        let safe = sanitize(text);
        if !safe.contains('\x1b') {
            return self.mask_text(&safe);
        }
        let plain = SGR.replace_all(&safe, "");
        let masked = self.mask_text(&plain);
        if plain == masked {
            return safe;
        }
        let styled = self.mask_text(&safe);
        if SGR.replace_all(&styled, "") == masked {
            styled
        } else {
            masked
        }
    }

    fn mask_text(&self, plain: &str) -> String {
        static COOKIE: LazyLock<Regex> =
            LazyLock::new(|| Regex::new(r"(?i)\b((?:set-)?cookie:[ \t]*)[^\r\n]+").unwrap());
        static BEARER: LazyLock<Regex> =
            LazyLock::new(|| Regex::new(r"(?i)\b(Bearer|Basic)[ \t]+\S+").unwrap());
        static AUTHORIZATION: LazyLock<Regex> =
            LazyLock::new(|| Regex::new(r"(?i)\b(authorization[ \t]*:[ \t]*)[^\r\n]+").unwrap());
        let plain = AUTHORIZATION.replace_all(plain, "$1••••");
        let masked = self.xml.replace_all(&plain, "$1••••$2");
        let masked = COOKIE.replace_all(&masked, "$1••••");
        let masked = self.text.replace_all(&masked, "$1••••");
        let mut masked = BEARER.replace_all(&masked, "$1 ••••").into_owned();
        for pattern in &self.patterns {
            masked = pattern.replace_all(&masked, MASK).into_owned();
        }
        masked
    }

    fn redact(&self, value: &mut Value, raw: bool, data: bool) -> bool {
        self.redact_value(value, raw, data, false, 0)
    }

    fn redact_value(
        &self,
        value: &mut Value,
        raw: bool,
        data: bool,
        raw_list: bool,
        depth: usize,
    ) -> bool {
        let mut mutated = false;
        match value {
            Value::Object(fields) => {
                if let Some(raw) = fields.get("raw").and_then(Value::as_str)
                    && let Some(values) = fields.get("fields").and_then(Value::as_object)
                {
                    let plain = CSI.replace_all(raw, "");
                    let cookie =
                        plain.contains(':') && plain.to_ascii_lowercase().contains("cookie:");
                    let protected: Vec<_> = self
                        .text
                        .captures_iter(&plain)
                        .map(|capture| {
                            &plain[capture.get(1).unwrap().end()..capture.get(0).unwrap().end()]
                        })
                        .collect();
                    let aliases: std::collections::HashSet<_> = values
                        .iter()
                        .filter_map(|(key, value)| {
                            let text = value.as_str()?;
                            (!text.is_empty()
                                && (self.key.is_match(key)
                                    || cookie
                                        && plain.lines().any(|line| {
                                            line.to_ascii_lowercase().contains("cookie:")
                                                && line.contains(text)
                                        })
                                    || protected.iter().any(|part| {
                                        part.trim_matches(['\'', '"']) == text
                                            || (part.starts_with('[') && part.contains(text))
                                            || (part.starts_with("Bearer ") && part.ends_with(text))
                                    })))
                            .then(|| text.to_owned())
                        })
                        .collect();
                    if !aliases.is_empty() {
                        let columns = if protected.is_empty()
                            && !plain.trim_start().starts_with(['{', '[', '<'])
                        {
                            mask_columns(&plain, &aliases)
                        } else {
                            None
                        };
                        let plain = plain.into_owned();
                        for item in fields.values_mut() {
                            if let Value::String(text) = item
                                && columns.is_some()
                                && strip_ansi(text) == plain
                                && let Some(masked) = &columns
                            {
                                mutated |= text != masked;
                                *text = masked.clone();
                            }
                            if let Value::String(text) = item
                                && aliases.contains(text)
                            {
                                mutated |= text != MASK;
                                *text = MASK.into();
                            }
                        }
                        for item in fields["fields"].as_object_mut().unwrap().values_mut() {
                            if let Value::String(text) = item
                                && aliases.contains(text)
                            {
                                mutated |= text != MASK;
                                *text = MASK.into();
                            }
                        }
                    }
                }
                if raw_list {
                    fields.remove("fields");
                    fields.remove("message");
                }
                let mut changed = false;
                for (key, item) in fields.iter_mut() {
                    if self.key.is_match(key)
                        && (data
                            || item.is_string()
                            || !self
                                .config
                                .custom_keys
                                .iter()
                                .any(|name| key.eq_ignore_ascii_case(name)))
                    {
                        mutated |= item.as_str() != Some(MASK);
                        *item = Value::String(MASK.into());
                        continue;
                    }
                    if key == "raw" {
                        changed = self.redact_value(item, true, data, false, depth);
                        mutated |= changed;
                    } else {
                        mutated |=
                            self.redact_value(item, false, data || key == "fields", false, depth);
                    }
                }
                if changed {
                    fields.remove("marks");
                }
            }
            Value::Array(items) => {
                for item in items {
                    mutated |= self.redact_value(item, false, data, false, depth);
                }
            }
            Value::String(text) => {
                let payload = if depth >= 4 || !text.trim_end().ends_with(['}', ']']) {
                    None
                } else if text.trim_start().starts_with(['{', '[']) && (raw || data) {
                    serde_json::from_str::<Value>(text)
                        .ok()
                        .map(|body| ("", body))
                } else if raw || (!data && text.contains("\\\"")) {
                    crate::parse::payload(text)
                } else {
                    None
                };
                if let Some((header, mut document)) = payload
                    && (header.is_empty()
                        || (!self.text.is_match(&format!("{header}{{}}"))
                            && self.patterns.iter().all(|pattern| !pattern.is_match(text))))
                {
                    let safe = self.clean(header);
                    if self.redact_value(&mut document, false, true, false, depth + 1)
                        || safe != header
                    {
                        mutated = true;
                        *text = format!("{safe}{document}")
                    }
                } else if !self.patterns.is_empty()
                    || !text.is_ascii()
                    || text.as_bytes().iter().any(u8::is_ascii_control)
                    || memchr::memchr3(b':', b'=', b'<', text.as_bytes()).is_some()
                    || (text.contains(' ')
                        && memchr::memchr2(b'B', b'b', text.as_bytes()).is_some())
                {
                    let clean = self.clean(text);
                    mutated = clean != *text;
                    *text = clean;
                }
            }
            _ => {}
        }
        mutated
    }
}
fn mask_columns(raw: &str, aliases: &std::collections::HashSet<String>) -> Option<String> {
    for delimiter in *b"\t," {
        if !raw.as_bytes().contains(&delimiter) {
            continue;
        }
        let mut reader = csv::ReaderBuilder::new()
            .delimiter(delimiter)
            .has_headers(false)
            .from_reader(raw.as_bytes());
        let row = reader.records().next()?.ok()?;
        if !row.iter().any(|value| aliases.contains(value.trim())) {
            continue;
        }
        let mut writer = csv::WriterBuilder::new()
            .delimiter(delimiter)
            .from_writer(Vec::new());
        writer
            .write_record(row.iter().map(|value| {
                if aliases.contains(value.trim()) {
                    MASK
                } else {
                    value
                }
            }))
            .ok()?;
        return String::from_utf8(writer.into_inner().ok()?)
            .ok()
            .map(|value| value.trim_end_matches('\n').to_owned());
    }
    None
}

pub fn masked(mut value: Value) -> Value {
    POLICY
        .read()
        .unwrap()
        .local
        .redact(&mut value, false, false);
    value
}

pub(crate) fn mask_raw_row(row: &mut Value) {
    let policy = POLICY.read().unwrap().local.clone();
    if policy.config.mask_reading {
        policy.redact_value(row, false, false, true, 0);
    } else {
        row.as_object_mut().unwrap().remove("message");
        row.as_object_mut().unwrap().remove("fields");
        sanitize_value(row);
    }
    row["fields"] = serde_json::json!({});
}

pub(crate) fn mask_rows(rows: &mut [Value]) {
    let policy = POLICY.read().unwrap().local.clone();
    if rows.len() < 32 {
        for row in rows {
            policy.redact(row, false, false);
        }
        return;
    }
    rows.par_iter_mut().with_min_len(16).for_each(|row| {
        policy.redact(row, false, false);
    });
}

#[test]
fn fast_strings_match_full_cleaning() {
    for config in [
        PrivacyConfig::default(),
        PrivacyConfig {
            custom_patterns: vec!["request".into()],
            ..Default::default()
        },
    ] {
        let policy = Policy::compile(config).unwrap();
        for text in [
            "request 123",
            "abc\u{7f}",
            "中文\u{85}",
            "BEARER xyz",
            "Basic\tabc",
            "cookie: abc",
            "Authorization: secret",
            "<token>abc</token>",
            "password=secret",
            "\x1b[31msecret=abc\x1b[0m",
        ] {
            let mut value = serde_json::json!(text);
            policy.redact(&mut value, false, false);
            assert_eq!(value, policy.clean(text));
        }
    }
}
fn public_with(mut value: Value, policy: &Policy) -> Value {
    fn plain(value: &mut Value) {
        match value {
            Value::Array(items) => items.iter_mut().for_each(plain),
            Value::Object(fields) => fields.values_mut().for_each(plain),
            Value::String(text) => *text = strip_ansi(text),
            _ => {}
        }
    }
    plain(&mut value);
    policy.redact(&mut value, false, false);
    value
}
pub(crate) fn public(value: Value) -> Value {
    public_with(value, &POLICY.read().unwrap().local)
}
pub(crate) fn public_strict(value: Value) -> Value {
    public_with(value, &POLICY.read().unwrap().strict)
}
pub(crate) fn sensitive(field: &str) -> bool {
    POLICY.read().unwrap().local.key.is_match(field)
}
pub(crate) fn display_strict(field: &str, text: &str) -> String {
    let policy = &POLICY.read().unwrap().strict;
    if policy.key.is_match(field) {
        MASK.into()
    } else {
        policy.clean(&strip_ansi(text))
    }
}
pub(crate) fn display(field: &str, text: &str) -> String {
    if sensitive(field) {
        MASK.into()
    } else {
        clean(&strip_ansi(text))
    }
}
