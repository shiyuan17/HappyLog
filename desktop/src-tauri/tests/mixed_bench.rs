use happylog::Library;
use serde_json::json;
use std::{
    fs::File,
    io::Write,
    thread,
    time::{Duration, Instant},
};

#[test]
#[ignore = "generates 10 or 100 GB of temporary mixed log files"]
fn mixed_files() {
    let size: usize = std::env::var("HAPPYLOG_GB")
        .unwrap_or("10".into())
        .parse()
        .unwrap();
    assert!(matches!(size, 10 | 100));
    let files = if size == 10 { 4 } else { 20 };
    let blocks = size * 1000 / files;
    let dir = tempfile::tempdir().unwrap();
    let mut paths = vec![];
    for index in 0..files {
        let (ext, line) = if index % 2 == 0 {
            ("log", "10:00:00 INFO service=demo")
        } else {
            (
                "jsonl",
                r#"{"ts":"10:00:00","level":"INFO","service":"api","message":"read"}"#,
            )
        };
        let path = dir.path().join(format!("{index}.{ext}"));
        let mut file = File::create(&path).unwrap();
        let block = format!("{line:<499}\n").repeat(2000);
        for _ in 1..blocks {
            file.write_all(block.as_bytes()).unwrap()
        }
        file.write_all(&block.as_bytes()[..999500]).unwrap();
        let last = if index + 1 == files {
            r#"{"ts":"10:00:01","level":"ERROR","message":"END_UNIQUE","duration_ms":91000,"trace":"benchmark"}"#
        } else if index == 0 {
            "10:00:00 INFO trace=benchmark kind=sql took=4ms sql=SELECT 1"
        } else {
            line
        };
        writeln!(file, "{last:<499}").unwrap();
        paths.push(path)
    }
    let mut library = Library::default();
    let opened = Instant::now();
    let ids = library.add(paths);
    while library
        .view(&ids, 0, false)
        .unwrap()
        .as_array()
        .unwrap()
        .is_empty()
    {
        thread::sleep(Duration::from_millis(2))
    }
    println!(
        "{size} GB {files} files first Rust page {:?}",
        opened.elapsed()
    );
    let rounds = if std::env::var_os("HAPPYLOG_EXTENDED").is_some() {
        5
    } else {
        1
    };
    for token in 1..=rounds * 2 {
        let needle = if token % 2 == 1 {
            "NOT_PRESENT"
        } else {
            "END_UNIQUE"
        };
        let start = Instant::now();
        library
            .search(
                token,
                serde_json::from_value(json!({"ids":ids,"text":needle,"sensitive":true})).unwrap(),
            )
            .unwrap();
        loop {
            let result = library.poll_query(token).unwrap();
            if let Some(summary) = result.get("summary") {
                assert_eq!(summary["errors"], json!([]));
                assert_eq!(summary["count"], (token - 1) % 2);
                break;
            }
            thread::sleep(Duration::from_millis(10))
        }
        if token % 2 == 0 {
            let row = &library.query_page(token, 0, None).unwrap()["rows"][0];
            assert_eq!(row["id"], files);
            assert_eq!(row["ms"], 91000.);
            assert_eq!(row["line"], blocks * 2000);
        }
        println!("{size} GB {needle} {:?}", start.elapsed());
    }
    if rounds == 1 {
        return;
    }
    library
        .search(
            11,
            serde_json::from_value(json!({"ids":ids,"expression":"level = INFO"})).unwrap(),
        )
        .unwrap();
    thread::sleep(Duration::from_millis(100));
    let cancel = Instant::now();
    library.cancel_query(11);
    assert!(library.poll_query(11).is_err());
    println!("{size} GB cancel feedback {:?}", cancel.elapsed());
    let mut query = |token, mut options: serde_json::Value, expected| {
        let start = Instant::now();
        options["ids"] = json!(ids);
        library
            .search(token, serde_json::from_value(options).unwrap())
            .unwrap();
        loop {
            let state = library.poll_query(token).unwrap();
            if let Some(result) = state.get("summary") {
                assert_eq!(result["errors"], json!([]));
                assert_eq!(result["count"], expected);
                if token > 12 {
                    assert_eq!(result["reused"], true)
                }
                break;
            }
            thread::sleep(Duration::from_millis(1))
        }
        let page = library.query_page(token, 0, None).unwrap();
        if token >= 100 {
            assert_eq!(page["rows"][0]["id"], 1);
            assert_eq!(page["rows"][1]["id"], files);
        }
        if token == 15 {
            assert_eq!(page["rows"][0]["ms"], 91000.)
        }
        start.elapsed()
    };
    let count = size * 2_000_000;
    println!("{size} GB fields {:?}", query(12, json!({}), count));
    println!(
        "{size} GB filter-zero {:?}",
        query(13, json!({"include":{"level":["DEBUG"]}}), 0)
    );
    println!(
        "{size} GB filter-one {:?}",
        query(14, json!({"include":{"level":["ERROR"]}}), 1)
    );
    println!(
        "{size} GB duration sort {:?}",
        query(15, json!({"sort":"duration","desc":true}), count)
    );
    let mut timings = (100..200)
        .map(|token| query(token, json!({"related":"benchmark"}), 2))
        .collect::<Vec<_>>();
    timings.sort();
    println!(
        "{size} GB indexed trace p50 {:?} p95 {:?} max {:?} storage {}",
        timings[49],
        timings[94],
        timings[99],
        library.storage()
    );
}
