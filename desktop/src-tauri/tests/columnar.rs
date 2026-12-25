use happylog::Library;
use serde_json::{Value, json};
use std::{
    fs,
    io::Write,
    path::Path,
    thread,
    time::{Duration, Instant},
};

fn run(library: &mut Library, mut options: Value) -> Value {
    options["ids"] = json!([1]);
    library
        .search(1, serde_json::from_value(options).unwrap())
        .unwrap();
    let start = Instant::now();
    loop {
        let state = library.poll_query(1).unwrap();
        if let Some(summary) = state.get("summary") {
            assert_eq!(summary["errors"], json!([]));
            return summary.clone();
        }
        assert!(start.elapsed() < Duration::from_secs(120));
        thread::sleep(Duration::from_micros(100));
    }
}

fn isolated(test: &str, body: impl FnOnce(&Path)) {
    if let Some(dir) = std::env::var_os("HAPPYLOG_COLUMN_TEST") {
        body(Path::new(&dir));
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    assert!(
        std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", test, "--nocapture", "--include-ignored"])
            .env("HAPPYLOG_COLUMN_TEST", dir.path())
            .env("HAPPYLOG_CONFIG_DIR", dir.path())
            .status()
            .unwrap()
            .success()
    )
}
fn open(path: &Path) -> Library {
    let mut library = Library::default();
    assert_eq!(library.add(vec![path.to_path_buf()]), [1]);
    library
}

#[test]
fn differential() {
    isolated("differential", |dir| {
        let path = dir.join("mixed.ndjson");
        let rows = [
            r#"{"ts":"2024-02-29T10:01:02.999123+08:00","level":"error","app":"api","traceId":"ab","duration_ms":0.02,"method":"GET","url":"/users?secret=x","statusCode":502}"#,
            r#"{"time":"11:22:33","severity":"WARNING","duration":"6s","status":"408","kind":"http","route":"orders","service":"api","result":"timeout"}"#,
            r#"{"ts":"1965-03-12T12:11:10Z","level":"INFO","type":"sql","sql":"SELECT 42","durationMs":31,"trace":"abc","logger":"db"}"#,
            r#"{"level":"DEBUG","status":200,"service":"web","cost":"50μs","type":"payment","ts":1712345678901}"#,
            r#"{"level":"warn","request_time":1.5,"http":{"status_code":403,"method":"post"},"trace_id":"hello","ts":"2021/02/27 10:00:00"}"#,
            r#"{"trace":"\u0061","level":"FaTaL","service":"中文","status":"","success":false,"ts":"invalid"}"#,
            r#"{"service":"api","status":201,"ts":"11:22:33","level":"ERROR","message":"\u001b[31mred"}"#,
            "broken",
            r#"{"time":"2026-03-12 10:11:12 UTC","status":"500","requestId":"last","Query_time":"1.25","level":"INFO"}"#,
        ];
        fs::write(&path, rows.join("\r\n")).unwrap();
        let mut library = open(&path);
        run(&mut library, json!({}));
        let mut reference = open(&path);
        for query in [
            json!({}),
            json!({"expression":"(status >= 500 AND status < 600) OR NOT (duration < 1ms OR ms MISSING)"}),
            json!({"expression":"level IN (INFO, WARN) AND service != web OR trace PREFIX ab"}),
            json!({"expression":"type LIKE \"*ment\" OR (kind EXISTS AND service ICONTAINS API) OR trace !~ \"a+\""}),
            json!({"expression":"service CONTAINS \"中\" OR level =~ \"ERR\" OR ms = 6s"}),
            json!({"include":{"level":["INFO","ERROR"],"status":["502","201","403","408"]},"exclude":{"trace":["abc"]},"sort":"level","second":"trace"}),
            json!({"range":[-200000000000000i64,1712345678901000i64],"sort":"time","desc":true}),
            json!({"sort":"duration","desc":true,"second":"service","second_desc":true}),
            json!({"sort":"service","desc":true}),
            json!({"sort":"level","desc":true}),
            json!({"sort":"trace","desc":true}),
            json!({"expression":"| stats count(), count(duration), avg(duration), p95(ms), max(status), sum(duration) by service | sort service asc"}),
            json!({"expression":"duration > 10s | stats count(), p50(ms)"}),
        ] {
            let mut scan = query.clone();
            scan["within"] = json!([{"text":"","field":""}]);
            let mut expected = run(&mut reference, scan);
            let actual = run(&mut library, query.clone());
            assert_eq!(actual["reused"], true);
            expected["reused"] = json!(true);
            assert_eq!(expected, actual, "{query}");
            assert_eq!(
                library.query_page(1, 0, None).unwrap(),
                reference.query_page(1, 0, None).unwrap()
            );
            for group in ["service", "level", "status", "type", "kind"] {
                assert_eq!(
                    library
                        .query_metrics(1, "duration", Some(group), 3)
                        .unwrap(),
                    reference
                        .query_metrics(1, "duration", Some(group), 3)
                        .unwrap(),
                    "{query} {group}"
                );
            }
        }
    });
}
#[test]
fn boundaries() {
    isolated("boundaries", |dir| {
        let path = dir.join("blocks.jsonl");
        let mut file = std::io::BufWriter::new(fs::File::create(&path).unwrap());
        for row in 0..131075 {
            let stamp = 1700000000000u64 + row;
            let duration = row % 11;
            let extra = if row == 65535 || row == 131074 {
                r#","trace":"hit","level":"ERROR""#
            } else {
                ""
            };
            writeln!(
                file,
                r#"{{"ts":{stamp},"duration_ms":{duration},"service":"x"{extra}}}"#
            )
            .unwrap();
        }
        drop(file);
        let mut library = open(&path);
        run(&mut library, json!({}));
        drop(library);
        let mut library = open(&path);
        let summary = run(&mut library, json!({"include":{"trace":["hit"]}}));
        assert_eq!(summary["reused"], true);
        assert_eq!(summary["count"], 2);
        assert_eq!(
            library
                .locate(1, json!({"kind":"next","position":0}))
                .unwrap(),
            1
        );
        assert_eq!(
            library.query_page(1, 1, None).unwrap()["rows"][0]["line"],
            131075
        );
        let summary = run(
            &mut library,
            json!({"range":[1700000065535000i64,1700000131074000i64],"sort":"duration","second":"time","second_desc":true}),
        );
        assert_eq!(summary["count"], 65539);
        assert_eq!(summary["levels"]["ERROR"], 1);
        let mut expected = (65535..131074).collect::<Vec<_>>();
        expected.sort_by_key(|&index| (index % 11, std::cmp::Reverse(index)));
        for position in [0, 65530, 65538] {
            assert_eq!(
                library.query_page(1, position, None).unwrap()["rows"][0]["line"],
                expected[position] + 1
            );
        }
    });
}

#[test]
fn persistent() {
    isolated("persistent", |dir| {
        let path = dir.join("static.jsonl");
        let data=r#"{"level":"ERROR","service":"abc","trace":"tracekey","duration_ms":12.5,"kind":"sql","statement":"SELECT very_private_string","password":"never_persist_this"}"#.to_string()+"\r\n";
        fs::write(&path, data.repeat(513)).unwrap();
        let mut library = open(&path);
        let expected = run(&mut library, json!({}));
        let metrics = library.query_metrics(1, "ms", None, 5).unwrap();
        let size = library.storage()["persistent"].as_u64().unwrap();
        assert!(size > 0);
        drop(library);
        let index = fs::read_dir(dir.join("index-cache"))
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        let mut bytes = fs::read(&index).unwrap();
        assert_eq!(&bytes[..8], b"HLIDX002");
        let read = |start| u64::from_le_bytes(bytes[start..start + 8].try_into().unwrap()) as usize;
        let frame = 32 + 16 * read(24);
        let payload =
            zstd::bulk::decompress(&bytes[frame + 8..frame + 8 + read(frame)], 16 << 20).unwrap();
        for secret in [
            "never_persist_this",
            "very_private_string",
            "tracekey",
            "statement",
            "password",
        ] {
            assert!(memchr::memmem::find(&payload, secret.as_bytes()).is_none());
        }
        let mut library = open(&path);
        let file = &library.status()["files"][0];
        assert_eq!(file["count"], 513);
        assert_eq!(file["done"], true);
        let mut actual = run(&mut library, json!({}));
        assert_eq!(actual["reused"], true);
        actual["reused"] = json!(false);
        assert_eq!(actual, expected);
        assert_eq!(library.query_metrics(1, "ms", None, 5).unwrap(), metrics);
        assert_eq!(
            library.query_page(1, 512, None).unwrap()["rows"][0]["line"],
            513
        );
        drop(library);
        bytes[50] ^= 1;
        fs::write(&index, bytes).unwrap();
        let mut rebuilt = open(&path);
        assert_eq!(run(&mut rebuilt, json!({}))["reused"], false);
        drop(rebuilt);
        let modified = path.metadata().unwrap().modified().unwrap();
        fs::write(&path, data.repeat(513).replace("abc", "def")).unwrap();
        fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(modified)
            .unwrap();
        let mut changed = open(&path);
        let summary = run(&mut changed, json!({}));
        assert_eq!(summary["reused"], false);
        assert_eq!(summary["facets"]["service"], json!([["def", 513]]));
        changed.cancel_query(0);
        assert_eq!(changed.storage()["persistent"], 0);
        let mut pasted = Library::default();
        pasted.add_paste(None, data).unwrap();
        run(&mut pasted, json!({}));
        assert_eq!(pasted.storage()["persistent"], 0);
    });
}

#[test]
fn literal_boundary() {
    isolated("literal_boundary", |dir| {
        let path = dir.join("scan.jsonl");
        let mut data = "a\n".repeat(524285);
        data.push_str("longer needle line\r\nNEE\x1b[32mDLE\n");
        data.push_str(&"other\n".repeat(400000));
        data.push_str("last needle");
        fs::write(&path, data).unwrap();
        let mut library = open(&path);
        let summary = run(&mut library, json!({"text":"needle"}));
        assert_eq!(summary["count"], 3);
        let page = library.query_page(1, 0, None).unwrap();
        assert_eq!(page["rows"][0]["line"], 524286);
        assert_eq!(page["rows"][2]["line"], 924288);
    });
}

#[test]
#[ignore = "generates one million distinct ~500 byte JSONL records"]
fn route_b() {
    isolated("route_b", |dir| {
        let path = dir.join("events.jsonl");
        let mut file = std::io::BufWriter::new(fs::File::create(&path).unwrap());
        let pad = "x".repeat(360);
        for index in 0..1_000_000u64 {
            let stamp = 1700000000000 + index;
            let status = if index % 10 == 0 { 503 } else { 200 };
            let service = index % 8;
            let elapsed = index * 7919 % 10000;
            let level = if status == 200 { "INFO" } else { "ERROR" };
            let message = if index == 999999 {
                "tail-marker"
            } else {
                "request"
            };
            writeln!(file,r#"{{"ts":{stamp},"service":"svc{service}","level":"{level}","method":"GET","path":"/v1/lookup","status":{status},"duration_ms":{elapsed},"message":"{message} {index} {pad}"}}"#).unwrap();
        }
        drop(file);
        println!("input {} bytes", path.metadata().unwrap().len());
        let start = Instant::now();
        let mut library = open(&path);
        assert_eq!(run(&mut library, json!({}))["count"], 1000000);
        println!(
            "cold add+base {:?}; storage {}",
            start.elapsed(),
            library.storage()
        );
        drop(library);
        let start = Instant::now();
        let mut library = open(&path);
        let add = start.elapsed();
        assert_eq!(library.status()["files"][0]["done"], true);
        assert_eq!(run(&mut library, json!({}))["reused"], true);
        println!("reopen {:?}; with first query {:?}", add, start.elapsed());
        let start = Instant::now();
        let metrics = library
            .query_metrics(1, "duration", Some("service"), 10)
            .unwrap();
        assert_eq!(metrics["sample"]["valid"], 1000000);
        assert_eq!(metrics["outcomes"]["total"]["server"], 100000);
        println!("metrics {:?}", start.elapsed());
        for (query, count) in [
            (
                json!({"expression":"status >= 500 AND status < 600"}),
                100000,
            ),
            (json!({"expression":"duration >= 5000ms"}), 500000),
            (
                json!({"range":[1700000123456000i64,1700000789012000i64]}),
                665556,
            ),
            (
                json!({"expression":"| stats count(), avg(duration), p95(duration) by service"}),
                1000000,
            ),
            (json!({"sort":"duration","desc":true}), 1000000),
            (
                json!({"expression":"duration >= 5000ms","sort":"duration","desc":true}),
                500000,
            ),
        ] {
            let start = Instant::now();
            let result = run(&mut library, query.clone());
            println!("{query} {:?}", start.elapsed());
            assert_eq!(result["count"], count);
            if result.get("statsTable").is_some() {
                assert_eq!(result["statsTable"]["groups"], 8)
            }
            if query["sort"] == "duration" {
                assert_eq!(
                    library.query_page(1, 0, None).unwrap()["rows"][0]["ms"],
                    9999.0
                )
            }
        }
        library.cancel_query(0);
        drop(library);
        for (term, count) in [("absent-marker", 0), ("tail-marker", 1)] {
            let mut library = open(&path);
            let start = Instant::now();
            assert_eq!(
                run(&mut library, json!({"text":term,"sensitive":true}))["count"],
                count
            );
            println!("cold literal {term} {:?}", start.elapsed());
        }
    });
}
