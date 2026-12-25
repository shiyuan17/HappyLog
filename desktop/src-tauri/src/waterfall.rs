use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap};

const MAX_TREE_NODES: usize = 2000;
const CLOCK_TOLERANCE_US: i64 = 1_000;

#[derive(Clone, Copy)]
struct Interval {
    start: i64,
    finish: i64,
}
impl Interval {
    fn ms(self) -> f64 {
        (self.finish.saturating_sub(self.start)) as f64 / 1_000.
    }
}

#[derive(Default)]
struct ServiceStat {
    intervals: Vec<Interval>,
    spans: usize,
    timed: usize,
    events: usize,
    annotations: usize,
    total_ms: f64,
    self_ms: f64,
}

fn union_us(mut intervals: Vec<Interval>) -> i64 {
    intervals.sort_by_key(|interval| (interval.start, interval.finish));
    let mut covered = 0i64;
    let mut cursor = i64::MIN;
    for interval in intervals {
        if interval.finish <= interval.start {
            continue;
        }
        let left = interval.start.max(cursor);
        if interval.finish > left {
            covered = covered.saturating_add(interval.finish.saturating_sub(left));
            cursor = interval.finish;
        }
    }
    covered
}

fn text<'a>(node: &'a Value, key: &str) -> Option<&'a str> {
    node[key].as_str().filter(|value| !value.is_empty())
}

/*
 * A trace contains interval spans, point events and annotations. Only spans
 * contribute to parent/child timing. A reported duration without a start is
 * represented by an inferred start and is labelled rather than silently
 * treated as an observed boundary.
 */
pub fn profile(mut nodes: Vec<Value>) -> Value {
    let input_count = nodes.len();
    let size = nodes.len();
    let mut ids = HashMap::<String, Vec<usize>>::new();
    let mut intervals = vec![None; size];
    let mut kinds = vec!["event"; size];
    let mut quality = BTreeMap::<&'static str, usize>::new();

    for (index, node) in nodes.iter_mut().enumerate() {
        let raw_ms = node["ms"].as_f64();
        let reported = raw_ms.filter(|value| value.is_finite() && *value >= 0.);
        let finish = node["finish"]
            .as_i64()
            .or_else(|| node["stamp"].as_i64())
            .or_else(|| node["end"].as_i64());
        let declared_start = node["start"].as_i64();
        let inferred = node["start_inferred"].as_bool().unwrap_or(false)
            || node["timing_source"].as_str() == Some("inferred");
        let computed_start = finish
            .and_then(|end| reported.map(|ms| end.saturating_sub((ms * 1_000.).round() as i64)));
        let start = declared_start.or(computed_start);
        let kind = text(node, "kind").unwrap_or_default().to_ascii_lowercase();
        let annotation = matches!(
            kind.as_str(),
            "annotation" | "comment" | "note" | "marker" | "event"
        );
        let span = text(node, "span").map(str::to_owned);
        let span_kind = matches!(
            kind.as_str(),
            "http" | "sql" | "rpc" | "span" | "db" | "database" | "grpc"
        );
        let mut issues = Vec::<&'static str>::new();

        if raw_ms.is_some_and(|value| !value.is_finite() || value < 0.) {
            issues.push("invalid_duration");
            *quality.entry("invalid_duration").or_default() += 1;
        }
        if finish.is_none() {
            issues.push("missing_end");
        }
        if reported.is_none() && raw_ms.is_none() && declared_start.zip(finish).is_none() {
            issues.push("missing_duration");
        }
        let interval = if raw_ms.is_some_and(|value| !value.is_finite() || value < 0.) {
            None
        } else {
            start
                .zip(finish)
                .filter(|(left, right)| right >= left)
                .map(|(start, finish)| Interval { start, finish })
        };
        if start.zip(finish).is_some_and(|(left, right)| right < left) {
            issues.push("end_before_start");
            *quality.entry("end_before_start").or_default() += 1;
        }
        if let (Some(reported), Some(interval)) = (reported, interval)
            && finish.is_some()
            && (reported - interval.ms()).abs() > 1.
        {
            issues.push("timing_conflict");
            *quality.entry("timing_conflict").or_default() += 1;
        }
        if interval.is_some() && inferred {
            *quality.entry("inferred_start").or_default() += 1;
            issues.push("inferred_start");
        }

        let record_type = if annotation {
            kinds[index] = "annotation";
            "annotation"
        } else if span.is_some()
            || span_kind
            || raw_ms.is_some()
            || interval.is_some() && reported.is_some()
            || declared_start.zip(finish).is_some()
        {
            kinds[index] = "span";
            "span"
        } else {
            kinds[index] = "event";
            "event"
        };
        if record_type == "span" {
            if issues.contains(&"missing_end") {
                *quality.entry("missing_end").or_default() += 1;
            }
            if issues.contains(&"missing_duration") {
                *quality.entry("missing_duration").or_default() += 1;
            }
            if let Some(span) = span.as_ref() {
                ids.entry(span.clone()).or_default().push(index);
            } else if reported.is_some() {
                issues.push("unidentified_span");
                *quality.entry("unidentified_span").or_default() += 1;
            }
        } else {
            issues.retain(|issue| !matches!(*issue, "missing_end" | "missing_duration"));
        }
        intervals[index] = interval.filter(|_| record_type == "span");
        node["record_type"] = json!(record_type);
        node["duration_source"] = json!(match (reported, interval) {
            (Some(_), Some(_)) => "reported",
            (None, Some(_)) => "interval",
            _ => "missing",
        });
        node["start_source"] = json!(if interval.is_none() {
            "missing"
        } else if inferred {
            "inferred"
        } else {
            "reported"
        });
        node["finish_source"] = json!(if finish.is_some() {
            "reported_timestamp"
        } else {
            "missing"
        });
        node["missing_duration"] = json!(record_type == "span" && interval.is_none());
        node["has_interval"] = json!(interval.is_some());
        if let (Some(end), Some(interval)) = (finish, interval) {
            node["start"] = json!(interval.start);
            node["finish"] = json!(end);
            node["ms"] = json!(interval.ms());
        }
        node["issues"] = json!(issues);
    }

    let mut duplicate_spans = 0usize;
    for list in ids.values() {
        if list.len() > 1 {
            duplicate_spans += 1;
            for index in list {
                nodes[*index]["duplicate_span"] = json!(true);
                if let Some(issues) = nodes[*index]["issues"].as_array_mut() {
                    issues.push(json!("duplicate_span"));
                }
            }
        }
    }
    quality.insert("duplicate_span", duplicate_spans);

    let mut parents = vec![None; size];
    for index in 0..size {
        if kinds[index] != "span" {
            nodes[index]["parents"] = json!(0);
            continue;
        }
        let matches = text(&nodes[index], "parent").and_then(|parent| ids.get(parent));
        let count = matches.map_or(0, Vec::len);
        nodes[index]["parents"] = json!(count);
        let orphan = text(&nodes[index], "parent").is_some() && count == 0;
        nodes[index]["orphan"] = json!(orphan);
        nodes[index]["multiple_parents"] = json!(count > 1);
        if orphan {
            *quality.entry("orphan").or_default() += 1;
        }
        if count > 1 {
            *quality.entry("ambiguous_parent").or_default() += 1;
        }
        if let Some(list) = matches.filter(|list| list.len() == 1) {
            parents[index] = Some(list[0]);
        }
    }

    // Find every cycle, not only one cycle per connected component.
    let mut cycles = vec![false; size];
    for index in 0..size {
        let mut path = Vec::new();
        let mut current = Some(index);
        while let Some(member) = current {
            if let Some(position) = path.iter().position(|item| *item == member) {
                for item in &path[position..] {
                    cycles[*item] = true;
                }
                break;
            }
            if cycles[member] {
                break;
            }
            path.push(member);
            current = parents[member];
        }
    }
    for index in 0..size {
        if cycles[index] {
            nodes[index]["cycle"] = json!(true);
            parents[index] = None;
        }
    }
    quality.insert("cycle", cycles.iter().filter(|item| **item).count());

    let mut children = vec![Vec::<usize>::new(); size + 1];
    for (index, parent) in parents.iter().enumerate() {
        children[parent.unwrap_or(size)].push(index);
    }
    let sort_start = |index: usize| {
        intervals[index]
            .map(|interval| interval.start)
            .unwrap_or_else(|| nodes[index]["stamp"].as_i64().unwrap_or(i64::MAX))
    };
    for list in &mut children {
        list.sort_by_key(|index| (sort_start(*index), *index));
    }

    let mut skew_nodes = 0usize;
    let mut timed_children = 0usize;
    let mut untimed_children = 0usize;
    for index in 0..size {
        let Some(parent) = parents[index] else {
            continue;
        };
        if let (Some(child), Some(owner)) = (intervals[index], intervals[parent]) {
            let start_skew = owner.start.saturating_sub(child.start).max(0);
            let finish_skew = child.finish.saturating_sub(owner.finish).max(0);
            let skew = start_skew > CLOCK_TOLERANCE_US || finish_skew > CLOCK_TOLERANCE_US;
            nodes[index]["clock_skew"] = json!(skew);
            nodes[index]["clock_skew_start_ms"] = json!(start_skew as f64 / 1_000.);
            nodes[index]["clock_skew_end_ms"] = json!(finish_skew as f64 / 1_000.);
            if skew {
                skew_nodes += 1;
            }
        }
    }
    quality.insert("clock_skew", skew_nodes);

    for index in 0..size {
        let Some(owner) = intervals[index] else {
            nodes[index]["start"] = Value::Null;
            nodes[index]["finish"] = Value::Null;
            nodes[index]["ms"] = Value::Null;
            nodes[index]["child_union_ms"] = json!(0.);
            nodes[index]["self_ms"] = Value::Null;
            nodes[index]["children_count"] = json!(children[index].len());
            nodes[index]["has_children"] = json!(!children[index].is_empty());
            nodes[index]["self_coverage_complete"] = json!(children[index].is_empty());
            continue;
        };
        let list = &children[index];
        timed_children += list
            .iter()
            .filter(|child| intervals[**child].is_some())
            .count();
        untimed_children += list
            .iter()
            .filter(|child| intervals[**child].is_none())
            .count();
        let mut ranges = Vec::with_capacity(list.len());
        for child in list {
            if let Some(child) = intervals[*child] {
                ranges.push(Interval {
                    start: child.start.max(owner.start),
                    finish: child.finish.min(owner.finish),
                });
            }
        }
        let covered = union_us(ranges) as f64 / 1_000.;
        nodes[index]["child_union_ms"] = json!(covered);
        nodes[index]["self_ms"] = json!((owner.ms() - covered).max(0.));
        nodes[index]["self_coverage_complete"] =
            json!(list.iter().all(|child| intervals[*child].is_some()));
        nodes[index]["children_count"] = json!(list.len());
        nodes[index]["has_children"] = json!(!list.is_empty());
    }
    quality.insert("timed_children", timed_children);
    quality.insert("untimed_children", untimed_children);

    let mut flat = Vec::with_capacity(input_count.min(MAX_TREE_NODES));
    let mut stack = children[size]
        .iter()
        .rev()
        .map(|index| (*index, None, 0usize))
        .collect::<Vec<_>>();
    while let Some((index, parent_index, depth)) = stack.pop() {
        if flat.len() == MAX_TREE_NODES {
            break;
        }
        let mut node = nodes[index].clone();
        node["parent_index"] = json!(parent_index);
        node["parent_ms"] =
            json!(parent_index.and_then(|parent: usize| nodes[parent]["ms"].as_f64()));
        node["depth"] = json!(depth);
        flat.push(node);
        stack.extend(
            children[index]
                .iter()
                .rev()
                .map(|child| (*child, Some(index), depth + 1)),
        );
    }
    let truncated = flat.len() < input_count;
    quality.insert("truncated_nodes", input_count.saturating_sub(flat.len()));

    let all_intervals = intervals.iter().flatten().copied().collect::<Vec<_>>();
    let roots = nodes
        .iter()
        .enumerate()
        .filter(|(index, node)| kinds[*index] == "span" && text(node, "parent").is_none())
        .map(|(index, _)| index)
        .collect::<Vec<_>>();
    let request_ms = if roots.len() == 1
        && text(&nodes[roots[0]], "span").is_some()
        && !matches!(
            text(&nodes[roots[0]], "kind"),
            Some("sql" | "database" | "db")
        )
        && !cycles.iter().any(|cycle| *cycle)
        && !quality.contains_key("orphan")
        && !quality.contains_key("ambiguous_parent")
        && !quality.contains_key("timing_conflict")
    {
        intervals[roots[0]].map(|interval| interval.ms())
    } else {
        None
    };
    let has_time = !all_intervals.is_empty();
    let trace_union = union_us(all_intervals);
    let from = intervals
        .iter()
        .flatten()
        .map(|interval| interval.start)
        .min();
    let until = intervals
        .iter()
        .flatten()
        .map(|interval| interval.finish)
        .max();

    let mut services = BTreeMap::<String, ServiceStat>::new();
    for (index, node) in nodes.iter().enumerate() {
        let name = text(node, "service").unwrap_or("未知").to_owned();
        let service = services.entry(name).or_default();
        match kinds[index] {
            "span" => {
                service.spans += 1;
                if let Some(interval) = intervals[index] {
                    service.timed += 1;
                    service.total_ms += interval.ms();
                    service.self_ms += node["self_ms"].as_f64().unwrap_or_default();
                    service.intervals.push(interval);
                }
            }
            "annotation" => service.annotations += 1,
            _ => service.events += 1,
        }
    }
    let mut coverage = services
        .into_iter()
        .map(|(service, mut stat)| {
            let union = union_us(std::mem::take(&mut stat.intervals));
            let union_ms = union as f64 / 1_000.;
            json!({
                "service": service,
                "spans": stat.spans,
                "timed": stat.timed,
                "events": stat.events,
                "annotations": stat.annotations,
                "total_ms": stat.total_ms,
                "self_ms": stat.self_ms,
                "max_ms": union_ms,
                "union_ms": union_ms,
                "coverage_pct": if trace_union > 0 { Some(union as f64 * 100. / trace_union as f64) } else { None },
                "missing_timing": stat.spans.saturating_sub(stat.timed),
            })
        })
        .collect::<Vec<_>>();
    coverage.sort_by(|left, right| {
        right["union_ms"]
            .as_f64()
            .unwrap_or_default()
            .total_cmp(&left["union_ms"].as_f64().unwrap_or_default())
            .then_with(|| left["service"].as_str().cmp(&right["service"].as_str()))
    });

    crate::privacy::public(json!({
        "tree": flat,
        "tree_truncated": truncated,
        "from": from,
        "until": until,
        "trace_elapsed_ms": has_time.then_some(trace_union as f64 / 1_000.),
        "request_ms": request_ms,
        "coverage": coverage,
        "quality": {
            "nodes": input_count,
            "displayed": input_count.saturating_sub(quality["truncated_nodes"]),
            "truncated": truncated,
            "timed": intervals.iter().filter(|interval| interval.is_some()).count(),
            "events": kinds.iter().filter(|kind| **kind == "event").count(),
            "annotations": kinds.iter().filter(|kind| **kind == "annotation").count(),
            "inferred_start": quality.get("inferred_start").copied().unwrap_or_default(),
            "missing_duration": quality.get("missing_duration").copied().unwrap_or_default(),
            "invalid_duration": quality.get("invalid_duration").copied().unwrap_or_default(),
            "missing_end": quality.get("missing_end").copied().unwrap_or_default(),
            "orphan": quality.get("orphan").copied().unwrap_or_default(),
            "ambiguous_parent": quality.get("ambiguous_parent").copied().unwrap_or_default(),
            "duplicate_span": duplicate_spans,
            "cycle": quality.get("cycle").copied().unwrap_or_default(),
            "clock_skew": skew_nodes,
            "unidentified_span": quality.get("unidentified_span").copied().unwrap_or_default(),
            "timing_conflict": quality.get("timing_conflict").copied().unwrap_or_default(),
            "untimed_children": quality.get("untimed_children").copied().unwrap_or_default(),
        },
    }))
}
