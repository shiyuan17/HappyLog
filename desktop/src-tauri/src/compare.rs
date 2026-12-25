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
    pub left_instance: Option<crate::incident::Instance>,
    pub right_instance: Option<crate::incident::Instance>,
}

#[derive(Default)]
struct Measure {
    count: usize,
    ms: f64,
    valid: usize,
    row: Value,
}
#[derive(Default)]
struct Side {
    total: usize,
    counts: crate::incident::Counts,
    invalid: usize,
    trace: Value,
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
        let fault = self.counts.add(event);
        if let Some(status) = status
            && (fault || self.status.is_empty())
        {
            self.status = status.clone()
        }
        if let Some(time) = event.order {
            self.times.push(time)
        }
        if event.ms.is_none()
            && [
                "duration_ms",
                "durationMs",
                "http.duration_ms",
                "took",
                "cost",
                "duration",
                "elapsed",
                "properties.elapsedmilliseconds",
                "properties.elapsed",
                "request_time",
                "Query_time",
            ]
            .iter()
            .any(|key| {
                event
                    .fields
                    .get(*key)
                    .is_some_and(|value| !value.trim().is_empty())
            })
        {
            self.invalid += 1;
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
            if let Some(duration) = event.ms {
                item.ms += duration;
                item.valid += 1;
            }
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
            json!({"total":self.total,"errors":self.counts.errors,"error_rate":(self.total>0).then(||self.counts.errors as f64/self.total as f64),
            "http":self.counts.http(),"valid":self.durations.len(),"missing":self.total-self.durations.len()-self.invalid,"invalid":self.invalid,
            "request_ms":self.trace["request_ms"],"coverage_ms":self.trace["coverage_ms"],"instances":self.trace["instances"],"active_instance":self.trace["active_instance"],"coverage":self.trace["coverage"],
            "total_ms":(!self.durations.is_empty()).then_some(sum),"avg_ms":(!self.durations.is_empty()).then(||sum/self.durations.len() as f64),"p50_ms":percentile(&self.durations,50),"p95_ms":percentile(&self.durations,95),"p99_ms":percentile(&self.durations,99),"max_ms":self.durations.last(),"status":self.status,"first_stamp":first,"last_stamp":last}),
            json!({"bins":bins.as_slice(),"width":width,"events":self.preview}),
        )
    }
}
impl Library {
    pub fn compare_logs(&self, request: CompareRequest) -> Result<Value> {
        Self::compare_sources(&self.sources, request, || false)
    }
    pub fn comparison(
        &self,
        request: CompareRequest,
    ) -> impl FnOnce(
        &std::sync::atomic::AtomicBool,
        &std::sync::atomic::AtomicUsize,
    ) -> Result<Value>
    + Send
    + use<> {
        let sources = self.sources.clone();
        move |cancel, progress| {
            Self::compare_sources(&sources, request, || {
                progress.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                cancel.load(std::sync::atomic::Ordering::Relaxed)
            })
        }
    }
    pub(crate) fn compare_sources(
        sources: &[std::sync::Arc<crate::Source>],
        request: CompareRequest,
        mut stop: impl FnMut() -> bool,
    ) -> Result<Value> {
        let mut sides = [Side::default(), Side::default()];
        let mut traces: [Vec<(usize, std::sync::Arc<Event>)>; 2] = Default::default();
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
        for (slot, source) in sources.iter().enumerate() {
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
                if stop() {
                    return false;
                }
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
                if mode == "traces" {
                    if included.contains(&true) {
                        let event = std::sync::Arc::new(event);
                        for index in 0..2 {
                            if included[index] {
                                traces[index].push((slot, event.clone()));
                            }
                        }
                    }
                    return true;
                }
                for (index, include) in included.into_iter().enumerate() {
                    if include {
                        sides[index].add(&event, index, &mut patterns, &mut stages)
                    }
                }
                true
            })?;
        }
        if stop() {
            return Err("已取消".into());
        }
        if mode == "traces" {
            for (index, option) in [request.left_instance, request.right_instance]
                .into_iter()
                .enumerate()
            {
                let instance = option.unwrap_or(crate::incident::Instance {
                    all: true,
                    ..Default::default()
                });
                let mut nodes = traces[index]
                    .iter()
                    .map(|(slot, event)| {
                        crate::incident::node(&json!(**event), &sources[*slot], &instance)
                    })
                    .collect::<Vec<_>>();
                let (members, mut info) = crate::incident::select(&nodes, &instance)?;
                let mut chosen = vec![];
                for member in members {
                    sides[index].add(&traces[index][member].1, index, &mut patterns, &mut stages);
                    chosen.push(nodes[member].take());
                }
                let analysis = crate::waterfall::profile(chosen);
                info["request_ms"] = analysis["request_ms"].clone();
                info["coverage_ms"] = analysis["trace_elapsed_ms"].clone();
                info["coverage"] = analysis["coverage"].clone();
                sides[index].trace = info;
            }
        }
        let [(left, left_time), (right, right_time)] = sides.map(Side::finish);
        let delta = |key: &str| {
            right[key]
                .as_f64()
                .zip(left[key].as_f64())
                .map(|(after, before)| after - before)
        };
        let mut stages=stages.into_iter().map(|(label,[base,current])|json!({"label":label,"left_ms":(base.valid>0).then_some(base.ms),"right_ms":(current.valid>0).then_some(current.ms),"left_count":base.count,"right_count":current.count,"left_avg":(base.valid>0).then(||base.ms/base.valid as f64),"right_avg":(current.valid>0).then(||current.ms/current.valid as f64),"delta_ms":(base.valid>0&&current.valid>0).then_some(current.ms-base.ms),"left_row":base.row,"right_row":current.row})).collect::<Vec<_>>();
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
            json!({"left":left,"right":right,"deltas":{"total_ms":delta("total_ms"),"request_ms":delta("request_ms"),"coverage_ms":delta("coverage_ms"),"p95_ms":delta("p95_ms"),"error_rate":delta("error_rate")},"stages":stages,"pattern_diff":diff,"timeline":{"left":left_time,"right":right_time}}),
        ))
    }
}
