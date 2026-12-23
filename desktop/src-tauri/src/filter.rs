use crate::{Event, Result};
use regex::Regex;
use std::sync::LazyLock;

pub fn any_value(event: &Event, field: &str, mut matches: impl FnMut(&str) -> bool) -> bool {
    let value = match field {
        "" | "raw" => return matches(&event.raw),
        "level" => &event.level,
        "time" => &event.time,
        "message" => &event.message,
        "service" => &event.service,
        "trace" | "trace_id" => &event.trace,
        "duration" | "ms" => return event.ms.is_some_and(|ms| matches(&ms.to_string())),
        _ => {
            if let Some(value) = event.fields.get(field) {
                return matches(value);
            }
            if field == "method" {
                let method = crate::analysis::request_method(event);
                if !method.is_empty() {
                    return matches(method);
                }
                if let Some(access) = crate::analysis::ACCESS.captures(&event.raw) {
                    return matches(&access[1]);
                }
            }
            let prefix = format!("{field}[");
            return event
                .fields
                .range(prefix.clone()..)
                .take_while(|(name, _)| name.starts_with(&prefix))
                .any(|(name, value)| name.ends_with(']') && matches(value));
        }
    };
    !value.is_empty() && matches(value)
}

type Predicate = Box<dyn Fn(&Event) -> bool + Send + Sync>;

fn number(value: &str) -> Option<f64> {
    for (suffix, scale) in [("ms", 1.), ("us", 0.001), ("ns", 0.000001), ("s", 1000.)] {
        if let Some(digits) = value.strip_suffix(suffix) {
            return Some(digits.parse::<f64>().ok()? * scale);
        }
    }
    value.parse().ok()
}

struct Tokens<'input> {
    items: Vec<&'input str>,
    pos: usize,
}
impl<'input> Tokens<'input> {
    fn error(&self, reason: &str) -> String {
        format!("条件第 {} 项附近 · {reason}", self.pos + 1)
    }
    fn eat(&mut self, expected: &str) -> bool {
        if self
            .items
            .get(self.pos)
            .is_some_and(|word| word.eq_ignore_ascii_case(expected))
        {
            self.pos += 1;
            true
        } else {
            false
        }
    }
    fn require(&mut self, word: &str) -> Result<()> {
        if self.eat(word) {
            Ok(())
        } else {
            Err(self.error(&format!("需要 {word}")))
        }
    }
    fn value(&mut self) -> Result<String> {
        let Some(word) = self.items.get(self.pos) else {
            return Err(self.error("缺少字段或值"));
        };
        let value = if word.starts_with('"') {
            serde_json::from_str(word).map_err(|_| self.error("字符串格式无效"))?
        } else if word.starts_with(['(', ')', ',', '!', '<', '>', '=']) {
            return Err(self.error("需要字段或值"));
        } else {
            word.to_string()
        };
        self.pos += 1;
        Ok(value)
    }
    fn expression(&mut self) -> Result<Predicate> {
        let mut left = self.and()?;
        while self.eat("OR") {
            let right = self.and()?;
            left = Box::new(move |event| left(event) || right(event));
        }
        Ok(left)
    }
    fn and(&mut self) -> Result<Predicate> {
        let mut left = self.atom()?;
        while self.eat("AND") {
            let right = self.atom()?;
            left = Box::new(move |event| left(event) && right(event));
        }
        Ok(left)
    }
    fn atom(&mut self) -> Result<Predicate> {
        if self.eat("NOT") {
            let inner = self.atom()?;
            return Ok(Box::new(move |event| !inner(event)));
        }
        if self.eat("(") {
            let inner = self.expression()?;
            self.require(")")?;
            return Ok(inner);
        }
        let field = self.value()?;
        if self.eat("EXISTS") {
            return Ok(Box::new(move |event| any_value(event, &field, |_| true)));
        }
        if self.eat("MISSING") {
            return Ok(Box::new(move |event| !any_value(event, &field, |_| true)));
        }
        if self.eat("IN") {
            self.require("(")?;
            let mut values = vec![self.value()?];
            while self.eat(",") {
                values.push(self.value()?)
            }
            self.require(")")?;
            return Ok(Box::new(move |event| {
                any_value(event, &field, |value| {
                    values.iter().any(|item| item == value)
                })
            }));
        }
        let op = ["=", "!=", ">", ">=", "<", "<=", "CONTAINS", "PREFIX"]
            .into_iter()
            .find(|op| self.eat(op))
            .ok_or_else(|| self.error("需要比较运算符"))?;
        let operand = self.value()?;
        let numeric = number(&operand);
        let duration = matches!(field.as_str(), "duration" | "ms");
        if (duration || matches!(op, ">" | "<" | ">=" | "<=")) && numeric.is_none() {
            return Err(self.error("需要数值或耗时"));
        }
        Ok(Box::new(move |event| {
            any_value(event, &field, |value| match op {
                "CONTAINS" => value.contains(&operand),
                "PREFIX" => value.starts_with(&operand),
                "=" if !duration => value == operand,
                "!=" if !duration => value != operand,
                _ => number(value)
                    .zip(numeric)
                    .is_some_and(|(actual, expected)| match op {
                        ">" => actual > expected,
                        "<" => actual < expected,
                        ">=" => actual >= expected,
                        "<=" => actual <= expected,
                        "=" => actual == expected,
                        _ => actual != expected,
                    }),
            })
        }))
    }
}

pub fn compile(expression: &str) -> Result<Predicate> {
    static TOKEN: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#""(?:[^"\\]|\\.)*"|!=|>=|<=|[=<>(),]|[^\s"=<>!(),]+|\S"#).unwrap()
    });
    let items: Vec<_> = TOKEN
        .find_iter(expression)
        .take(257)
        .map(|token| token.as_str())
        .collect();
    if items.is_empty() {
        return Ok(Box::new(|_| true));
    }
    if items.len() > 256 {
        return Err("条件过长，请减少条件".into());
    }
    let mut tokens = Tokens { items, pos: 0 };
    let predicate = tokens.expression()?;
    if tokens.pos != tokens.items.len() {
        return Err(tokens.error("需要 AND 或 OR"));
    }
    Ok(predicate)
}
