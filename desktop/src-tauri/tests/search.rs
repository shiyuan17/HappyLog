use happylog::Library;
use serde_json::{Value, json};
use std::{
    fs, thread,
    time::{Duration, Instant},
};
fn sample() -> Library {
    let mut library = Library::default();
    library.add(vec![
        "../examples/gateway.jsonl".into(),
        "../examples/database.log".into(),
    ]);
    library
}
fn run(library: &mut Library, token: u64, mut options: Value) -> Result<Value, String> {
    options["ids"] = json!([1, 2]);
    library.search(token, serde_json::from_value(options).unwrap())?;
    let start = Instant::now();
    loop {
        let status = library.poll_query(token)?;
        if status["summary"].is_object() {
            return Ok(status["summary"].clone());
        }
        assert!(start.elapsed() < Duration::from_secs(10));
        thread::sleep(Duration::from_millis(1));
    }
}
#[test]
fn request_methods_and_levels() {
    let dir = tempfile::tempdir().unwrap();
    let first = dir.path().join("api.jsonl");
    let second = dir.path().join("access.log");
    fs::write(
        &first,
        r#"{"level":"INFO","method":"GET"}
{"level":"INFO","http":{"method":"post"}}
{"level":"WARN","Properties":{"Method":"GET"}}
{"level":"INFO","method":"DELETE"}
{"level":"INFO","message":"GET"}
"#,
    )
    .unwrap();
    fs::write(
        &second,
        "127.0.0.1 - - [22/Dec/2026:19:10:00 +0000] \"GET / HTTP/1.1\" 200 42\n",
    )
    .unwrap();
    let mut library = Library::default();
    library.add(vec![first, second]);
    let methods = json!(["GET", "POST"]);
    let all = run(&mut library, 1, json!({"include":{"method":methods}})).unwrap();
    assert_eq!(all["count"], 4);
    let info = run(
        &mut library,
        2,
        json!({"include":{"method":methods,"level":["INFO"]}}),
    )
    .unwrap();
    assert_eq!(info["count"], 2);
}
#[test]
fn level_counts_columns_and_highlights() {
    let dir = tempfile::tempdir().unwrap();
    let first = dir.path().join("first.jsonl");
    let last = dir.path().join("last.jsonl");
    let line = "{\"level\":\"INFO\",\"message\":\"文Document document\",\"type\":\"api\"}\n";
    fs::write(&first, line.repeat(64)).unwrap();
    fs::write(
        &last,
        "{\"level\":\"DEBUG\",\"message\":\"Document\",\"trace\":\"abc\"}\n",
    )
    .unwrap();
    let mut library = Library::default();
    library.add(vec![first, last]);
    let summary = run(&mut library, 1, json!({})).unwrap();
    assert_eq!(
        summary["columns"],
        json!({"service":false,"trace":true,"duration":false})
    );
    let summary = run(
        &mut library,
        2,
        json!({"include":{"level":["INFO"]},"text":"document"}),
    )
    .unwrap();
    assert_eq!(summary["count"], 64);
    assert_eq!(summary["columns"]["trace"], false);
    assert_eq!(summary["levels"], json!({"INFO":64,"DEBUG":1}));
    assert_eq!(summary["facets"]["type"][0], json!(["api", 64]));
    let row = &library.query_page(2, 0, None).unwrap()["rows"][0];
    assert_eq!(row["messageMarks"], json!([[3, 11], [12, 20]]));
    assert_eq!(row["fieldMarks"]["message"], row["messageMarks"]);
    let summary = run(
        &mut library,
        3,
        json!({"include":{"type":["api"]},"exclude":{"level":["INFO"]}}),
    )
    .unwrap();
    assert_eq!(summary["count"], 0);
    assert_eq!(summary["levels"], json!({"INFO":64}));
}
#[test]
fn find_inside_filtered_results() {
    let mut library = sample();
    let mut query = json!({"within":[{"field":"trace","text":"^A002$","regex":true}],
        "text":"reports","find":true,"include":{"service":["db"]}});
    let summary = run(&mut library, 1, query.clone()).unwrap();
    assert_eq!(summary["count"], 2);
    assert_eq!(summary["hits"], 1);
    let page = library.query_page(1, 0, Some(0)).unwrap();
    assert_eq!(
        page["rows"][page["focus"].as_u64().unwrap() as usize]["end"],
        2
    );
    query["find"] = json!(false);
    assert_eq!(run(&mut library, 2, query).unwrap()["count"], 1);
}
#[test]
fn find_filter_and_errors() {
    let mut library = sample();
    let summary = run(&mut library, 1, json!({"text":"from","find":true})).unwrap();
    assert_eq!(summary["count"], 6);
    assert_eq!(summary["hits"], 3);
    let page = library.query_page(1, 0, Some(0)).unwrap();
    assert_eq!(
        page["rows"][page["focus"].as_u64().unwrap() as usize]["end"],
        2
    );
    assert_eq!(
        run(&mut library, 2, json!({"text":"FROM reports WHERE id=42"})).unwrap()["count"],
        1
    );
    for invalid in [
        json!({"regex":true,"text":"["}),
        json!({"expression":"level IN ("}),
    ] {
        assert!(run(&mut library, 3, invalid).is_err());
        assert_eq!(library.query_page(2, 0, None).unwrap()["rows"][0]["id"], 2);
    }
    assert_eq!(
        run(&mut library, 4, json!({"text":"from","sensitive":true})).unwrap()["count"],
        0
    );
}
#[test]
fn facets_expressions_and_time() {
    let mut library = sample();
    let mut options = json!({"include":{"level":["ERROR","WARN"],"service":["report"]}});
    assert_eq!(run(&mut library, 1, options.clone()).unwrap()["count"], 2);
    options["exclude"] = json!({"status":["404"]});
    assert_eq!(run(&mut library, 2, options).unwrap()["count"], 1);
    let summary = run(&mut library, 3, json!({})).unwrap();
    assert_eq!(summary["count"], 6);
    assert_eq!(summary["facets"]["level"][0], json!(["INFO", 4]));
    let time = chrono::DateTime::parse_from_rfc3339("2026-01-02T10:21:04+08:00")
        .unwrap()
        .timestamp_micros();
    let summary = run(&mut library, 4, json!({"range":[time,time+3_000_000]})).unwrap();
    assert_eq!(summary["count"], 3);
    assert_eq!(summary["firstStamp"], time);
    assert_eq!(summary["lastStamp"], time + 2_300_000);
    assert_eq!(
        summary["bins"]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|bin| bin.as_object().unwrap().values())
            .map(|count| count.as_u64().unwrap())
            .sum::<u64>(),
        3
    );
    for (expression, count) in [
        ("service = report AND level IN (WARN,ERROR)", 2),
        ("kind = sql AND duration >= 1s", 2),
        ("NOT (status MISSING OR status = 404)", 2),
        ("trace_id PREFIX A00 AND (status != 404 OR sql EXISTS)", 5),
        ("raw CONTAINS \"FROM reports\"", 2),
    ] {
        assert_eq!(
            run(&mut library, 5, json!({"expression":expression})).unwrap()["count"],
            count
        )
    }
}
#[test]
fn stable_sort_and_missing_last() {
    let mut library = sample();
    for desc in [true, false] {
        run(&mut library, 1, json!({"sort":"duration","desc":desc})).unwrap();
        let page = library.query_page(1, 0, None).unwrap();
        let times = page["rows"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| row["ms"].as_f64())
            .collect::<Vec<_>>();
        let mut expected = vec![Some(0.8), Some(120.), Some(2400.), Some(4200.), Some(5000.)];
        if desc {
            expected.reverse()
        }
        expected.push(None);
        assert_eq!(times, expected)
    }
}
#[test]
fn cross_page_and_replacement() {
    let path = std::env::temp_dir().join(format!("happylog-page-{}.log", std::process::id()));
    fs::write(
        &path,
        format!(
            "{}10:00:01 INFO took=4ms\n10:00:00 INFO took=4ms\n10:00:02 ERROR took=5s last",
            "10:00:00 INFO took=1ms\n".repeat(6100)
        ),
    )
    .unwrap();
    let mut library = Library::default();
    library.add(vec![path.clone()]);
    library
        .search(1, serde_json::from_value(json!({"ids":[1]})).unwrap())
        .unwrap();
    let summary = run(&mut library, 2, json!({"sort":"duration","desc":true})).unwrap();
    assert!(library.poll_query(1).is_err());
    assert_eq!(summary["count"], 6103);
    let rows = &library.query_page(2, 0, None).unwrap()["rows"];
    assert_eq!(
        json!([rows[0]["line"], rows[1]["line"], rows[2]["line"]]),
        json!([6103, 6102, 6101])
    );
    assert_eq!(
        library.query_page(2, 64, None).unwrap()["rows"][0]["line"],
        62
    );
    run(&mut library, 3, json!({"text":"last","find":true})).unwrap();
    let page = library.query_page(3, 0, Some(0)).unwrap();
    assert_eq!(page["start"], 6080);
    assert_eq!(page["focus"], 22);
    fs::remove_file(path).unwrap();
    assert!(library.query_page(3, 0, None).is_err());
}

#[test]
fn cache_survives_result_clear_and_is_counted_once() {
    let mut library = sample();
    run(&mut library, 1, json!({})).unwrap();
    let base = library.storage()["queries"].as_u64().unwrap();
    assert!(base > 0);
    library.cancel_query(1);
    assert_eq!(library.storage()["queries"], base);
    let filtered = run(&mut library, 2, json!({"include":{"level":["ERROR"]}})).unwrap();
    assert_eq!(filtered["reused"], true);
    assert_eq!(library.storage()["queries"], base);
    run(&mut library, 3, json!({"related":"A002"})).unwrap();
    let with_trace = library.storage()["queries"].as_u64().unwrap();
    library.cancel_query(2);
    assert_eq!(library.storage()["queries"], with_trace);
    library.cancel_query(0);
    assert_eq!(library.storage()["queries"], 0);
    assert_eq!(run(&mut library, 4, json!({})).unwrap()["reused"], false);
}

#[test]
fn repeat_filter_widens_and_discard_stale_indexes() {
    let mut library = sample();
    assert_eq!(run(&mut library, 501, json!({})).unwrap()["count"], 6);
    let narrow = run(&mut library, 502, json!({"include":{"level":["ERROR"]}})).unwrap();
    assert_eq!(narrow["reused"], true);
    assert_eq!(narrow["count"], 1);
    let wider = run(&mut library, 503, json!({"sort":"duration","desc":true})).unwrap();
    assert_eq!(wider["reused"], true);
    assert_eq!(wider["count"], 6);
    assert_eq!(
        library.query_page(503, 0, None).unwrap()["rows"][0]["ms"],
        5000.
    );
    let trace = run(&mut library, 504, json!({"related":"A002"})).unwrap();
    assert_eq!(trace["reused"], true);
    assert_eq!(trace["count"], 3);
    library.update(1, "reload", None).unwrap();
    assert_eq!(run(&mut library, 505, json!({})).unwrap()["reused"], false);
}
