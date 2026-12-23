use serde_json::{Value, json};
use std::collections::HashMap;

pub fn tree(mut nodes: Vec<Value>) -> Value {
    let size = nodes.len();
    let mut ids = HashMap::<String, Vec<usize>>::new();
    for (index, node) in nodes.iter().enumerate() {
        if let Some(span) = node["span"].as_str() {
            ids.entry(span.into()).or_default().push(index)
        }
    }
    let mut parents = vec![None; size];
    for (index, node) in nodes.iter_mut().enumerate() {
        let matches = node["parent"].as_str().and_then(|name| ids.get(name));
        let count = matches.map_or(0, Vec::len);
        node["parents"] = json!(count);
        node["orphan"] = json!(node["parent"].is_string() && count == 0);
        node["multiple_parents"] = json!(count > 1);
        if let Some(list) = matches.filter(|list| list.len() == 1) {
            parents[index] = Some(list[0])
        }
    }
    let mut visited = vec![None; size];
    for index in 0..size {
        let mut next = Some(index);
        while let Some(current) = next {
            if let Some(owner) = visited[current] {
                if owner == index {
                    let mut cycle = Some(current);
                    while let Some(member) = cycle {
                        nodes[member]["cycle"] = json!(true);
                        cycle = parents[member];
                        if cycle == Some(current) {
                            break;
                        }
                    }
                    parents[current] = None;
                }
                break;
            }
            visited[current] = Some(index);
            next = parents[current];
        }
    }
    let mut children = vec![vec![]; size + 1];
    for (index, parent) in parents.iter().enumerate() {
        children[parent.unwrap_or(size)].push(index)
    }
    for list in &mut children {
        list.sort_by_key(|&index| nodes[index]["start"].as_i64().unwrap_or(i64::MAX))
    }
    let mut stack = vec![(size, None, 0usize)];
    let mut tree = vec![];
    while let Some((index, parent_index, depth)) = stack.pop() {
        let list = &children[index];
        let mut next = None;
        if index != size {
            let mut node = nodes[index].clone();
            let interval = |idx: usize| {
                nodes[idx]["start"]
                    .as_i64()
                    .zip(nodes[idx]["finish"].as_i64())
            };
            let (mut covered, mut right) = (0i64, i64::MIN);
            if let Some((start, finish)) = interval(index) {
                for (left, end) in list.iter().filter_map(|&child| interval(child)) {
                    let end = end.min(finish);
                    covered = covered
                        .saturating_add(end.saturating_sub(left.max(start).max(right)).max(0));
                    right = right.max(end);
                }
            }
            let union = covered as f64 / 1000.;
            let skew = parents[index]
                .and_then(interval)
                .zip(interval(index))
                .is_some_and(|((start, end), (left, right))| {
                    start.saturating_sub(left) > 1000 || right.saturating_sub(end) > 1000
                });
            node["clock_skew"] = json!(skew);
            node["child_union_ms"] = json!(union);
            node["self_ms"] = json!((node["ms"].as_f64().unwrap_or_default() - union).max(0.));
            node["parent_index"] = json!(parent_index);
            node["parent_ms"] = json!(parents[index].map(|parent| &nodes[parent]["ms"]));
            node["children_count"] = json!(list.len());
            node["has_children"] = json!(!list.is_empty());
            node["depth"] = json!(depth - 1);
            next = Some(tree.len());
            tree.push(node);
            if tree.len() == 2000 {
                break;
            }
        }
        stack.extend(list.iter().rev().map(|&child| (child, next, depth + 1)));
    }
    crate::privacy::public(json!(tree))
}
