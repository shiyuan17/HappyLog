use happylog::Library;
use serde_json::{Value, json};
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
