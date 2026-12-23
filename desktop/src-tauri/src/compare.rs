use crate::{Event, Library, Result, clusters, metrics::percentile, privacy};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct CompareRequest {
    pub mode: String,
    pub ids: Vec<u32>,
    pub left_ids: Vec<u32>,
    pub right_ids: Vec<u32>,
    pub left_range: [i64; 2],
    pub right_range: [i64; 2],
    pub left_trace: String,
    pub right_trace: String,
}

#[derive(Default)]
struct Measure {
    count: usize,
    ms: f64,
    row: Value,
}
#[derive(Default)]
struct Side {
    total: usize,
    errors: usize,
    status: String,
    times: Vec<i64>,
    durations: Vec<f64>,
    preview: Vec<Value>,
}
type Alignment = BTreeMap<String, [Measure; 2]>;
impl Side {
    fn add(
        &mut self,
        event: &Event,
        index: usize,
        patterns: &mut Alignment,
        stages: &mut Alignment,
    ) {
        self.total += 1;
        let status = event.fields.get("status");
        let fault = matches!(event.level.as_str(), "ERROR" | "FATAL")
            || status.is_some_and(|code| code.parse::<u32>().is_ok_and(|code| code >= 400));
        self.errors += usize::from(fault);
        if let Some(status) = status
            && (fault || self.status.is_empty())
        {
            self.status = status.clone()
        }
        if let Some(time) = event.order {
            self.times.push(time)
        }
        if let Some(ms) = event.ms {
            self.durations.push(ms)
        }
        let row = json!({"id":event.id,"line":event.line});
        let operation = [
            "operation",
            "operationName",
            "stage",
            "name",
            "route",
            "path",
            "kind",
            "method",
        ]
        .iter()
        .find_map(|key| event.fields.get(*key));
        let label = match operation {
            Some(operation) => format!("{} · {operation}", event.service),
            None if event.service.is_empty() => "其他".into(),
            None => event.service.clone(),
        };
        let pattern = format!(
            "{} · {}",
            event.service,
            clusters::normalized(event, true).0
        );
        for item in [
            &mut stages.entry(label).or_default()[index],
            &mut patterns.entry(pattern).or_default()[index],
        ] {
            item.count += 1;
            item.ms += event.ms.unwrap_or_default();
            if item.row.is_null() {
                item.row = row.clone()
            }
        }
        if self.preview.len() < 200 {
            self.preview.push(json!({"id":event.id,"line":event.line,"stamp":event.order,"level":event.level,"service":event.service,"message":event.message,"ms":event.ms}))
        }
    }
    fn finish(mut self) -> (Value, Value) {
        self.durations.sort_unstable_by(f64::total_cmp);
        let sum = self.durations.iter().sum::<f64>();
        let first = self.times.iter().min().copied();
        let last = self.times.iter().max().copied();
        let origin = first.unwrap_or_default();
        let width = last.unwrap_or_default().saturating_sub(origin) / 40 + 1;
        let mut bins = [0usize; 40];
        for time in self.times {
            bins[(time.saturating_sub(origin) / width) as usize] += 1;
        }
        for event in &mut self.preview {
            event["rel_ms"] = json!(
                event["stamp"]
                    .as_i64()
                    .map(|time| time.saturating_sub(origin) as f64 / 1000.)
            );
        }
        self.preview
            .sort_by_key(|event| event["stamp"].as_i64().unwrap_or(i64::MAX));
        (
            json!({"total":self.total,"errors":self.errors,"error_rate":self.errors as f64/self.total.max(1) as f64,
            "total_ms":sum,"avg_ms":sum/self.durations.len().max(1) as f64,"p50_ms":percentile(&self.durations,50),"p95_ms":percentile(&self.durations,95),"p99_ms":percentile(&self.durations,99),"max_ms":self.durations.last(),"status":self.status,"first_stamp":first,"last_stamp":last}),
            json!({"bins":bins.as_slice(),"width":width,"events":self.preview}),
        )
    }
}
impl Library {
    pub fn compare_logs(&self, request: CompareRequest) -> Result<Value> {
        let mut sides = [Side::default(), Side::default()];
        let mut patterns = Alignment::new();
        let mut stages = Alignment::new();
        let mode = request.mode.as_str();
        let valid = match mode {
            "sources" => !request.left_ids.is_empty() && !request.right_ids.is_empty(),
            "ranges" => [request.left_range, request.right_range]
                .iter()
                .all(|range| range[0] < range[1]),
            "traces" => !request.left_trace.is_empty() && !request.right_trace.is_empty(),
            _ => false,
        };
        if !valid {
            return Err("请完整选择两个对比范围".into());
        }
        for source in &self.sources {
            let selected = [
                request.left_ids.contains(&source.id),
                request.right_ids.contains(&source.id),
            ];
            if if mode == "sources" {
                !selected.contains(&true)
            } else {
                !request.ids.is_empty() && !request.ids.contains(&source.id)
            } {
                continue;
            }
            source.walk(source.first(), false, |mark, end, raw, bad| {
                let event = source.parse(mark, end, &crate::strip_ansi(raw), bad);
                let included = match mode {
                    "ranges" => [request.left_range, request.right_range].map(|[from, to]| {
                        event.order.is_some_and(|time| from <= time && time < to)
                    }),
                    "traces" => [
                        event.trace == request.left_trace,
                        event.trace == request.right_trace,
                    ],
                    _ => selected,
                };
                for (index, include) in included.into_iter().enumerate() {
                    if include {
                        sides[index].add(&event, index, &mut patterns, &mut stages)
                    }
                }
                true
            })?;
        }
        let [(left, left_time), (right, right_time)] = sides.map(Side::finish);
        let delta = |key: &str| {
            right[key].as_f64().unwrap_or_default() - left[key].as_f64().unwrap_or_default()
        };
        let mut stages=stages.into_iter().map(|(label,[base,current])|json!({"label":label,"left_ms":base.ms,"right_ms":current.ms,"delta_ms":current.ms-base.ms,"left_row":base.row,"right_row":current.row})).collect::<Vec<_>>();
        stages.sort_by(|before, after| {
            after["delta_ms"]
                .as_f64()
                .partial_cmp(&before["delta_ms"].as_f64())
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        if let Some(stage) = stages
            .first_mut()
            .filter(|stage| stage["delta_ms"].as_f64().is_some_and(|value| value > 0.))
        {
            stage["bottleneck"] = json!(true)
        }
        let mut diff=patterns.into_iter().map(|(label,[base,current])|{
            let status=if base.count==0{"new"}else if current.count>=base.count*2{"surge"}else if current.count*2<=base.count{"drop"}else{"same"};
            json!({"label":label,"left":base.count,"right":current.count,"status":status,"left_row":base.row,"right_row":current.row})
        }).collect::<Vec<_>>();
        diff.sort_by_key(|row| {
            (
                match row["status"].as_str() {
                    Some("new" | "surge") => 0,
                    Some("drop") => 1,
                    _ => 2,
                },
                std::cmp::Reverse(
                    row["left"]
                        .as_u64()
                        .unwrap()
                        .abs_diff(row["right"].as_u64().unwrap()),
                ),
            )
        });
        Ok(privacy::public(
            json!({"left":left,"right":right,"deltas":{"total_ms":delta("total_ms"),"p95_ms":delta("p95_ms"),"error_rate":delta("error_rate")},"stages":stages,"pattern_diff":diff,"timeline":{"left":left_time,"right":right_time}}),
        ))
    }
}
