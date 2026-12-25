use crate::{Event, Result};
use regex::Regex;
use std::sync::LazyLock;

pub(crate) fn status(event: &Event) -> Option<&String> {
    event
        .fields
        .get("status")
        .or_else(|| event.fields.get("StatusCode"))
}

pub fn any_value(event: &Event, field: &str, mut matches: impl FnMut(&str) -> bool) -> bool {
    let value = match field {
        "" | "raw" => return matches(&event.raw),
        "_origin" => return matches(&event.id.to_string()),
        "level" => &event.level,
        "time" => &event.time,
        "message" => &event.message,
        "service" => &event.service,
        "trace" | "trace_id" => &event.trace,
        "duration" | "ms" => return event.ms.is_some_and(|ms| matches(&ms.to_string())),
        "_http_status" => {
            return event
                .fields
                .get("status")
                .is_some_and(|value| matches(value));
        }
        _ => {
            let exact = if field == "status" {
                status(event)
            } else {
                event.fields.get(field)
            };
            if let Some(value) = exact {
                return matches(value);
            }
            if !matches!(field, "status" | "kind" | "type") {
                let mut candidates = event
                    .fields
                    .iter()
                    .filter(|(name, _)| name.eq_ignore_ascii_case(field));
                if let Some((_, value)) = candidates.next()
                    && candidates.next().is_none()
                {
                    return matches(value);
                }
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

pub(crate) type Predicate = Box<dyn Fn(&Event) -> bool + Send + Sync>;

pub(crate) fn number(value: &str) -> Option<f64> {
    for (suffix, scale) in [("ms", 1.), ("us", 0.001), ("ns", 0.000001), ("s", 1000.)] {
        if let Some(digits) = value.strip_suffix(suffix) {
            return Some(digits.parse::<f64>().ok()? * scale);
        }
    }
    value.parse().ok()
}

pub(crate) enum Expr {
    All,
    And(Box<Self>, Box<Self>),
    Or(Box<Self>, Box<Self>),
    Not(Box<Self>),
    Test(String, Test),
}
pub(crate) enum Test {
    Exists,
    In(Vec<String>),
    Match(Regex),
    Contains(String),
    Folded(String),
    Prefix(String),
    Equal(String, bool),
    Number(&'static str, f64),
}
impl Test {
    pub fn text(&self, value: &str) -> bool {
        match self {
            Self::Exists => true,
            Self::In(values) => values.iter().any(|item| item == value),
            Self::Match(regex) => regex.is_match(value),
            Self::Contains(term) => value.contains(term),
            Self::Folded(term) => value.to_lowercase().contains(term),
            Self::Prefix(term) => value.starts_with(term),
            Self::Equal(term, negate) => (term == value) != *negate,
            Self::Number(..) => number(value).is_some_and(|actual| self.numeric(actual)),
        }
    }
    pub fn numeric(&self, actual: f64) -> bool {
        match *self {
            Self::Exists => true,
            Self::Number(op, expected) => match op {
                ">" => actual > expected,
                "<" => actual < expected,
                ">=" => actual >= expected,
                "<=" => actual <= expected,
                "=" => actual == expected,
                _ => actual != expected,
            },
            _ => self.text(&actual.to_string()),
        }
    }
}
impl Expr {
    pub fn referenced_fields(&self, fields: &mut Vec<String>) {
        match self {
            Self::All => {}
            Self::And(left, right) | Self::Or(left, right) => {
                left.referenced_fields(fields);
                right.referenced_fields(fields);
            }
            Self::Not(inner) => inner.referenced_fields(fields),
            Self::Test(field, _) => {
                if !fields.contains(field) {
                    fields.push(field.clone());
                }
            }
        }
    }
    pub fn eval(&self, test: &impl Fn(&str, &Test) -> bool) -> bool {
        match self {
            Self::All => true,
            Self::And(left, right) => left.eval(test) && right.eval(test),
            Self::Or(left, right) => left.eval(test) || right.eval(test),
            Self::Not(inner) => !inner.eval(test),
            Self::Test(field, op) => test(field, op),
        }
    }
    pub fn supports(&self, allowed: fn(&str) -> bool) -> bool {
        match self {
            Self::All => true,
            Self::And(left, right) | Self::Or(left, right) => {
                left.supports(allowed) && right.supports(allowed)
            }
            Self::Not(inner) => inner.supports(allowed),
            Self::Test(name, _) => allowed(name),
        }
    }
    pub fn compile(self) -> Predicate {
        Box::new(move |event| {
            self.eval(&|field, op| any_value(event, field, |value| op.text(value)))
        })
    }
}
struct Tokens<'input> {
    items: Vec<&'input str>,
    spans: Vec<(usize, usize)>,
    pos: usize,
}
impl<'input> Tokens<'input> {
    fn error(&self, reason: &str) -> SyntaxError {
        let (start, end) = self.spans[self.pos];
        SyntaxError {
            message: reason.into(),
            start,
            end,
        }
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
    fn require(&mut self, word: &str) -> Parsed<()> {
        if self.eat(word) {
            Ok(())
        } else {
            Err(self.error(&format!("需要 {word}")))
        }
    }
    fn value(&mut self) -> Parsed<String> {
        let Some(word) = self.items.get(self.pos) else {
            return Err(self.error("缺少字段或值"));
        };
        let value = if word.starts_with('"') {
            serde_json::from_str(word).map_err(|_| self.error("字符串格式无效"))?
        } else if word.starts_with(['(', ')', ',', '|', '!', '<', '>', '=']) {
            return Err(self.error("需要字段或值"));
        } else {
            word.to_string()
        };
        self.pos += 1;
        Ok(value)
    }
    fn expression(&mut self) -> Parsed<Expr> {
        let mut left = self.and()?;
        while self.eat("OR") {
            let right = self.and()?;
            left = Expr::Or(Box::new(left), Box::new(right));
        }
        Ok(left)
    }
    fn and(&mut self) -> Parsed<Expr> {
        let mut left = self.atom()?;
        while self.eat("AND") {
            let right = self.atom()?;
            left = Expr::And(Box::new(left), Box::new(right));
        }
        Ok(left)
    }
    fn atom(&mut self) -> Parsed<Expr> {
        if self.eat("NOT") {
            let inner = self.atom()?;
            return Ok(Expr::Not(Box::new(inner)));
        }
        if self.eat("(") {
            let inner = self.expression()?;
            self.require(")")?;
            return Ok(inner);
        }
        let field = self.value()?;
        if self.eat("EXISTS") {
            return Ok(Expr::Test(field, Test::Exists));
        }
        if self.eat("MISSING") {
            return Ok(Expr::Not(Box::new(Expr::Test(field, Test::Exists))));
        }
        if self.eat("IN") {
            self.require("(")?;
            let mut values = vec![self.value()?];
            while self.eat(",") {
                values.push(self.value()?)
            }
            self.require(")")?;
            return Ok(Expr::Test(field, Test::In(values)));
        }
        let op = [
            "=",
            "!=",
            ">",
            ">=",
            "<",
            "<=",
            "=~",
            "!~",
            "LIKE",
            "ICONTAINS",
            "CONTAINS",
            "PREFIX",
        ]
        .into_iter()
        .find(|op| self.eat(op))
        .ok_or_else(|| self.error("需要比较运算符"))?;
        let operand_pos = self.pos;
        let operand = self.value()?;
        if matches!(op, "=~" | "!~" | "LIKE") {
            let pattern = if op == "LIKE" {
                format!(
                    "(?s)^{}$",
                    regex::escape(&operand)
                        .replace(r"\*", ".*")
                        .replace(r"\?", ".")
                )
            } else {
                operand
            };
            let regex = Regex::new(&pattern).map_err(|error| {
                self.pos = operand_pos;
                self.error(&format!(
                    "正则表达式无效：{}",
                    error.to_string().lines().last().unwrap_or("语法错误")
                ))
            })?;
            let test = Expr::Test(field, Test::Match(regex));
            return Ok(if op == "!~" {
                Expr::Not(Box::new(test))
            } else {
                test
            });
        }
        let duration = matches!(field.as_str(), "duration" | "ms");
        let test = match op {
            "ICONTAINS" => Test::Folded(operand.to_lowercase()),
            "CONTAINS" => Test::Contains(operand),
            "PREFIX" => Test::Prefix(operand),
            "=" | "!=" if !duration => Test::Equal(operand, op == "!="),
            _ => Test::Number(
                op,
                number(&operand).ok_or_else(|| {
                    self.pos = operand_pos;
                    self.error("需要数值或耗时")
                })?,
            ),
        };
        Ok(Expr::Test(field, test))
    }
}

#[derive(Debug, serde::Serialize)]
pub struct SyntaxError {
    pub message: String,
    pub start: usize,
    pub end: usize,
}
impl std::fmt::Display for SyntaxError {
    fn fmt(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(out, "条件第 {} 个字符 · {}", self.start + 1, self.message)
    }
}
impl std::error::Error for SyntaxError {}
type Parsed<T> = std::result::Result<T, SyntaxError>;

pub(crate) struct Aggregate {
    pub name: String,
    pub field: Option<String>,
    pub label: String,
}
pub(crate) struct Pipeline {
    pub aggregates: Vec<Aggregate>,
    pub groups: Vec<String>,
    pub order: usize,
    pub asc: bool,
}
impl Tokens<'_> {
    fn pipeline(&mut self) -> Parsed<Pipeline> {
        self.require("stats")?;
        let mut aggregates = vec![];
        loop {
            let name = ["count", "sum", "avg", "min", "max", "p50", "p95", "p99"]
                .into_iter()
                .find(|name| self.eat(name))
                .ok_or_else(|| self.error("需要有效的聚合函数"))?;
            self.require("(")?;
            let field = if name == "count" && self.eat(")") {
                None
            } else {
                let field = self.value()?;
                self.require(")")?;
                Some(field)
            };
            let label = if self.eat("as") {
                self.value()?
            } else if let Some(field) = &field {
                format!("{name}({field})")
            } else {
                name.into()
            };
            aggregates.push(Aggregate {
                name: name.into(),
                field,
                label,
            });
            if !self.eat(",") {
                break;
            }
        }
        let mut groups = vec![];
        if self.eat("by") {
            loop {
                groups.push(self.value()?);
                if !self.eat(",") {
                    break;
                }
            }
        }
        let mut order = groups.len();
        let mut asc = false;
        if self.eat("|") {
            self.require("sort")?;
            if self.pos < self.items.len()
                && !["asc", "desc"]
                    .iter()
                    .any(|dir| self.items[self.pos].eq_ignore_ascii_case(dir))
            {
                let pos = self.pos;
                let mut key = self.value()?;
                if self.eat("(") && !self.eat(")") {
                    key = format!("{key}({})", self.value()?);
                    self.require(")")?;
                }
                order = groups
                    .iter()
                    .chain(aggregates.iter().map(|agg| &agg.label))
                    .position(|label| label.eq_ignore_ascii_case(&key))
                    .ok_or_else(|| {
                        self.pos = pos;
                        self.error("排序列不存在")
                    })?;
            }
            asc = self.eat("asc");
            if !asc {
                self.eat("desc");
            }
        }
        Ok(Pipeline {
            aggregates,
            groups,
            order,
            asc,
        })
    }
}

pub(crate) fn parse(expression: &str) -> Parsed<(Expr, Option<Pipeline>)> {
    static TOKEN: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#""(?:[^"\\]|\\.)*"|!=|=~|!~|>=|<=|[=<>(),|]|[^\s"=<>!(),|]+|\S"#).unwrap()
    });
    let mut tokens = Tokens {
        items: vec![],
        spans: vec![],
        pos: 0,
    };
    let (mut offset, mut chars) = (0, 0);
    for token in TOKEN.find_iter(expression) {
        let start = chars + expression[offset..token.start()].chars().count();
        chars = start + token.as_str().chars().count();
        offset = token.end();
        tokens.spans.push((start, chars));
        if tokens.items.len() >= 256 {
            tokens.pos = 256;
            return Err(tokens.error("条件过长，请减少条件"));
        }
        tokens.items.push(token.as_str());
    }
    chars += expression[offset..].chars().count();
    tokens.spans.push((chars, chars));
    let predicate: Expr = if tokens.items.is_empty() || tokens.items[0] == "|" {
        Expr::All
    } else {
        tokens.expression()?
    };
    let pipeline = tokens.eat("|").then(|| tokens.pipeline()).transpose()?;
    if tokens.pos != tokens.items.len() {
        return Err(tokens.error(if pipeline.is_some() {
            "管道阶段或参数无效"
        } else {
            "需要 AND 或 OR 或管道"
        }));
    }
    Ok((predicate, pipeline))
}
pub fn validate(expression: &str) -> Parsed<bool> {
    parse(expression).map(|(_, pipeline)| pipeline.is_some())
}
pub fn compile(expression: &str) -> Result<Predicate> {
    parse(expression)
        .map(|(predicate, _)| predicate.compile())
        .map_err(|error| error.to_string())
}
pub(crate) fn value(event: &Event, field: &str) -> Option<String> {
    let mut first = None;
    any_value(event, field, |value| {
        first = Some(value.to_owned());
        true
    });
    first
}
