use happylog::Library;
use serde_json::{Value, json};

#[test]
fn new_ops_presets_detection_and_extraction() {
    let sample = |format: &str, text: &str| {
        let mut library = Library::default();
        let id = library.add_paste(None, text.into()).unwrap();
        let status = indexed(&mut library);
        assert_eq!(status["files"][0]["rule"]["format"], format);
        let rows = library.view(&[id], 0, false).unwrap();
        for row in rows.as_array().unwrap() {
            assert_eq!(row["issue"], "", "{row}");
            assert!(row["stamp"].is_i64(), "{row}");
        }
        rows
    };
    let nginx = sample(
        "nginx_error",
        r#"2026/12/25 14:20:01 [error] 1234#0: *5678 upstream timed out (110: Connection timed out), client: 10.0.0.1, server: api.example.com, request: "GET /orders HTTP/1.1"
2026/12/25 14:20:01 [crit] 1234#0: failed"#,
    );
    assert_eq!(nginx[0]["level"], "ERROR");
    assert_eq!(nginx[1]["level"], "FATAL");
    let fields = &nginx[0]["fields"];
    assert_eq!(fields["pid"], "1234");
    assert_eq!(fields["tid"], "0");
    assert_eq!(fields["cid"], "5678");
    assert_eq!(fields["ip"], "10.0.0.1");
    assert_eq!(fields["request"], "GET /orders HTTP/1.1");
    let iis = sample(
        "iis_w3c",
        "#Software: Microsoft Internet Information Services 10.0\n#Fields: date time c-ip cs-method cs-uri-stem sc-status time-taken\n2026-12-25 14:20:01 10.0.0.2 GET /orders 504 1234\n#Date: 2026-12-26\n2026-12-26 14:20:01 10.0.0.3 POST /items 200 45\n#End",
    );
    assert_eq!(iis.as_array().unwrap().len(), 2);
    assert_eq!(iis[0]["line"], 3);
    assert_eq!(iis[1]["line"], 5);
    assert_eq!(iis[0]["stamp"], nginx[0]["stamp"]);
    assert_eq!(iis[0]["fields"]["ip"], "10.0.0.2");
    assert_eq!(iis[0]["fields"]["method"], "GET");
    assert_eq!(iis[0]["fields"]["path"], "/orders");
    assert_eq!(iis[0]["fields"]["status"], "504");
    assert_eq!(iis[0]["ms"], 1234.);
    let redis = sample(
        "redis",
        "1234:M 25 Dec 2026 14:20:01.123 * Background saving terminated with success\n1234:M 25 Dec 2026 14:20:01.124 # WARNING disk full",
    );
    assert_eq!(
        redis[0]["stamp"],
        nginx[0]["stamp"].as_i64().unwrap() + 123000
    );
    assert_eq!(redis[0]["fields"]["role"], "M");
    assert_eq!(redis[0]["fields"]["pid"], "1234");
    assert_eq!(redis[0]["level"], "INFO");
    assert_eq!(redis[1]["level"], "WARN");
    let warning = happylog::Parser::new(happylog::Rule {
        format: "redis".into(),
        ..Default::default()
    })
    .unwrap()
    .event(1, 1, 1, 0, "# WARNING disk full".into());
    assert_eq!(warning.level, "WARN");
    assert_eq!(warning.message, "WARNING disk full");
    assert!(warning.order.is_none());
    let pg = sample(
        "postgres",
        "2026-12-25 14:20:01.123 UTC [1234] ERROR:  deadlock detected\n2026-12-25 22:20:01.123 +08 [2345] user@db LOG:  duration: 12.5 ms  statement: SELECT 1\n2026-12-25 22:20:01.123 CST [2345] DEBUG3:  done",
    );
    assert_eq!(pg[0]["stamp"], pg[1]["stamp"]);
    assert_eq!(pg[1]["stamp"], pg[2]["stamp"]);
    assert_eq!(pg[0]["level"], "ERROR");
    assert_eq!(pg[0]["message"], "deadlock detected");
    assert_eq!(pg[1]["fields"]["pid"], "2345");
    assert_eq!(pg[1]["fields"]["sql"], "SELECT 1");
    assert_eq!(pg[1]["ms"], 12.5);
    assert_eq!(pg[2]["level"], "DEBUG");
}

#[test]
fn cli_follow_argument_parsing() {
    use happylog::session::parse_startup;
    for flag in ["--follow", "-f"] {
        let args = parse_startup(["app.log", flag, "--stdin", "-psn_1", "--", "-f"]);
        assert!(args.stdin && args.follow);
        assert_eq!(args.paths, ["app.log", "-f"].map(std::path::PathBuf::from));
    }
    assert!(!parse_startup(["-", "file.log"]).follow);
    let root = tempfile::tempdir().unwrap();
    let direct = root.path().join("app.log");
    std::fs::write(&direct, "INFO hello\n").unwrap();
    std::fs::write(root.path().join("other.log"), "log\n").unwrap();
    let array = root.path().join("array.json");
    std::fs::write(&array, "[{}]").unwrap();
    let mut manager = happylog::SessionManager::default();
    manager.open_cli(vec![root.path().into(), direct, array], true);
    let status = manager.status();
    let files = status["files"].as_array().unwrap();
    assert_eq!(files.len(), 3);
    for file in files {
        assert_eq!(file["live"].is_object(), file["name"] == "app.log");
    }
}

fn indexed(library: &mut Library) -> Value {
    let start = std::time::Instant::now();
    loop {
        let status = library.status();
        if status["files"]
            .as_array()
            .unwrap()
            .iter()
            .all(|file| file["done"] == true)
        {
            return status;
        }
        assert!(start.elapsed().as_secs() < 10, "{status}");
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
}

#[test]
fn date_rotated_and_nested_archives() {
    use std::{fs, io::Write};
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let names = [
        "app.log.2026-12-25",
        "app.log.2026-12-25.1",
        "app.log.2026-12-25-01",
        "app.log.2026-12-25_1",
        "gateway.jsonl.2026_12_25",
        "catalina.out",
        "messages",
        "messages.1",
        "worker.err",
        "debug.trc",
    ];
    for name in names {
        fs::write(root.join(name), r#"{"message":"ok"}"#).unwrap();
    }
    fs::write(root.join("skip.log.12-25"), "ignored").unwrap();
    let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
    gz.write_all(b"INFO gzip\n").unwrap();
    let gzip = gz.finish().unwrap();
    let zstd = zstd::encode_all(&b"INFO zstd\n"[..], 1).unwrap();
    let mut zip = zip::ZipWriter::new(fs::File::create(root.join("logs.zip")).unwrap());
    for (name, data) in [
        ("inner.log.gz", &gzip),
        ("inner.log.2026-12-25.zst", &zstd),
        ("syslog.2026-12-25.gz", &gzip),
        ("../unsafe.log.gz", &gzip),
        ("skip.log.gz.gz", &gzip),
        ("skip.tar.gz", &gzip),
        ("image.png", &gzip),
    ] {
        zip.start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(data).unwrap();
    }
    zip.finish().unwrap();
    let mut library = Library::default();
    let ids = library.add(vec![root.to_owned()]);
    assert_eq!(ids.len(), names.len() + 3);
    let status = library.status();
    assert_eq!(status["warnings"].as_array().unwrap().len(), 1);
    assert!(
        status["warnings"][0]
            .as_str()
            .unwrap()
            .contains("../unsafe.log.gz")
    );
    let status = indexed(&mut library);
    let files = status["files"].as_array().unwrap();
    for name in names {
        let file = files.iter().find(|file| file["name"] == name).unwrap();
        if name.starts_with("gateway") {
            assert_eq!(file["rule"]["format"], "jsonl");
        }
    }
    let rows = library.view(&ids, 0, false).unwrap();
    for (name, raw) in [
        ("inner.log.gz", "INFO gzip"),
        ("inner.log.2026-12-25.zst", "INFO zstd"),
    ] {
        let file = files
            .iter()
            .find(|file| file["name"] == format!("logs.zip :: {name}"))
            .unwrap();
        assert!(
            rows.as_array()
                .unwrap()
                .iter()
                .any(|row| row["id"] == file["id"] && row["raw"] == raw)
        );
    }

    let mut header = tar::Header::new_gnu();
    header.set_path("large.log.gz").unwrap();
    header.set_size(513 << 20);
    header.set_cksum();
    let huge = root.join("huge.tar");
    fs::write(&huge, header.as_bytes()).unwrap();
    assert!(library.add(vec![huge]).is_empty());
    assert!(library.status()["warnings"].to_string().contains("超限"));
}

#[test]
fn default_parse_zone_and_syslog_year_inference() {
    use happylog::settings::{AppSettings, resolve_parse_zone};
    let mut config: AppSettings = serde_json::from_value(json!({"timezone":"UTC"})).unwrap();
    assert_eq!(config.default_parse_zone, "local");
    assert_eq!(
        resolve_parse_zone("local"),
        chrono::Local::now().offset().to_string()
    );
    for (setting, offset) in [
        ("UTC", "+00:00"),
        ("UTC+8", "+08:00"),
        ("UTC-5", "-05:00"),
        ("UTC-12", "-12:00"),
        ("UTC+14", "+14:00"),
        ("+05:45", "+05:45"),
    ] {
        config.default_parse_zone = setting.into();
        config.validate().unwrap();
        assert_eq!(resolve_parse_zone(setting), offset);
    }
    for invalid in ["UTC8", "UTC-13", "UTC+15", "+24:00", "+0800", "unknown"] {
        config.default_parse_zone = invalid.into();
        assert!(config.validate().is_err());
        assert_eq!(resolve_parse_zone(invalid), "+00:00");
    }
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("syslog");
    std::fs::write(&path, "Dec 25 14:00:00 host svc: old\nJan  2 01:00:00 host svc: new\nFeb 29 01:00:00 host svc: leap\n").unwrap();
    let dt = |s: &str| chrono::DateTime::parse_from_rfc3339(s).unwrap();
    std::fs::File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_modified(dt("2025-12-31T17:00:00Z").to_utc().into())
        .unwrap();
    let mut library = Library::default();
    library.set_default_parse_zone(Some("+08:00".into()));
    let ids = library.add(vec![path]);
    let status = indexed(&mut library);
    assert_eq!(status["files"][0]["effectiveZone"], "+08:00");
    let rows = library.view(&ids, 0, false).unwrap();
    for (index, expected) in [
        "2025-12-25T14:00:00+08:00",
        "2026-01-02T01:00:00+08:00",
        "2024-02-29T01:00:00+08:00",
    ]
    .iter()
    .enumerate()
    {
        assert_eq!(
            rows[index]["stamp"],
            dt(expected).timestamp_micros(),
            "{rows}"
        );
    }
    let id = library
        .add_paste(
            None,
            "2026-01-01 08:00:00 INFO start\n2026-01-01T08:00:00Z INFO end".into(),
        )
        .unwrap();
    let rows = library.preview(id, Default::default()).unwrap();
    assert_eq!(
        rows[0]["stamp"],
        dt("2026-01-01T00:00:00Z").timestamp_micros()
    );
    assert_eq!(
        rows[1]["stamp"],
        dt("2026-01-01T08:00:00Z").timestamp_micros()
    );
    library
        .update(
            id,
            "reload",
            Some(happylog::Rule {
                zone: "-05:00".into(),
                ..Default::default()
            }),
        )
        .unwrap();
    assert_eq!(indexed(&mut library)["files"][1]["effectiveZone"], "-05:00");
}

#[test]
fn static_append_allowed_but_truncate_and_workspace_rejected() {
    use std::{fs, io::Write};
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("app.log");
    let workspace = dir.path().join("before.happylog");
    fs::write(&path, "INFO original").unwrap();
    let mut library = Library::default();
    let ids = library.add(vec![path.clone()]);
    indexed(&mut library);
    library.save_workspace(&workspace, json!({})).unwrap();
    let tail = " continued\nINFO added\n";
    fs::OpenOptions::new()
        .append(true)
        .open(&path)
        .unwrap()
        .write_all(tail.as_bytes())
        .unwrap();
    assert_eq!(library.status()["files"][0]["appended"], tail.len());
    for rows in [
        library.view(&ids, 0, false).unwrap(),
        library.context(ids[0], 1).unwrap(),
    ] {
        assert_eq!(rows.as_array().unwrap().len(), 1);
        assert_eq!(rows[0]["raw"], "INFO original");
    }
    assert!(
        library
            .save_workspace(&workspace, json!({}))
            .unwrap_err()
            .contains("文件已变化")
    );
    fs::write(&path, "x").unwrap();
    assert!(library.view(&ids, 0, false).is_err());
    assert_eq!(library.status()["files"][0]["appended"], 0);
}

fn sample() -> Library {
    let mut library = Library::default();
    library.add(vec![
        "../examples/gateway.jsonl".into(),
        "../examples/database.log".into(),
    ]);
    library
}
fn run(library: &mut Library, token: u64, query: Value) -> Value {
    library
        .search(token, serde_json::from_value(query).unwrap())
        .unwrap();
    for _ in 0..2000 {
        let reply = library.poll_query(token).unwrap();
        if reply["summary"].is_object() {
            return reply["summary"].clone();
        }
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
    panic!("timeout")
}
#[test]
fn trace_times_and_missing_comparison() {
    let library = sample();
    let diff = library
        .compare_logs(
            serde_json::from_value(
                json!({"mode":"traces","left_trace":"A002","right_trace":"A004"}),
            )
            .unwrap(),
        )
        .unwrap();
    assert_eq!(diff["left"]["request_ms"], 5000.);
    assert_eq!(diff["left"]["total_ms"], 11600.);
    assert_eq!(diff["left"]["coverage_ms"], 5000.);
    assert_eq!(diff["right"]["invalid"], 1);
    assert!(diff["right"]["avg_ms"].is_null());
    assert!(diff["deltas"]["p95_ms"].is_null());
}
#[test]
fn gateway_counts() {
    let library = sample();
    let diff = library
        .compare_logs(
            serde_json::from_value(json!({"mode":"sources","left_ids":[1],"right_ids":[2]}))
                .unwrap(),
        )
        .unwrap();
    assert_eq!(diff["left"]["errors"], 2);
    assert_eq!(diff["left"]["http"]["failed"], 1);
    assert_eq!(diff["left"]["http"]["known"], 3);
    assert!(diff["right"]["http"]["rate"].is_null());
}
#[test]
fn repeated_id() {
    let mut library = sample();
    library.add_paste(None,"2026-01-03T11:21:07+08:00 INFO service=report kind=http trace=A002 span=R9 method=GET path=/orders/77 status=200 took=2s message=other\n".into()).unwrap();
    let summary = run(
        &mut library,
        21,
        json!({"related":"A002","instance":{"anchor":[1,1]}}),
    );
    assert_eq!(summary["count"], 3);
    assert_eq!(summary["instances"].as_array().unwrap().len(), 2);
    assert_eq!(summary["trace_analysis"]["request_ms"], 5000.);
    let sql = summary["trace_analysis"]["coverage"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["service"] == "db")
        .unwrap();
    assert_eq!(sql["union_ms"], 4200.);
    assert_eq!(sql["total_ms"], 6600.);
    assert_eq!(summary["tree"][0]["self_ms"], 800.);
    assert_eq!(
        library.query_page(21, 0, None).unwrap()["rows"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
}

#[test]
fn export_raw_format_without_prefix() {
    let mut library = Library::default();
    library
        .add_paste(None, "\x1b[31mERROR\x1b[0m token=private\nINFO ok\n".into())
        .unwrap();
    indexed(&mut library);
    let plan = library
        .export_plan(happylog::ExportRequest {
            ids: vec![1],
            filtered: false,
            token: None,
            selected: None,
            partial: false,
        })
        .unwrap();
    let directory = tempfile::tempdir().unwrap();
    for (original, expected) in [(false, "••••"), (true, "private")] {
        let path = directory.path().join(format!("{original}.log"));
        let status = happylog::ExportStatus::default();
        assert_eq!(
            plan.save_format(&path, "raw", None, original, &status)
                .unwrap(),
            2
        );
        assert_eq!(
            std::fs::read_to_string(path).unwrap(),
            format!("ERROR token={expected}\nINFO ok\n")
        );
    }
}

#[test]
fn masked_evidence() {
    let mut library = sample();
    run(
        &mut library,
        44,
        json!({"related":"A002","instance":{"anchor":[1,1]}}),
    );
    let request=serde_json::from_value(json!({"scope":"trace","token":44,"bookmarks":[{"id":1,"line":1,"note":"password=secret123 /home/client/private.log"}],"aliases":{"1":"C:/client/secret.log"}})).unwrap();
    let status = happylog::ExportStatus::default();
    let pack = library.evidence_job(request).unwrap()(&status).unwrap();
    assert_eq!(pack.preview["matched"], 3);
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("evidence.zip");
    assert_eq!(pack.save(&path, &status).unwrap(), 3);
    assert!(pack.save(&path, &status).is_err());
    let mut archive = zip::ZipArchive::new(std::fs::File::open(path).unwrap()).unwrap();
    assert_eq!(archive.len(), 4);
    for name in [
        "events.jsonl",
        "manifest.json",
        "report.html",
        "bookmarks.json",
    ] {
        let mut content = String::new();
        std::io::Read::read_to_string(&mut archive.by_name(name).unwrap(), &mut content).unwrap();
        assert!(
            !content.contains("secret123")
                && !content.contains("client/secret")
                && !content.contains("HappyLog/desktop")
                && !content.contains("/home/client/")
        );
        if name == "events.jsonl" {
            assert_eq!(content.lines().count(), 3);
        }
    }
}
#[test]
fn lanes_and_mark_boundaries() {
    let mut library = sample();
    let summary = run(&mut library, 111, json!({"ids":[1],"after_lines":{"1":2}}));
    assert_eq!(summary["count"], 2);
    let left = run(&mut library, 112, json!({"ids":[1],"lane":0,"sort":"time"}));
    let right = run(&mut library, 113, json!({"ids":[2],"lane":1,"sort":"time"}));
    assert_eq!(left["count"], 3);
    assert!(right["firstStamp"].is_number());
    assert_eq!(
        library
            .locate(
                113,
                json!({"kind":"time","lane":1,"stamp":right["firstStamp"]})
            )
            .unwrap(),
        0
    );
    assert_eq!(
        library.query_window(112, 0, 1, None).unwrap()["rows"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    library.cancel_query(112);
    assert!(library.query_window(113, 0, 1, None).is_ok());
    assert_eq!(
        library.query_page(111, 0, None).unwrap()["rows"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
}
#[test]
fn metrics_and_analysis_agree() {
    let mut library = sample();
    let initial = run(&mut library, 91, json!({"ids":[1]}));
    assert_eq!(initial["http"]["known"], 3);
    assert_eq!(initial["error_events"], 2);
    let metrics = library.query_metrics(91, "duration", None, 10).unwrap();
    let summary = run(
        &mut library,
        92,
        json!({"ids":[1],"analysis":{"kind":"http"}}),
    );
    let total = &metrics["outcomes"]["total"];
    assert_eq!(total["known"], 3);
    assert_eq!(total["failed"], 1);
    assert_eq!(total["errors"], 2);
    assert_eq!(summary["http"]["known"], 3);
    assert_eq!(summary["error_events"], 2);
}
#[test]
fn direct_folder_import_opens_valid_archive_members_and_reports_failures() {
    use std::io::Write;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("logs.zip");
    let mut zip = zip::ZipWriter::new(std::fs::File::create(&path).unwrap());
    for name in ["app-20260101.log", "db.log", "../invalid.log"] {
        zip.start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(b"hello\n").unwrap();
    }
    zip.finish().unwrap();
    std::fs::write(dir.path().join("broken.zip"), b"not a zip").unwrap();
    std::fs::write(dir.path().join("backend.log"), b"ok\n").unwrap();
    let mut library = Library::default();
    let ids = library.add_scanned(happylog::LogPaths::scan(vec![dir.path().to_owned()]));
    assert_eq!(ids.len(), 3);
    let status = library.status();
    let files = status["files"].as_array().unwrap();
    assert_eq!(files[0]["name"], "backend.log");
    assert_eq!(files[1]["name"], "logs.zip :: app-20260101.log");
    assert_eq!(files[2]["name"], "logs.zip :: db.log");
    let warnings = status["warnings"].as_array().unwrap();
    assert_eq!(warnings.len(), 2);
    assert!(warnings[0].as_str().unwrap().contains("broken.zip"));
    assert!(warnings[1].as_str().unwrap().contains("../invalid.log"));
}
#[test]
fn zero_is_valid_and_ambiguous_is_not_a_root() {
    let mut library = Library::default();
    library.add_paste(None,"2026-01-02T10:00:00Z INFO trace=one kind=http method=GET took=0ms\n2026-01-02T10:00:03Z INFO trace=two span=s parent=unknown kind=sql took=3s\n".into()).unwrap();
    let diff = library
        .compare_logs(
            serde_json::from_value(json!({"mode":"traces","left_trace":"one","right_trace":"two"}))
                .unwrap(),
        )
        .unwrap();
    assert_eq!(diff["left"]["avg_ms"], 0.);
    assert!(diff["right"]["request_ms"].is_null());
    assert_eq!(diff["right"]["coverage_ms"], 3000.);
}
#[test]
fn evidence_deduplicates_and_cancels() {
    let mut library = sample();
    run(
        &mut library,
        105,
        json!({"ids":[1],"text":"504","find":true}),
    );
    let request =
        serde_json::from_value(json!({"scope":"hits","ids":[1],"token":105,"radius":3})).unwrap();
    let status = happylog::ExportStatus::default();
    let pack = library.evidence_job(request).unwrap()(&status).unwrap();
    assert_eq!(pack.preview["matched"], 1);
    assert_eq!(pack.preview["context"], 2);
    let directory = tempfile::tempdir().unwrap();
    status
        .cancel
        .store(true, std::sync::atomic::Ordering::Relaxed);
    assert!(
        pack.save(&directory.path().join("failed.zip"), &status)
            .is_err()
    );
    assert_eq!(directory.path().read_dir().unwrap().count(), 0);
}
#[test]
fn marker_range_on_live_snapshot() {
    let mut library = Library::default();
    let id = library
        .pipe(std::io::Cursor::new(b"before\nduring\nafter\n"))
        .unwrap();
    for _ in 0..100 {
        if library.status()["files"][0]["live"]["nextLine"] == 4 {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
    let request = serde_json::from_value(
        json!({"scope":"markers","ids":[id],"boundaries":{id.to_string():[2,3]}}),
    )
    .unwrap();
    let pack = library.evidence_job(request).unwrap()(&happylog::ExportStatus::default()).unwrap();
    assert_eq!(pack.preview["total"], 1);
    assert_eq!(pack.preview["samples"][0]["text"], "during");
}
