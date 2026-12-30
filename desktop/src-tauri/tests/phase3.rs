use happylog::{Library, Rule};
use serde_json::{Value, json};
use std::{fs, thread, time::Duration};

fn fixtures(entries: &[(&str, &str)]) -> (tempfile::TempDir, Library) {
    let dir = tempfile::tempdir().unwrap();
    let mut library = Library::default();
    let paths = entries
        .iter()
        .map(|(name, data)| {
            let path = dir.path().join(name);
            fs::write(&path, data).unwrap();
            path
        })
        .collect();
    assert_eq!(library.add(paths).len(), entries.len());
    (dir, library)
}

fn run(library: &mut Library, token: u64, mut options: Value) -> Value {
    if options.get("ids").is_none() {
        options["ids"] = json!([1, 2]);
    }
    library
        .search(token, serde_json::from_value(options).unwrap())
        .unwrap();
    for _ in 0..3000 {
        let progress = library.poll_query(token).unwrap();
        if let Some(summary) = progress.get("summary") {
            assert_eq!(summary["errors"], json!([]));
            return summary.clone();
        }
        thread::sleep(Duration::from_millis(10));
    }
    panic!("query timed out")
}

use happylog::{ExportRequest, ExportStatus, ReportRequest, filter};

#[test]
fn range_export_respects_rank_order_and_rejects_stale_positions() {
    let data = (1..=140)
        .map(|line| format!("INFO item{line}\n"))
        .collect::<String>();
    let (_dir, mut library) = fixtures(&[("range.log", &data)]);
    run(&mut library, 55, json!({}));
    for token in [None, Some(55)] {
        let plan = || {
            library
                .export_plan(ExportRequest {
                    ids: vec![1],
                    token,
                    filtered: false,
                    selected: None,
                    partial: false,
                })
                .unwrap()
        };
        let selected = plan()
            .select_ranges(vec![[62, 65], [132, 135]], false)
            .unwrap();
        let preview = selected.preview().unwrap();
        assert_eq!(preview["total"], 6);
        assert_eq!(preview["first"]["line"], 63);
        let target = _dir.path().join(format!("selection-{token:?}.jsonl"));
        selected
            .save(&target, true, false, &ExportStatus::default())
            .unwrap();
        let lines = fs::read_to_string(target)
            .unwrap()
            .lines()
            .map(|record| {
                serde_json::from_str::<serde_json::Value>(record).unwrap()["line"]
                    .as_u64()
                    .unwrap()
            })
            .collect::<Vec<_>>();
        assert_eq!(lines, [63, 64, 65, 133, 134, 135]);
        assert!(plan().select_ranges(vec![[0, 10], [4, 6]], false).is_err());
        assert!(plan().select_ranges(vec![[0, 141]], false).is_err());
    }
}

#[test]
fn json_table_preserves_order_and_exports_masked_source_fields() {
    let (dir, mut library) = fixtures(&[(
        "source.jsonl",
        "{\"z\":1,\"request\":\"req09\",\"duration\":\"2s\",\"user\":{\"id\":42},\"password\":\"secret10\",\"a\":0}\n",
    )]);
    run(&mut library, 1, json!({"ids":[1]}));
    let plan = library
        .export_plan(ExportRequest {
            ids: vec![1],
            token: Some(1),
            filtered: true,
            selected: None,
            partial: false,
        })
        .unwrap();
    let preview = plan.preview().unwrap();
    let raw = preview["first"]["raw"].as_str().unwrap();
    assert!(raw.starts_with("{\"z\":1,\"request\""));
    assert!(!raw.contains("secret10"));
    let path = dir.path().join("fields.tsv");
    let columns = ["request", "duration", "user.id", "password"]
        .map(|key| format!("json:{key}"))
        .to_vec();
    plan.save_format(&path, "tsv", Some(columns), false, &ExportStatus::default())
        .unwrap();
    let text = fs::read_to_string(path).unwrap();
    assert!(text.starts_with("request\tduration\tuser.id\tpassword"));
    assert!(text.contains("req09\t2s\t42\t"));
    assert!(!text.contains("secret10"));
}
use std::io::Write;

#[test]
fn language_and_spans() {
    let (_dir, mut library) = fixtures(&[(
        "test.jsonl",
        "{\"message\":\"中文 Api.1\"}\n{\"message\":\"apix1\"}\n",
    )]);
    for (expression, count) in [
        ("message =~ \"中文|^api\"", 2),
        ("message !~ \"^api\"", 1),
        ("message ICONTAINS api", 2),
        ("message LIKE \"*Api.?\"", 1),
        ("message LIKE \"api.?\"", 0),
        ("message LIKE \"Api*\"", 0),
    ] {
        assert_eq!(
            run(&mut library, 1, json!({"expression":expression}))["count"],
            count
        );
    }
    let error = filter::validate("中文 =~ \"[\"").unwrap_err();
    assert_eq!((error.start, error.end), (6, 9));
    assert!(error.message.contains("正则"));
    let error = filter::validate("😀 = )").unwrap_err();
    assert_eq!((error.start, error.end), (4, 5));
    for invalid in [
        "| stats sum()",
        "| sort",
        "| stats count() | sort missing",
        "| stats avg(duration) by",
        "level =",
    ] {
        assert!(filter::validate(invalid).is_err())
    }
}

#[test]
fn incremental_matches_rebuild_with_filters_facets_and_hit_index() {
    let (dir, mut library) = fixtures(&[(
        "app.log",
        "2026-01-01 00:00:01 INFO service=api region=west\n",
    )]);
    library.follow(1, true).unwrap();
    wait(&mut library, 1);
    let options = json!({"ids":[1],"find":true,"text":"target","include":{"level":["INFO"]},"facet_fields":["region"]});
    run(&mut library, 41, options.clone());
    fs::OpenOptions::new().append(true).open(dir.path().join("app.log")).unwrap()
        .write_all(b"2026-01-01 00:00:00 INFO service=api region=west target\n2026-01-01 00:00:05 ERROR service=api region=south\n2026-01-01 00:00:04 INFO service=db region=east\n").unwrap();
    wait(&mut library, 4);
    let update = library.refresh_live_query(41).unwrap();
    assert_eq!(update["added"], 2);
    assert_eq!(library.query_page(41, 0, Some(0)).unwrap()["focus"], 1);
    assert_eq!(update["summary"], run(&mut library, 42, options));
}

#[test]
fn metrics_keep_the_original_query_across_batches_and_support_cancellation() {
    use std::sync::atomic::AtomicBool;
    let data = "2026-01-01 00:00:00 INFO service=api duration=20ms\n".repeat(2051);
    let (_dir, mut library) = fixtures(&[("metrics.log", &data)]);
    run(&mut library, 91, json!({}));
    let plan = library.prepare_metrics(91).unwrap();
    run(&mut library, 92, json!({"text":"not-found"}));
    assert!(library.prepare_metrics(91).is_err());
    let result = plan.run("duration", None, 10, &AtomicBool::new(true));
    assert!(result.unwrap_err().contains("取消"));
    let metrics =
        std::thread::spawn(move || plan.run("duration", None, 10, &AtomicBool::new(false)))
            .join()
            .unwrap()
            .unwrap();
    assert_eq!(metrics["sample"]["matched"], 2051);
}

#[test]
fn metrics_are_bounded_complete_and_rank_slow_requests_independently() {
    let mut rows = (1..=100)
        .map(|index| {
            json!({
                "time":"2026-01-01T00:00:01Z","service":"common","kind":"http","method":"GET",
                "route":"/orders/{id}","status":if index <= 3 { 500 } else { 200 },"duration_ms":10
            })
            .to_string()
        })
        .collect::<Vec<_>>();
    rows.push(json!({"time":"2026-01-01T00:00:01Z","service":"rare-slow","kind":"sql","status":200,"duration_ms":5000,"sql":"SELECT slow"}).to_string());
    rows.push(json!({"time":"2026-01-01T00:00:01Z","service":"common","kind":"http","method":"GET","route":"/orders/{id}"}).to_string());
    let data = rows.join("\n");
    let (_dir, mut library) = fixtures(&[("metrics.jsonl", &data)]);
    run(&mut library, 93, json!({}));
    let metrics = library.query_metrics(93, "duration", None, 1).unwrap();
    assert_eq!(metrics["groups"][0]["label"], "rare-slow");
    assert_eq!(metrics["groups"][0]["count"], 1);
    assert_eq!(metrics["groups"][0]["p95"], 5000.);
    assert_eq!(metrics["slowest"][0]["service"], "rare-slow");
    assert_eq!(metrics["slowest"][0]["value"], 5000.);
    assert_eq!(metrics["sample"]["matched"], 102);
    assert_eq!(metrics["sample"]["valid"], 101);
    assert_eq!(metrics["sample"]["missing"], 1);
    assert_eq!(metrics["sample"]["incomplete"], true);
    assert_eq!(metrics["histogram"]["buckets"][2]["count"], 100);
    assert_eq!(metrics["histogram"]["buckets"][10]["count"], 1);
    assert_eq!(metrics["heatmap"]["cells"][0][0], 100);
    assert_eq!(metrics["heatmap"]["cells"][0][3], 1);
    assert_eq!(
        metrics["operations"]["http"][0]["label"],
        "GET /orders/{id}"
    );
    assert_eq!(metrics["operations"]["sql"][0]["label"], "SELECT slow");
    assert_eq!(metrics["outcomes"]["total"]["total"], 102);
    assert_eq!(metrics["outcomes"]["total"]["known"], 100);
    assert_eq!(metrics["outcomes"]["total"]["failed"], 3);

    let empty = "{\"time\":\"2026-01-01T00:00:01Z\",\"service\":\"empty\",\"level\":\"INFO\",\"message\":\"no duration\"}\n";
    let (_dir, mut library) = fixtures(&[("empty.jsonl", empty)]);
    run(&mut library, 94, json!({}));
    let metrics = library.query_metrics(94, "duration", None, 10).unwrap();
    assert_eq!(metrics["sample"]["valid"], 0);
    assert_eq!(metrics["bins"][0]["avg"], Value::Null);
    assert_eq!(metrics["groups"], json!([]));
    assert_eq!(metrics["slowest"], json!([]));
    assert!(metrics["operations"]["http"].as_array().unwrap().is_empty());
    assert_eq!(metrics["outcomes"]["bins"][0]["failure_rate"], Value::Null);
}

#[test]
fn pipeline_facets_and_metrics() {
    let data=(1..=40).map(|index|{
    let row=json!({"time":"2026-01-01T00:00:01Z","status":200,"duration_ms":index,"service":if index>30{"other"}else{"app"},"request":{"id":format!("Id-{index:02}")},"token":"topsecret","bytes":index});
    format!("{row}\n")
 }).collect::<String>();
    let (dir, mut library) = fixtures(&[("data.jsonl", &data)]);
    let expression = "| stats count(), avg(duration), p95(duration), max(duration) by service, status | sort desc";
    let summary = run(
        &mut library,
        10,
        json!({"facet_fields":["request.id","token"],"expression":expression}),
    );
    assert_eq!(summary["statsTable"]["groups"], 2);
    assert_eq!(
        summary["statsTable"]["rows"][0],
        json!(["app", "200", 30, 15.5, 29.0, 30.0])
    );
    assert_eq!(
        summary["facets"]["request.id"].as_array().unwrap().len(),
        25
    );
    assert!(
        summary["knownFields"]
            .as_array()
            .unwrap()
            .contains(&json!("request.id"))
    );
    assert_eq!(
        library.facet_values(10, "request.id", "id-40", 50).unwrap(),
        json!([["Id-40", 1]])
    );
    assert!(!summary.to_string().contains("topsecret"));
    assert_eq!(
        library.facet_values(10, "token", "", 50).unwrap(),
        json!([["••••", 40]])
    );
    let metrics = library.query_metrics(10, "bytes", None, 1).unwrap();
    let bin = &metrics["bins"][0];
    assert_eq!(
        json!([bin["p50"], bin["p95"], bin["p99"]]),
        json!([20., 38., 40.])
    );
    assert_eq!(metrics["groups"][0]["count"], 10);
    assert_eq!(metrics["groups"][0]["label"], "other");
    assert_eq!(metrics["groups"][0]["p95"], 40.);
    assert_eq!(metrics["groups_total"], 2);
    assert_eq!(metrics["slowest"][0]["value"], 40.);
    let global = run(
        &mut library,
        11,
        json!({"expression":"duration <= 10 | stats count(bytes) as n, min(bytes), sum(bytes), p50(bytes), p99(bytes) | sort n asc"}),
    );
    assert_eq!(
        global["statsTable"]["rows"][0],
        json!([10, 1., 55., 5., 10.])
    );
    let path = dir.path().join("view.happylog");
    library
        .save_workspace(
            &path,
            json!({"query":{"expression":expression},"facetFields":["request.id"]}),
        )
        .unwrap();
    assert_eq!(
        library.open_workspace(&path).unwrap()["view"]["facetFields"][0],
        "request.id"
    );
}

#[test]
fn trace_tree_across_pages() {
    let mut rows = vec![];
    for (span, parent, finish, ms) in [
        ("root", "", 100, 100),
        ("api", "root", 60, 50),
        ("db", "root", 80, 50),
        ("child", "api", 30, 25),
        ("orphan", "absent", 100, 1),
        ("dup", "", 10, 1),
        ("dup", "", 11, 1),
        ("ambiguous", "dup", 15, 1),
        ("a", "b", 110, 1),
        ("b", "a", 110, 1),
    ] {
        rows.push(json!({"trace":"trace","span_id":span,"parentSpanId":parent,"time":format!("2026-01-01T00:00:00.{finish:03}Z"),"duration_ms":ms,"message":"token=secret123"}).to_string())
    }
    for index in 0..70 {
        rows.push(
            json!({"time":"2026-01-01T00:00:00.050Z","trace":"trace","span":index}).to_string(),
        )
    }
    let (_dir, mut library) = fixtures(&[("data.jsonl", &rows.join("\n"))]);
    let summary = run(&mut library, 1, json!({"related":"trace"}));
    let tree = summary["tree"].as_array().unwrap();
    assert_eq!(tree.len(), 80);
    let node = |span: &str| tree.iter().find(|item| item["span"] == span).unwrap();
    assert_eq!(node("child")["depth"], 2);
    assert_eq!(node("root")["child_union_ms"], 70.);
    assert_eq!(node("root")["self_ms"], 30.);
    assert_eq!(node("child")["clock_skew"], true);
    assert_eq!(node("ambiguous")["parents"], 2);
    assert_eq!(node("orphan")["orphan"], true);
    assert_eq!(node("a")["cycle"], true);
    assert!(!summary.to_string().contains("secret123"));
}

#[test]
fn gateway_database_interval_union_regression() {
    let gateway = fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../examples/gateway.jsonl"
    ))
    .unwrap();
    let database = fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../examples/database.log"
    ))
    .unwrap();
    let (_dir, mut library) = fixtures(&[("gateway.jsonl", &gateway), ("database.log", &database)]);
    let summary = run(&mut library, 91, json!({"related":"A002"}));
    let tree = summary["tree"].as_array().unwrap();
    assert_eq!(tree.len(), 3);
    let root = tree.iter().find(|node| node["span"] == "R1").unwrap();
    assert_eq!(root["record_type"], "span");
    assert_eq!(root["ms"], 5000.);
    assert_eq!(root["child_union_ms"], 4200.);
    assert_eq!(root["self_ms"], 800.);
    assert_eq!(root["start_source"], "inferred");
    let sql1 = tree.iter().find(|node| node["span"] == "S1").unwrap();
    let sql2 = tree.iter().find(|node| node["span"] == "S2").unwrap();
    assert_eq!(sql1["start_source"], "reported");
    assert_eq!(sql2["start_source"], "reported");
    assert_eq!(sql1["ms"], 4200.);
    assert_eq!(sql2["ms"], 2400.);
    assert_eq!(summary["trace_analysis"]["elapsed_ms"], 5000.);
    let coverage = summary["trace_analysis"]["coverage"].as_array().unwrap();
    let report = coverage
        .iter()
        .find(|row| row["service"] == "report")
        .unwrap();
    let db = coverage.iter().find(|row| row["service"] == "db").unwrap();
    assert_eq!(report["union_ms"], 5000.);
    assert_eq!(report["coverage_pct"], 100.);
    assert_eq!(db["union_ms"], 4200.);
    assert_eq!(db["coverage_pct"], 84.);
    assert_eq!(db["total_ms"], 6600.);
    assert_eq!(summary["trace_analysis"]["quality"]["inferred_start"], 1);
    assert_eq!(summary["trace_analysis"]["quality"]["clock_skew"], 0);
}

#[test]
fn trace_profile_separates_points_annotations_and_incomplete_spans() {
    let rows = [
        json!({"time":"2026-01-01T00:00:10Z","trace":"quality","span":"root","kind":"http","duration_ms":10000,"service":"api","message":"root"}),
        json!({"time":"2026-01-01T00:00:10Z","trace":"quality","span":"note","kind":"annotation","service":"api","message":"deploy"}),
        json!({"time":"2026-01-01T00:00:10Z","trace":"quality","span":"orphan","parent":"missing","kind":"sql","duration_ms":2000,"service":"db","message":"orphan"}),
        json!({"time":"2026-01-01T00:00:10Z","trace":"quality","span":"untimed","parent":"root","kind":"sql","service":"db","message":"untimed"}),
        json!({"time":"2026-01-01T00:00:10Z","trace":"quality","message":"point","service":"api"}),
    ].into_iter().map(|row| row.to_string()).collect::<Vec<_>>().join("\n");
    let (_dir, mut library) = fixtures(&[("quality.jsonl", &rows)]);
    let summary = run(&mut library, 92, json!({"related":"quality"}));
    let tree = summary["tree"].as_array().unwrap();
    let node = |span: &str| tree.iter().find(|node| node["span"] == span).unwrap();
    assert_eq!(node("root")["record_type"], "span");
    assert_eq!(node("note")["record_type"], "annotation");
    assert_eq!(node("untimed")["record_type"], "span");
    assert_eq!(node("untimed")["missing_duration"], true);
    assert_eq!(node("root")["self_coverage_complete"], false);
    assert_eq!(node("root")["self_ms"], 10000.);
    let quality = &summary["trace_analysis"]["quality"];
    assert_eq!(quality["timed"], 2);
    assert_eq!(quality["events"], 1);
    assert_eq!(quality["annotations"], 1);
    assert_eq!(quality["missing_duration"], 1);
    assert_eq!(quality["orphan"], 1);
    assert_eq!(quality["untimed_children"], 1);
}

#[test]
fn comparison() {
    let row = |trace: &str, second: u32, message: &str| {
        format!(
            "{}\n",
            json!({"trace":trace,"service":"api","level":"ERROR","duration_ms":second,"time":format!("2026-01-01T00:00:0{second}Z"),"message":format!("{message} password=hide123")})
        )
    };
    let left = row("a", 1, "Timeout");
    let right = row("b", 2, "Timeout") + &row("b", 3, "Timeout") + &row("b", 4, "MissingError");
    let (_dir, library) = fixtures(&[("a.jsonl", &left), ("b.jsonl", &right)]);
    for args in [
        json!({"mode":"sources","left_ids":[1],"right_ids":[2]}),
        json!({"mode":"traces","left_trace":"a","right_trace":"b"}),
        json!({"mode":"ranges","ids":[1,2],"left_range":[1767225600000000i64,1767225602000000i64],"right_range":[1767225602000000i64,1767225605000000i64]}),
    ] {
        let diff = library
            .compare_logs(serde_json::from_value(args).unwrap())
            .unwrap();
        assert_eq!(diff["right"]["errors"], 3);
        assert_eq!(diff["timeline"]["right"]["events"][2]["rel_ms"], 2000.);
        assert_eq!(diff["stages"][0]["bottleneck"], true);
        for status in ["new", "surge"] {
            assert!(
                diff["pattern_diff"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|row| row["status"] == status)
            )
        }
        assert!(!diff.to_string().contains("hide123"));
    }
}

fn wait(library: &mut Library, expected: usize) -> Value {
    for _ in 0..500 {
        let state = library.status()["files"][0]["live"].clone();
        if state["received"] == expected {
            return state;
        }
        thread::sleep(Duration::from_millis(10))
    }
    panic!("live timeout: {}", library.status())
}
#[test]
fn live_encoding_switch_replays_file_and_preserves_recording_on_failure() {
    let (dir, mut library) = fixtures(&[("response.log", "")]);
    let path = dir.path().join("response.log");
    library.follow(1, false).unwrap();
    let mut file = fs::OpenOptions::new().append(true).open(&path).unwrap();
    file.write_all(&encoding_rs::GB18030.encode("INFO 请求(或处理)成功\n").0)
        .unwrap();
    assert_eq!(wait(&mut library, 1)["fileFollow"], true);
    let switch = |library: &mut Library, encoding: &str| {
        library.update(
            1,
            "reencode",
            Some(Rule {
                encoding: encoding.into(),
                ..Default::default()
            }),
        )
    };
    library
        .stream_action(1, "record", Some(dir.path().join("copy.log")))
        .unwrap();
    assert!(switch(&mut library, "gb18030").is_err());
    assert_eq!(library.status()["files"][0]["live"]["recording"], true);
    library.stream_action(1, "finish", None).unwrap();
    assert!(switch(&mut library, "invalid").is_err());
    assert_eq!(library.status()["files"][0]["encoding"], "UTF-8");
    switch(&mut library, "gb18030").unwrap();
    wait(&mut library, 1);
    assert_eq!(
        library.view(&[1], 0, false).unwrap()[0]["raw"],
        "INFO 请求(或处理)成功"
    );
    file.write_all(&encoding_rs::GB18030.encode("INFO 后续日志\n").0)
        .unwrap();
    wait(&mut library, 2);
    assert_eq!(
        library.view(&[1], 0, false).unwrap()[1]["raw"],
        "INFO 后续日志"
    );
    switch(&mut library, "").unwrap();
    wait(&mut library, 2);
    assert_eq!(library.status()["files"][0]["rule"]["encoding"], "");
}

#[test]
fn follow_encodings_rotate_and_refresh() {
    for encoding in ["gb18030", "utf-16le", "utf-16be"] {
        let (dir, mut library) = fixtures(&[("app.log", "")]);
        let path = dir.path().join("app.log");
        let encode = |text: &str| match encoding {
            "gb18030" => encoding_rs::GB18030.encode(text).0.into_owned(),
            "utf-16le" => text.encode_utf16().flat_map(u16::to_le_bytes).collect(),
            _ => text.encode_utf16().flat_map(u16::to_be_bytes).collect(),
        };
        fs::write(&path, encode("INFO 测试\n")).unwrap();
        library
            .update(
                1,
                "reload",
                Some(Rule {
                    encoding: encoding.into(),
                    ..Default::default()
                }),
            )
            .unwrap();
        library.set_live_limits(100000, 64 * 1024 * 1024).unwrap();
        library.follow(1, true).unwrap();
        assert_eq!(wait(&mut library, 1)["maxRows"], 100000);
        run(
            &mut library,
            1,
            json!({"expression":"level = INFO","ids":[1]}),
        );
        let mut file = fs::OpenOptions::new().append(true).open(&path).unwrap();
        let data = encode("WARN 排除\nINFO 追加\n");
        file.write_all(&data[..1]).unwrap();
        thread::sleep(Duration::from_millis(40));
        file.write_all(&data[1..]).unwrap();
        wait(&mut library, 3);
        let update = library.refresh_live_query(1).unwrap();
        assert_eq!(update["added"], 1);
        assert_eq!(update["summary"]["count"], 2);
        assert_eq!(library.refresh_live_query(1).unwrap()["added"], 0);
        assert_eq!(
            library.query_page(1, 0, None).unwrap()["rows"][1]["raw"],
            "INFO 追加"
        );
        fs::rename(&path, dir.path().join("old.log")).unwrap();
        fs::write(&path, encode("INFO 新文件\n")).unwrap();
        assert_eq!(wait(&mut library, 4)["rotations"], 1);
        assert_eq!(library.refresh_live_query(1).unwrap()["incremental"], false);
        run(&mut library, 2, json!({}));
        library.stream_action(1, "clear", None).unwrap();
        assert_eq!(library.refresh_live_query(2).unwrap()["incremental"], false);
    }
}
#[test]
fn eviction_falls_back() {
    let (dir, mut library) = fixtures(&[("app.log", "INFO start\n")]);
    library.follow(1, true).unwrap();
    wait(&mut library, 1);
    run(&mut library, 1, json!({}));
    library.set_live_limits(1, 1).unwrap();
    fs::OpenOptions::new()
        .append(true)
        .open(dir.path().join("app.log"))
        .unwrap()
        .write_all(&b"row\n".repeat(50000))
        .unwrap();
    assert_eq!(wait(&mut library, 50001)["evicted"], 1);
    assert_eq!(library.refresh_live_query(1).unwrap()["incremental"], false);
}

#[test]
fn safe_exports() {
    let (dir, mut library) = fixtures(&[(
        "data.log",
        "INFO before token=secret10\nERROR service=api <script> password=secret11\nINFO after Authorization: Bearer secret12\n",
    )]);
    run(&mut library, 1, json!({"ids":[1]}));
    let plan = library
        .export_plan(ExportRequest {
            ids: vec![1],
            token: Some(1),
            filtered: true,
            selected: None,
            partial: false,
        })
        .unwrap();
    for format in ["csv", "tsv"] {
        let path = dir.path().join(format);
        plan.save_format(
            &path,
            format,
            Some(vec!["level".into(), "message".into()]),
            false,
            &ExportStatus::default(),
        )
        .unwrap();
        let text = fs::read_to_string(&path).unwrap();
        assert!(text.starts_with(if format == "csv" {
            "\u{feff}level,message"
        } else {
            "level\tmessage"
        }));
        assert!(!text.contains("secret"));
    }
    for (token, options) in [
        (2, json!({"analysis":{"kind":"errors"}})),
        (3, json!({"cluster":true})),
    ] {
        run(&mut library, token, options);
        for format in ["csv", "json"] {
            let path = dir.path().join(format!("{token}.{format}"));
            assert_eq!(library.export_analysis(token, &path, format).unwrap(), 1);
            let text = fs::read_to_string(&path).unwrap();
            assert!(!text.contains("secret"));
            assert_eq!(text.starts_with('\u{feff}'), format == "csv");
            assert!(library.export_analysis(token, &path, format).is_err());
        }
    }
    for format in ["md", "html"] {
        let path = dir.path().join(format);
        let request = || -> ReportRequest {
            serde_json::from_value(json!({"ids":[1],"token":1,"format":format,"title":"<script> & \"'","conditions":["level = ERROR"],"bookmarks":[{"id":1,"line":2,"note":"备注 token=secret13"}]})).unwrap()
        };
        library.export_report(request(), &path).unwrap();
        assert!(library.export_report(request(), &path).is_err());
        let text = fs::read_to_string(&path).unwrap();
        for required in [
            "异常聚类",
            "备注",
            "level = ERROR",
            "before",
            "after",
            "&lt;script&gt;",
        ] {
            assert!(text.contains(required), "{text}")
        }
        assert!(!text.contains("secret") && !text.contains("<script>"));
    }
}
