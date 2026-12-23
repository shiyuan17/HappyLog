use regex::Regex;
use serde_json::Value;
use std::sync::LazyLock;

const MASK: &str = "••••";
static KEY: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
    r"(?i)(?:^|[.\[_-])(?:password|passwd|pwd|secret|client[_-]?secret|(?:access|auth|refresh|id)?[_-]?token|api[_-]?key|(?:set-)?cookie|authorization|params?|parameters?|bindings?|binds?)(?:$|[.\[])"
).unwrap()
});
static TEXT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
    r#"(?ix)((?:\b|_)(?:password|passwd|pwd|secret|client[_-]?secret|(?:access|auth|refresh|id)?[_-]?token|api[_-]?key|(?:set-)?cookie|authorization|params?|parameters?|bindings?|binds?)["']?\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'[^']*'|[^\r\n]*)"#
).unwrap()
});
static XML: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
    r#"(?is)(<(?:[\w.-]+:)?(?:password|passwd|pwd|secret|(?:access|refresh)?[_-]?token|api[_-]?key|cookie|authorization|params?|parameters?|bindings?|Data\s+Name=["'](?:password|token|cookie|authorization|params|secret)["'])[^>]*>).*?(</[^>]+>)"#
).unwrap()
});
static BEARER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\b(Bearer|Basic)[ \t]+\S+").unwrap());

fn clean(text: &str) -> String {
    let safe = if text
        .chars()
        .any(|character| character.is_control() && !matches!(character, '\n' | '\r' | '\t'))
    {
        text.chars()
            .map(|character| {
                if character.is_control() && !matches!(character, '\n' | '\r' | '\t') {
                    '�'
                } else {
                    character
                }
            })
            .collect()
    } else {
        text.to_owned()
    };
    let masked = XML.replace_all(&safe, "$1••••$2");
    let masked = TEXT.replace_all(&masked, "$1••••");
    BEARER.replace_all(&masked, "$1 ••••").into_owned()
}

fn redact(value: &mut Value, raw: bool) {
    match value {
        Value::Object(fields) => {
            if let Some(raw) = fields.get("raw").and_then(Value::as_str)
                && let Some(values) = fields.get("fields").and_then(Value::as_object)
            {
                let protected: Vec<_> = TEXT
                    .captures_iter(raw)
                    .map(|capture| {
                        &raw[capture.get(1).unwrap().end()..capture.get(0).unwrap().end()]
                    })
                    .collect();
                let aliases: std::collections::HashSet<_> = values
                    .iter()
                    .filter_map(|(key, value)| {
                        let text = value.as_str()?;
                        (!text.is_empty()
                            && (KEY.is_match(key)
                                || protected.iter().any(|part| part.contains(text))))
                        .then(|| text.to_owned())
                    })
                    .collect();
                if !aliases.is_empty() {
                    for item in fields.values_mut() {
                        if let Value::String(text) = item
                            && aliases.contains(text)
                        {
                            *text = MASK.into();
                        }
                    }
                    for item in fields["fields"].as_object_mut().unwrap().values_mut() {
                        if let Value::String(text) = item
                            && aliases.contains(text)
                        {
                            *text = MASK.into();
                        }
                    }
                }
            }
            let mut changed = false;
            for (key, item) in fields.iter_mut() {
                if KEY.is_match(key) {
                    *item = Value::String(MASK.into());
                    continue;
                }
                if key == "raw" {
                    let before = item.clone();
                    redact(item, true);
                    changed = *item != before
                } else {
                    redact(item, false)
                }
            }
            if changed {
                fields.remove("marks");
            }
        }
        Value::Array(items) => {
            for item in items {
                redact(item, false)
            }
        }
        Value::String(text) => {
            if raw
                && text.trim_start().starts_with(['{', '['])
                && let Ok(mut document) = serde_json::from_str::<Value>(text)
            {
                let before = document.clone();
                redact(&mut document, false);
                if document != before {
                    *text = document.to_string()
                }
            } else {
                *text = clean(text)
            }
        }
        _ => {}
    }
}

pub fn masked(mut value: Value) -> Value {
    redact(&mut value, false);
    value
}
