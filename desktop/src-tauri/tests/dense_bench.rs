use happylog::Library;
use serde_json::json;
use std::{
    fs::File,
    io::Write,
    thread,
    time::{Duration, Instant},
};

#[test]
#[ignore = "generates one million distinct JSON events with dense duration keys"]
fn dense_duration() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("dense.jsonl");
    let mut file = std::io::BufWriter::new(File::create(&path).unwrap());
    let mut expected = Vec::with_capacity(1_000_000);
    for line in 1..=1_000_000u64 {
        let elapsed = line * 7919 % 10007;
        let second = line % 60;
        writeln!(file,r#"{{"level":"INFO","ts":"10:00:{second:02}","duration_ms":{elapsed},"message":"request {line}"}}"#).unwrap();
        expected.push((std::cmp::Reverse(elapsed), second, line));
    }
    drop(file);
    expected.sort_unstable();
    let mut library = Library::default();
    let ids = library.add(vec![path]);
    for token in 1..=3 {
        let start = Instant::now();
        let sort = if token == 1 { "" } else { "duration" };
        library
            .search(
                token,
                serde_json::from_value(json!({"ids":ids,"sort":sort,"desc":true})).unwrap(),
            )
            .unwrap();
        loop {
            let state = library.poll_query(token).unwrap();
            if let Some(summary) = state.get("summary") {
                assert_eq!(summary["errors"], json!([]));
                assert_eq!(summary["count"], expected.len());
                break;
            }
            thread::sleep(Duration::from_millis(1));
        }
        let first = library.query_page(token, 0, None).unwrap();
        println!(
            "dense token {token} including first page: {:?}",
            start.elapsed()
        );
        if token == 1 {
            continue;
        }
        for offset in [0, 63, 64, 499_999, 999_936] {
            let page = if offset == 0 {
                first.clone()
            } else {
                library.query_page(token, offset, None).unwrap()
            };
            for (index, row) in page["rows"].as_array().unwrap().iter().enumerate() {
                assert_eq!(row["line"], expected[offset + index].2);
            }
        }
    }
}
