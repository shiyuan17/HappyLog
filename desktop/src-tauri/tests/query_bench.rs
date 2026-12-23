use happylog::Library;
use serde_json::{Value, json};
use std::{
    fs,
    io::Write,
    thread,
    time::{Duration, Instant},
};

#[test]
#[ignore = "writes 10 GB or 100 GB of generated logs"]
fn multi_file_query() {
    let size = std::env::var("HAPPYLOG_GB")
        .unwrap_or("10".into())
        .parse::<usize>()
        .unwrap();
    assert!(matches!(size, 10 | 100));
    let dir = std::env::temp_dir().join(format!("happylog-query-{}", std::process::id()));
    fs::create_dir(&dir).unwrap();
    let mut paths = vec![];
    for index in 0..20 {
        let path = dir.join(format!("{index}.log"));
        let mut file = fs::File::create(&path).unwrap();
        let line = format!("10:00:00 INFO service=demo source={index} took=1ms");
        let block = format!("{line:<499}\n").repeat(2000);
        for _ in 0..size * 50 - 1 {
            file.write_all(block.as_bytes()).unwrap()
        }
        file.write_all(&block.as_bytes()[..999500]).unwrap();
        let last = if index == 19 {
            "10:00:01 ERROR service=demo took=91s END_UNIQUE"
        } else {
            "10:00:00 INFO service=demo took=1ms"
        };
        writeln!(file, "{last:<499}").unwrap();
        paths.push(path);
    }
    let mut library = Library::default();
    let ids = library.add(paths.clone());
    assert_eq!(ids.len(), 20);
    let start = Instant::now();
    library
        .search(
            1,
            serde_json::from_value(json!({"ids":ids,"expression":"level = ERROR"})).unwrap(),
        )
        .unwrap();
    thread::sleep(Duration::from_millis(100));
    library.cancel_query(1);
    assert!(library.poll_query(1).is_err());
    println!("cancelled after {:?}", start.elapsed());
    for (token, needle, count) in [(2, "NOT_PRESENT", 0), (3, "END_UNIQUE", 1)] {
        let start = Instant::now();
        library
            .search(
                token,
                serde_json::from_value(json!({"ids":ids,"text":needle,"sensitive":true})).unwrap(),
            )
            .unwrap();
        let summary: Value = loop {
            let state = library.poll_query(token).unwrap();
            if state["summary"].is_object() {
                break state["summary"].clone();
            }
            thread::sleep(Duration::from_millis(10));
        };
        assert_eq!(summary["errors"], json!([]));
        assert_eq!(summary["count"], count);
        if count == 1 {
            let row = &library.query_page(token, 0, None).unwrap()["rows"][0];
            assert_eq!(row["id"], 20);
            assert_eq!(row["line"], size * 100000);
            assert_eq!(row["ms"], 91000.);
        }
        println!("{size} GB {needle} {:?}", start.elapsed());
    }
    drop(library);
    for path in paths {
        fs::remove_file(path).unwrap()
    }
    fs::remove_dir(dir).unwrap();
}
