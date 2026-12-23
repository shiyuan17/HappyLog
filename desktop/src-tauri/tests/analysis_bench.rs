use happylog::Library;
use serde_json::json;
use std::{
    fs,
    io::Write,
    thread,
    time::{Duration, Instant},
};

#[test]
#[ignore = "writes 10 or 100 GB of temporary JSONL"]
fn independent_top_twenty() {
    let gb = std::env::var("HAPPYLOG_GB")
        .unwrap_or("10".into())
        .parse::<usize>()
        .unwrap();
    assert!(matches!(gb, 10 | 100));
    let directory = std::env::temp_dir().join(format!("happylog-analysis-{}", std::process::id()));
    fs::create_dir(&directory).unwrap();
    let mut files = vec![];
    let length = 50000;
    for index in 1..=20 {
        let path = directory.join(format!("{index}.jsonl"));
        let mut file = fs::File::create(&path).unwrap();
        let block = format!(
            "{:<width$}\n",
            r#"{"level":"INFO","message":"normal"}"#,
            width = length - 1
        )
        .repeat(20);
        for _ in 0..gb * 50 - 1 {
            file.write_all(block.as_bytes()).unwrap()
        }
        file.write_all(&block.as_bytes()[..length * 18]).unwrap();
        for (kind, scale) in [("sql", 100), ("http", 200)] {
            let record = json!({"kind":kind,"duration_ms":index*scale,"trace":format!("R{index}"),"level":if kind=="sql"{"INFO"}else{"ERROR"}});
            writeln!(file, "{:<width$}", record.to_string(), width = length - 1).unwrap();
        }
        files.push(path)
    }
    let mut library = Library::default();
    let ids = library.add(files.clone());
    assert_eq!(ids.len(), 20);
    for (token, kind, scale) in [(1, "sql", 100), (2, "http", 200), (3, "errors", 0)] {
        let start = Instant::now();
        library
            .search(
                token,
                serde_json::from_value(json!({"ids":ids,"analysis":{"kind":kind}})).unwrap(),
            )
            .unwrap();
        let summary = loop {
            let response = library.poll_query(token).unwrap();
            if response["summary"].is_object() {
                break response["summary"].clone();
            }
            thread::sleep(Duration::from_millis(30));
        };
        assert_eq!(summary["errors"], json!([]));
        assert_eq!(summary["events"], gb * 20000);
        assert_eq!(summary["count"], 20);
        let page = library.query_page(token, 0, None).unwrap();
        for position in 0..20 {
            let row = &page["rows"][position];
            let id = if scale == 0 {
                position + 1
            } else {
                20 - position
            };
            assert_eq!(row["id"], id);
            assert_eq!(row["trace"], format!("R{id}"));
            if scale > 0 {
                assert_eq!(row["ms"], (id * scale) as f64)
            }
        }
        println!("{gb} GB {kind} {:?}", start.elapsed());
    }
    let mut times = vec![];
    for token in 4..104 {
        let trace = format!("R{}", 1 + token % 20);
        let start = Instant::now();
        library
            .search(
                token,
                serde_json::from_value(json!({"related":trace})).unwrap(),
            )
            .unwrap();
        let response = library.poll_query(token).unwrap();
        assert_eq!(response["summary"]["indexed"], true);
        let page = library.query_page(token, 0, None).unwrap();
        assert_eq!(page["rows"].as_array().unwrap().len(), 2);
        assert_eq!(page["rows"][0]["trace"], trace);
        assert_eq!(page["rows"][1]["trace"], trace);
        times.push(start.elapsed());
    }
    times.sort();
    println!(
        "{gb} GB trace P50 {:?} P95 {:?} max {:?}",
        times[49], times[94], times[99]
    );
    drop(library);
    for path in files {
        fs::remove_file(path).unwrap()
    }
    fs::remove_dir(directory).unwrap();
}
