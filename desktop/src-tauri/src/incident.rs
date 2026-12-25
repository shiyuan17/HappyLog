use crate::{Event, Result, Source, analysis};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap};

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Instance {
    pub anchor: Option<[u64; 2]>,
    pub all: bool,
    pub gap_minutes: Option<u32>,
    pub environments: BTreeMap<u32, String>,
}

pub fn outcome(event: &Event, access: Option<u16>) -> (Option<u16>, bool, bool, bool) {
    let input = |key: &str| event.fields.get(key).map(String::as_str).unwrap_or("");
    outcome_fields(input, access)
}
fn outcome_fields<'a>(
    input: impl Fn(&str) -> &'a str,
    access: Option<u16>,
) -> (Option<u16>, bool, bool, bool) {
    let status = ["status", "status_code", "http.status_code"]
        .iter()
        .find_map(|key| input(key).parse::<u16>().ok())
        .or(access)
        .filter(|code| (100..600).contains(code));
    let result = if input("result").is_empty() {
        input("outcome")
    } else {
        input("result")
    };
    let timeout = matches!(status, Some(408 | 504))
        || result.eq_ignore_ascii_case("timeout")
        || input("timeout") == "true";
    let failed = timeout
        || status.is_some_and(|code| code >= 500)
        || ["failure", "failed", "error"]
            .iter()
            .any(|word| result.eq_ignore_ascii_case(word))
        || input("success") == "false";
    (
        status,
        timeout,
        failed,
        failed
            || status.is_some()
            || result.eq_ignore_ascii_case("success")
            || input("success") == "true",
    )
}
pub(crate) fn outcome_code<'a>(
    level: &str,
    raw: &str,
    get: impl Fn(&str) -> Option<&'a str>,
) -> u8 {
    let method = [
        "method",
        "http.method",
        "http.request.method",
        "request.method",
        "request_method",
        "requestMethod",
        "Properties.Method",
    ]
    .iter()
    .find_map(|key| get(key))
    .unwrap_or_default();
    let access = if method.is_empty() && raw.contains(" HTTP/") {
        analysis::ACCESS
            .captures(raw)
            .and_then(|found| found[3].parse().ok())
    } else {
        None
    };
    let (status, timeout, failed, known) =
        outcome_fields(|key| get(key).unwrap_or_default(), access);
    let http = access.is_some()
        || !method.is_empty()
        || get("kind") == Some("http")
        || [
            "path",
            "url",
            "route",
            "http.target",
            "http.route",
            "Properties.Route",
        ]
        .iter()
        .any(|key| get(key).is_some_and(|value| !value.is_empty()));
    let fault = matches!(level, "ERROR" | "FATAL") || matches!(status, Some(400..=599));
    (u8::from(fault) << 6)
        | if http {
            1 | (u8::from(known) << 1)
                | (u8::from(failed) << 2)
                | (u8::from(timeout) << 3)
                | (u8::from(matches!(status, Some(400..=499))) << 4)
                | (u8::from(matches!(status, Some(500..=599))) << 5)
        } else {
            0
        }
}
#[derive(Default, Clone)]
pub struct Counts {
    total: usize,
    known: usize,
    failed: usize,
    client: usize,
    server: usize,
    timeouts: usize,
    pub errors: usize,
}
impl Counts {
    pub fn add(&mut self, event: &Event) -> bool {
        self.add_code(outcome_code(&event.level, &event.raw, |key| {
            event.fields.get(key).map(String::as_str)
        }))
    }
    pub(crate) fn add_code(&mut self, code: u8) -> bool {
        self.total += (code & 1) as usize;
        self.known += ((code >> 1) & 1) as usize;
        self.failed += ((code >> 2) & 1) as usize;
        self.timeouts += ((code >> 3) & 1) as usize;
        self.client += ((code >> 4) & 1) as usize;
        self.server += ((code >> 5) & 1) as usize;
        self.errors += ((code >> 6) & 1) as usize;
        code & 64 != 0
    }
    pub fn merge(&mut self, other: &Self) {
        self.total += other.total;
        self.known += other.known;
        self.failed += other.failed;
        self.client += other.client;
        self.server += other.server;
        self.timeouts += other.timeouts;
        self.errors += other.errors;
    }
    pub fn http(&self) -> Value {
        json!({"total":self.total,"known":self.known,"failed":self.failed,"client":self.client,"server":self.server,"timeouts":self.timeouts,"unknown":self.total-self.known,"rate":(self.known>0).then(||self.failed as f64/self.known as f64)})
    }
}

pub fn node(row: &Value, source: &Source, instance: &Instance) -> Value {
    let field = |keys: &[&str]| {
        keys.iter().find_map(|key| {
            row["fields"][*key]
                .as_str()
                .filter(|value| !value.is_empty())
        })
    };
    let end = row["stamp"].as_i64();
    let ms = row["ms"].as_f64();
    let start = row["time"].as_str().and_then(|finish| {
        [
            "start",
            "start_time",
            "startTime",
            "started_at",
            "startedAt",
            "begin",
            "begin_time",
            "beginTime",
            "timestamp.start",
            "event.start",
        ]
        .iter()
        .find_map(|key| source.parser.trace_start(field(&[key])?, finish))
    });
    let calculated = end
        .zip(ms)
        .map(|(stamp, duration)| stamp.saturating_sub((duration * 1000.).round() as i64));
    let env = instance
        .environments
        .get(&source.id)
        .map(String::as_str)
        .filter(|name| !name.is_empty())
        .or_else(|| field(&["environment", "env", "deployment.environment"]));
    json!({"id":row["id"],"line":row["line"],"span":field(&["span","spanId","span_id"]),"parent":field(&["parent","parentSpanId","parent_span_id"]),"service":row["service"],"level":row["level"],"message":row["message"],"kind":row["fields"]["kind"],"ms":ms,"start":start.or(calculated),"start_inferred":start.is_none()&&calculated.is_some(),"stamp":end,"finish":end,"environment":env})
}

fn position(node: &Value) -> [u64; 2] {
    [node["id"].as_u64().unwrap(), node["line"].as_u64().unwrap()]
}

pub fn select(nodes: &[Value], instance: &Instance) -> Result<(Vec<usize>, Value)> {
    let gap = i64::from(instance.gap_minutes.unwrap_or(30).clamp(1, 1440)) * 60_000_000;
    let mut groups: Vec<Vec<usize>> = vec![];
    let mut uncertain = vec![];
    let mut envs = BTreeMap::<&str, Vec<usize>>::new();
    for (index, node) in nodes.iter().enumerate() {
        envs.entry(node["environment"].as_str().unwrap_or(""))
            .or_default()
            .push(index)
    }
    for (_, mut items) in envs {
        items.sort_by_key(|index| nodes[*index]["stamp"].as_i64().unwrap_or(i64::MAX));
        let mut ids = HashMap::<&str, Vec<usize>>::new();
        for &index in &items {
            if let Some(span) = nodes[index]["span"].as_str() {
                ids.entry(span).or_default().push(index)
            }
        }
        let mut edges = HashMap::<usize, Vec<usize>>::new();
        let mut ambiguous = std::collections::HashSet::new();
        for &index in &items {
            let Some(parent) = nodes[index]["parent"].as_str() else {
                continue;
            };
            let Some(owners) = ids.get(parent) else {
                ambiguous.insert(index);
                continue;
            };
            let owner = if owners.len() == 1 {
                Some(owners[0])
            } else {
                let mut matches = owners.iter().copied().filter(|owner| {
                    nodes[*owner]["start"]
                        .as_i64()
                        .zip(nodes[*owner]["finish"].as_i64())
                        .zip(nodes[index]["stamp"].as_i64())
                        .is_some_and(|((start, end), stamp)| start <= stamp && stamp <= end)
                });
                matches.next().filter(|_| matches.next().is_none())
            };
            if let Some(owner) = owner {
                edges.entry(index).or_default().push(owner);
                edges.entry(owner).or_default().push(index)
            } else {
                ambiguous.insert(index);
            }
        }
        let mut seen = std::collections::HashSet::new();
        let mut roots = vec![];
        let mut loose = vec![];
        for &index in &items {
            if !seen.insert(index) {
                continue;
            }
            if !edges.contains_key(&index)
                && !ambiguous.contains(&index)
                && !(nodes[index]["span"].is_string() && nodes[index]["ms"].is_number())
            {
                loose.push(index);
                continue;
            }
            let mut group = vec![index];
            let mut cursor = 0;
            while cursor < group.len() {
                for &neighbor in edges.get(&group[cursor]).into_iter().flatten() {
                    if seen.insert(neighbor) {
                        group.push(neighbor)
                    }
                }
                cursor += 1;
            }
            let unclear = group.iter().any(|item| ambiguous.contains(item))
                || !group.iter().any(|item| nodes[*item]["parent"].is_null());
            if !unclear {
                roots.push(groups.len())
            }
            groups.push(group);
            uncertain.push(unclear);
        }
        let mut previous = None::<i64>;
        let mut last = None;
        for index in loose {
            let stamp = nodes[index]["stamp"].as_i64();
            let matches = roots
                .iter()
                .copied()
                .filter(|group| {
                    stamp.is_some_and(|time| {
                        groups[*group].iter().any(|item| {
                            let node = &nodes[*item];
                            node["stamp"].as_i64().is_some_and(|finish| {
                                time >= node["start"].as_i64().unwrap_or(finish).saturating_sub(gap)
                                    && time <= finish.saturating_add(gap)
                            })
                        })
                    })
                })
                .take(2)
                .collect::<Vec<_>>();
            let target = if matches.len() == 1 {
                matches[0]
            } else if let Some(target) = last
                && matches.is_empty()
                && previous
                    .zip(stamp)
                    .is_some_and(|(left, right)| right.saturating_sub(left) <= gap)
            {
                target
            } else {
                groups.push(vec![]);
                uncertain.push(matches.len() > 1 || stamp.is_none());
                groups.len() - 1
            };
            groups[target].push(index);
            previous = stamp;
            last = matches.is_empty().then_some(target);
        }
    }
    let mut chosen = None;
    let mut candidates = vec![];
    for (number, group) in groups.iter_mut().enumerate() {
        group.sort_unstable();
        let first = &nodes[group[0]];
        if instance
            .anchor
            .is_some_and(|anchor| group.iter().any(|item| position(&nodes[*item]) == anchor))
        {
            chosen = Some(number)
        }
        candidates.push(json!({"anchor":position(first),"count":group.len(),"stamp":first["stamp"],"environment":first["environment"],"uncertain":uncertain[number]}))
    }
    if instance.anchor.is_some() && chosen.is_none() && !instance.all {
        return Err("请求锚点已失效，请重新选择记录".into());
    }
    let active = if instance.all {
        None
    } else {
        chosen.or_else(|| (!groups.is_empty()).then_some(0))
    };
    let selected = active
        .map(|index| std::mem::take(&mut groups[index]))
        .unwrap_or_else(|| (0..nodes.len()).collect());
    Ok((
        selected,
        json!({"instances":candidates,"active_instance":active}),
    ))
}
