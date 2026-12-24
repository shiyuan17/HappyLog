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
    assert!(matches!(size, 10 | 25 | 50 | 100));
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
        let block = if index % 2 == 0 && std::env::var_os("HAPPYLOG_INTERACTIVE").is_some() {
            let rare = "10:00:00 WARN service=rare";
            (format!("{rare:<499}\n") + &format!("{line:<499}\n").repeat(49)).repeat(40)
        } else {
            format!("{line:<499}\n").repeat(2000)
        };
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
    let rounds = if std::env::var_os("HAPPYLOG_FIELDS_ONLY").is_some() {
        0
    } else if std::env::var_os("HAPPYLOG_EXTENDED").is_some() {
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
    let count = size * 2_000_000;
    let mut query = |token, mut options: serde_json::Value, expected| {
        let start = Instant::now();
        options["ids"] = json!(ids);
        let related = options.get("related").is_some();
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
        if related {
            assert_eq!(page["rows"][0]["id"], 1);
            assert_eq!(page["rows"][1]["id"], files);
        }
        if expected == 1 {
            assert_eq!(page["rows"][0]["line"], blocks * 2000);
            assert_eq!(page["rows"][0]["id"], files);
        }
        if expected == count / 100 {
            assert_eq!(page["rows"][63]["line"], 3151);
            assert_eq!(page["rows"][63]["level"], "WARN");
        }
        if token == 15 || token == 16 {
            assert_eq!(page["rows"][0]["ms"], 91000.)
        }
        if token == 17 {
            assert_eq!(page["rows"][0]["ms"], 4.);
            assert_eq!(page["rows"][1]["ms"], 91000.);
        }
        if (15..=17).contains(&token) {
            let last = library.query_page(token, count - 1, None).unwrap();
            assert_eq!(last["rows"][0]["id"], files);
            assert_eq!(last["rows"][0]["line"], blocks * 2000 - 1);
        }
        start.elapsed()
    };
    println!("{size} GB fields {:?}", query(12, json!({}), count));
    println!(
        "{size} GB filter-zero {:?}",
        query(13, json!({"include":{"level":["DEBUG"]}}), 0)
    );
    println!(
        "{size} GB filter-one {:?}",
        query(14, json!({"include":{"level":["ERROR"]}}), 1)
    );
    if std::env::var_os("HAPPYLOG_INTERACTIVE").is_some() {
        let mut samples = [Vec::new(), Vec::new(), Vec::new(), Vec::new()];
        for round in 0..100 {
            for (index, (options, expected)) in [
                (json!({"include":{"level":["DEBUG"]}}), 0),
                (json!({"include":{"level":["ERROR"]}}), 1),
                (json!({"include":{"level":["WARN"]}}), count / 100),
                (json!({"include":{"service":["api"]}}), count / 2 - 1),
            ]
            .into_iter()
            .enumerate()
            {
                samples[index].push(query(200 + (round * 4 + index) as u64, options, expected));
            }
        }
        for (label, mut times) in ["zero", "one", "1%", "half"].into_iter().zip(samples) {
            times.sort();
            println!(
                "{size} GB {label} p50 {:?} p95 {:?} max {:?}",
                times[49], times[94], times[99]
            );
        }
    }
    println!(
        "{size} GB duration sort {:?}",
        query(15, json!({"sort":"duration","desc":true}), count)
    );
    println!(
        "{size} GB repeat sort {:?}",
        query(16, json!({"sort":"duration","desc":true}), count)
    );
    println!(
        "{size} GB ascending {:?}",
        query(17, json!({"sort":"duration"}), count)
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
