use super::{BatchInsert, Fallible};
use crate::{Event, Rule, Source, engine};
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::Path,
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU64, Ordering::Relaxed},
    },
    time::{Duration, Instant},
};

pub struct SqlWriter<'db>(BatchInsert<'db>);

pub fn replay(
    source: &Source,
    lines: &[u64],
    width: usize,
    reuse: bool,
) -> Fallible<(Vec<u8>, [f64; 4])> {
    let start = Instant::now();
    let mut raw_rows = Vec::with_capacity(lines.len());
    source.check()?;
    let mut file = reuse.then(|| File::open(&source.path)).transpose()?;
    for &line in lines {
        let mark = crate::Mark {
            line,
            offset: (line - 1) * width as u64,
        };
        if let Some(reader) = &mut file {
            reader.seek(SeekFrom::Start(mark.offset))?;
            let mut row = vec![0; width];
            reader.read_exact(&mut row)?;
            assert_eq!(row.pop(), Some(b'\n'));
            raw_rows.push((mark, String::from_utf8(row)?));
        } else {
            source.walk(mark, false, |pos, end, raw, bad| {
                assert!(!bad && pos.line == end);
                raw_rows.push((pos, raw.to_owned()));
                false
            })?;
        }
    }
    source.check()?;
    let read = Instant::now();
    let rows = raw_rows
        .into_iter()
        .map(|(mark, raw)| {
            let event = source.parse(mark, mark.line, &raw, false);
            let mut value = json!(event);
            value["matched"] = json!(false);
            value
        })
        .collect::<Vec<_>>();
    assert_eq!(rows.len(), lines.len());
    let page = json!({"rows":rows, "focus":null, "start":0});
    let parsed = Instant::now();
    let page = crate::masked(page);
    let masked = Instant::now();
    let encoded = serde_json::to_vec(&page)?;
    Ok((
        encoded,
        [
            read - start,
            parsed - read,
            masked - parsed,
            masked.elapsed(),
        ]
        .map(|duration| duration.as_secs_f64() * 1000.0),
    ))
}

pub fn register_quantiles(db: &Connection) -> Fallible<()> {
    crate::filter::Pipeline {
        groups: vec!["service".into()],
        aggregates: Vec::new(),
        order: 0,
        asc: false,
    }
    .init(db)?;
    Ok(())
}

impl<'db> SqlWriter<'db> {
    pub fn new(db: &'db Connection) -> Fallible<Self> {
        Ok(Self(BatchInsert::new(db)?))
    }

    pub fn push(&mut self, event: &Event) -> Fallible<()> {
        self.0.push(params![
            0,
            event.line,
            event.offset,
            event.order,
            event.level,
            event.service,
            event.fields.get("status"),
            event.fields.get("kind"),
            event.fields.get("type"),
            false,
            Option::<i64>::None,
            Option::<i64>::None,
            event.end,
            event.trace,
            event.ms
        ])
    }

    pub fn finish(self) -> Fallible<()> {
        self.0.finish()
    }
}

pub fn scan(
    path: &Path,
    parse: bool,
    mut consume: impl FnMut(&Event) -> Fallible<()>,
) -> Fallible<Value> {
    let source = Arc::new(Source::open(0, path.to_owned(), Rule::default())?);
    let cancelled = AtomicBool::new(false);
    let sends = AtomicU64::new(0);
    let between = AtomicU64::new(0);
    let last_block = std::sync::Mutex::new(std::collections::HashMap::new());
    let mut written = Duration::ZERO;
    let mut rows = 0_u64;
    let mut batches = 0_u64;
    let mut prev = None;
    let mut gaps = Duration::ZERO;
    let start = Instant::now();
    engine::ordered(
        std::slice::from_ref(&source),
        &cancelled,
        |block, send| {
            let worker = std::thread::current().id();
            if let Some(previous) = last_block.lock().unwrap().remove(&worker) {
                let gap = Instant::now().duration_since(previous);
                between.fetch_add(gap.as_nanos() as u64, Relaxed);
            }
            let mut batch = Vec::new();
            let mut count = 0_u64;
            let mut emit = |count, rows, error| {
                let sending = Instant::now();
                let result = send((count, rows, error));
                sends.fetch_add(sending.elapsed().as_nanos() as u64, Relaxed);
                result
            };
            let result = source.check().and_then(|()| {
                source.walk_text(
                    block.start,
                    false,
                    block.until.min(source.size()),
                    |mark, end, raw, bad, _| {
                        count += 1;
                        if parse {
                            batch.push(source.parse(mark, end, raw, bad));
                        }
                        if count == 2048 {
                            return emit(
                                std::mem::take(&mut count),
                                std::mem::take(&mut batch),
                                None,
                            );
                        }
                        true
                    },
                )
            });
            if count > 0 || result.is_err() {
                emit(count, batch, result.err());
            }
            last_block.lock().unwrap().insert(worker, Instant::now());
        },
        |(count, events, error)| {
            let active = Instant::now();
            if let Some(end) = prev {
                gaps += active.duration_since(end);
            }
            if let Some(message) = error {
                return Err(message.into());
            }
            for event in &events {
                consume(event)?;
            }
            drop(events);
            rows += count;
            batches += 1;
            let end = Instant::now();
            written += end.duration_since(active);
            prev = Some(end);
            Ok(())
        },
    )?;
    Ok(json!({
        "rows": rows, "batches": batches, "pipeline_ms": start.elapsed().as_secs_f64()*1000.0,
        "consumer_ms": written.as_secs_f64()*1000.0, "inter_batch_gap_ms": gaps.as_secs_f64()*1000.0,
        "send_worker_ms": sends.load(Relaxed) as f64 / 1e6,
        "between_blocks_worker_ms": between.load(Relaxed) as f64 / 1e6
    }))
}
