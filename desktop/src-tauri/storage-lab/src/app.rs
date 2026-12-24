use crate::{Result, Settings, distribution, ms};
use happylog::Library;
use serde_json::{Value, json};
use std::{
    thread,
    time::{Duration, Instant},
};

pub fn replay(settings: &Settings) -> Result<Value> {
    let source = happylog::Source::open(1, settings.input.clone(), happylog::Rule::default())?;
    let mut timings = [[const { Vec::new() }; 5], [const { Vec::new() }; 5]];
    for page in 0..100 {
        let lines = (0..64)
            .map(|index| (page * 64 + index) * 104729 % settings.rows + 1)
            .collect::<Vec<_>>();
        let mut before = None;
        for reuse in [page % 2 == 0, page % 2 != 0] {
            let start = Instant::now();
            let (bytes, stages) =
                happylog::lab::replay(&source, &lines, crate::data::WIDTH as usize, reuse)?;
            let samples = &mut timings[usize::from(reuse)];
            samples[4].push(ms(start));
            for (times, stage) in samples.iter_mut().zip(stages) {
                times.push(stage);
            }
            if let Some(reference) = &before {
                assert_eq!(&bytes, reference);
            } else {
                before = Some(bytes);
            }
        }
    }
    let mut output = json!({"rows": settings.rows});
    for (mode, samples) in ["walk", "reuse"].into_iter().zip(timings) {
        for (key, times) in ["read", "parse_json", "mask", "encode", "total"]
            .into_iter()
            .zip(samples)
        {
            output[mode][key] = distribution(times);
        }
    }
    Ok(output)
}

fn query(library: &mut Library, token: u64, spec: Value) -> Result<Value> {
    library.search(token, serde_json::from_value(spec)?)?;
    let start = Instant::now();
    loop {
        let state = library.poll_query(token)?;
        if let Some(summary) = state.get("summary") {
            assert_eq!(summary["errors"], json!([]));
            return Ok(summary.clone());
        }
        if start.elapsed() > Duration::from_secs(3600) {
            library.cancel_query(token);
            return Err("query exceeded one hour".into());
        }
        thread::sleep(Duration::from_millis(1));
    }
}

fn pages(library: &Library, token: u64, rows: u64) -> Result<Value> {
    let mut times = Vec::new();
    for index in 0..100 {
        let offset = index * (rows - 64) / 99;
        let start = Instant::now();
        let page = library.query_page(token, offset as usize, None)?;
        times.push(ms(start));
        assert_eq!(page["rows"].as_array().unwrap().len(), 64);
        if token == 1 {
            assert_eq!(page["rows"][0]["line"], offset + 1);
        }
    }
    Ok(distribution(times))
}

pub fn run(settings: &Settings) -> Result<Value> {
    let mut library = Library::default();
    let ids = library.add(vec![settings.input.clone()]);
    assert_eq!(ids.len(), 1);
    let start = Instant::now();
    let summary = query(&mut library, 1, json!({"ids":ids}))?;
    assert_eq!(summary["count"], settings.rows);
    let summary_ms = ms(start);
    library.query_page(1, 0, None)?;
    let mut output = json!({"rows":settings.rows, "summary_ms":summary_ms, "ready_ms":ms(start)});
    output["plain_page_ms"] = pages(&library, 1, settings.rows)?;
    let mut filter = Vec::new();
    let mut first = Vec::new();
    for token in 2..102 {
        let start = Instant::now();
        let (include, expected) = if token % 2 == 0 {
            (json!({"level":["ERROR"]}), settings.rows / 100)
        } else {
            (
                json!({"service":["svc1"]}),
                settings.rows / 128 * 64 + (settings.rows % 128).saturating_sub(63),
            )
        };
        let summary = query(&mut library, token, json!({"ids":ids,"include":include}))?;
        filter.push(ms(start));
        assert_eq!(summary["count"], expected);
        let page = Instant::now();
        let result = library.query_page(token, 0, None)?;
        first.push(ms(page));
        assert_eq!(
            result["rows"].as_array().unwrap().len() as u64,
            expected.min(64)
        );
    }
    output["filter_summary_ms"] = distribution(filter);
    output["filter_page_ms"] = distribution(first);
    for token in [102, 103] {
        let start = Instant::now();
        let summary = query(
            &mut library,
            token,
            json!({"ids":ids,"sort":"duration","desc":true}),
        )?;
        assert_eq!(summary["count"], settings.rows);
        let field = if token == 102 { "sort_ms" } else { "resort_ms" };
        output[field] = json!(ms(start));
    }
    output["sorted_page_ms"] = pages(&library, 103, settings.rows)?;
    Ok(output)
}
