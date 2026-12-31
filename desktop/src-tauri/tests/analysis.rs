use happylog::Library;
use serde_json::{Value, json};
use std::{
    fs, thread,
    time::{Duration, Instant},
};

fn run(library: &mut Library, token: u64, mut query: Value) -> (Value, Value) {
    query["ids"] = json!([1, 2]);
    library
        .search(token, serde_json::from_value(query).unwrap())
        .unwrap();
    let start = Instant::now();
    loop {
        let state = library.poll_query(token).unwrap();
        if state["summary"].is_object() {
            return (
                state["summary"].clone(),
                library.query_page(token, 0, None).unwrap()["rows"].clone(),
            );
        }
        assert!(start.elapsed() < Duration::from_secs(10));
        thread::sleep(Duration::from_millis(2))
    }
}

#[test]
fn long_records_are_not_source_failures_and_full_search_crosses_chunks() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("mixed.log");
    let mut raw = String::from(
        "2026-01-01 10:00:00,001 INFO ID:84 Time:113 Res:{\"StatusCode\":200,\"Data\":\"",
    );
    raw.push_str(&"a".repeat(17 * 65536 - raw.len() - 1));
    raw.push_str("跨块match\"}\r\n");
    let bytes = raw.len();
    raw.push_str("2026-01-01 10:00:00,002 ERROR broken\n");
    fs::write(&path, raw).unwrap();
    let mut library = Library::default();
    library.add(vec![path]);
    for (token, query, selected, count) in [
        (1, json!({"cluster":true}), 0, 1),
        (2, json!({"cluster":{"scope":"all"}}), 1, 2),
        (3, json!({"text":"跨块match"}), 0, 0),
        (4, json!({"text":"跨块MATCH","full_text":true}), 1, 1),
        (5, json!({"include":{"level":["ERROR"]}}), 0, 1),
        (6, json!({}), 1, 2),
    ] {
        let (summary, _) = run(&mut library, token, query);
        assert_eq!(summary["errors"], json!([]));
        assert_eq!(summary["count"], count, "query {token}");
        let stats = &summary["truncations"]["1"];
        assert_eq!(stats["total"], 1, "query {token}");
        assert_eq!(stats["selected"], selected);
        assert_eq!(stats["examples"][0]["bytes"], bytes);
        assert_eq!(stats["examples"][0]["line"], 1);
    }
    let event = &library.query_page(6, 0, None).unwrap()["rows"][0];
    assert_eq!(event["fields"]["status"], "200");
    assert_eq!(event["trace"], "84");
    assert_eq!(event["ms"], 113.0);
}

#[test]
fn api_routes_reasons_and_adjacent_failure_evidence() {
    let mut library = Library::default();
    library
        .add_paste(
            None,
            r#"2026-01-01 11:00:00,000 ERROR WebApi:https://example.org/orders/12?token=secret
Result:{"StatusCode":500,"Info":"写入失败","ErrorCode":"E1"}
Time:123
2026-01-01 11:00:00,003 ERROR 保存失败
2026-01-01 11:00:00,010 ERROR WebApi:https://example.org/orders/43
返回结果：{"StatusCode":500,"Info":"写入失败","ErrorCode":"E1"}
2026-01-01 11:00:00,020 ERROR WebApi:https://example.org/orders/99
Result:{"StatusCode":500,"Info":"读取失败","ErrorCode":"E1"}
2026-01-01 11:00:00,030 ERROR WebApi:https://example.org/items/43
Result:{"StatusCode":500,"Info":"写入失败","ErrorCode":"E1"}
2026-01-01 11:00:00,040 ERROR 查找失败
2026-01-01 11:00:00,041 INFO independent
Time:222"#
                .into(),
        )
        .unwrap();
    let (report, rows) = run(&mut library, 1, json!({"cluster":true}));
    assert_eq!(report["count"], 6);
    assert_eq!(report["groups"], 5);
    assert_eq!(report["linkedPairs"], 1);
    let groups = library.cluster_page(1, 0, None).unwrap();
    assert_eq!(groups[0]["total"], 2);
    let message = groups[0]["message"].as_str().unwrap();
    assert!(
        message.contains("/orders/{id}")
            && message.contains("写入失败")
            && !message.contains("secret")
    );
    let row = rows
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["line"] == 1)
        .unwrap();
    assert_eq!(row["end"], 3);
    assert_eq!(row["linkedLine"], 4);
    assert_eq!(row["ms"], 123.0);
    assert_eq!(run(&mut library, 2, json!({})).0["count"], 8);
}

#[test]
fn cluster_bins_round_trip_as_integer_query_ranges() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("bins.jsonl");
    let logs = ["00.000000", "00.025001", "01.000017"].map(|seconds| {
        json!({"level":"ERROR","message":"timeout","timestamp":format!("2026-01-01T00:00:{seconds}Z")}).to_string()
    });
    fs::write(&file, logs.join("\n")).unwrap();
    let mut library = Library::default();
    library.add(vec![file]);
    let settings = json!({"normalize":true,"scope":"errors","similarity":0.5});
    assert_eq!(
        run(&mut library, 1, json!({"cluster":settings})).0["groups"],
        1
    );
    let groups = library.cluster_page(1, 0, None).unwrap();
    let group = groups[0]["id"].as_u64().unwrap() as usize;
    let bins = library.cluster_page(1, 0, Some(group)).unwrap();
    assert_eq!(bins[0]["until"], bins[1]["from"]);
    assert_eq!(bins[39]["until"], groups[0]["last"].as_i64().unwrap() + 1);
    for index in [0, 1, 39] {
        let bin = &bins[index];
        assert_eq!(bin["count"], 1);
        let query = json!({"cluster":settings,"range":[bin["from"],bin["until"]]});
        assert_eq!(run(&mut library, 2 + index as u64, query).0["count"], 1);
    }
}

#[test]
fn grouped_errors_keep_codes_and_members() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("errors.jsonl");
    let logs=(0..70).map(|index|json!({"level":"ERROR","service":"test","trace":index.to_string(),"message":format!("timeout {} from 10.1.0.{index} uuid 6fb282ea-189e-4b1e-8392-{index:012}",if index<67{504}else{502})}).to_string()).collect::<Vec<_>>();
    fs::write(&file, logs.join("\n")).unwrap();
    let mut library = Library::default();
    library.add(vec![file]);
    assert_eq!(
        run(&mut library, 1, json!({"cluster":false})).0["groups"],
        70
    );
    assert_eq!(
        library
            .cluster_page(1, 64, None)
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        6
    );
    assert_eq!(run(&mut library, 2, json!({"cluster":true})).0["groups"], 2);
    let groups = library.cluster_page(2, 0, None).unwrap();
    assert_eq!(groups[0]["total"], 67);
    assert_eq!(groups[0]["traces"], 67);
    assert_eq!(groups[1]["start"], 67);
    assert_eq!(
        library.query_page(2, 67, None).unwrap()["rows"][0]["line"],
        68
    );
}
#[test]
fn structured_error_codes_and_bookmark_export_are_preserved() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("faults.jsonl");
    let records=[("E1",502),("E1",504),("E2",502),("E1",502)].map(|(code,status)|{
        json!({"level":"ERROR","message":"failed password=private_value","errorCode":code,"status":status}).to_string()
    });
    fs::write(&path, records.join("\n")).unwrap();
    let mut library = Library::default();
    library.add(vec![path]);
    let (report, rows) = run(&mut library, 1, json!({"cluster":true}));
    assert_eq!(report["groups"], 3);
    let groups = library.cluster_page(1, 0, None).unwrap();
    assert_eq!(groups[0]["total"], 2);
    assert!(!groups.to_string().contains("private_value"));
    assert!(!rows.to_string().contains("private_value"));
    let (report, _) = run(&mut library, 2, json!({"pins":[[1,1],[1,4]]}));
    assert_eq!(report["count"], 2);
    let plan = library
        .export_plan(happylog::ExportRequest {
            ids: vec![1],
            filtered: true,
            token: Some(2),
            selected: None,
            partial: false,
        })
        .unwrap();
    let target = dir.path().join("bookmarks.jsonl");
    assert_eq!(
        plan.save(&target, true, false, &happylog::ExportStatus::default())
            .unwrap(),
        2
    );
    let output = fs::read_to_string(target).unwrap();
    assert!(!output.contains("private_value"));
    assert_eq!(
        output
            .lines()
            .map(|line| serde_json::from_str::<Value>(line).unwrap()["line"].clone())
            .collect::<Vec<_>>(),
        vec![1, 4]
    );
}
fn sample() -> Library {
    let mut library = Library::default();
    library.add(vec![
        "../examples/gateway.jsonl".into(),
        "../examples/database.log".into(),
    ]);
    library
}
#[test]
fn baseline_and_trace_return() {
    let mut library = sample();
    let (_, original) = run(&mut library, 1, json!({"include":{"level":["ERROR"]}}));
    let (report, rows) = run(&mut library, 2, json!({"analysis":{"kind":"sql"}}));
    let stats = &report["stats"];
    assert_eq!(stats["valid"], 3);
    assert_eq!(stats["slow"], 2);
    assert_eq!(stats["sum"], 6600.8);
    assert_eq!(stats["p50"], 2400.);
    assert_eq!(stats["p95"], 4200.);
    assert_eq!(stats["p99"], 4200.);
    assert_eq!(rows[0]["end"], 2);
    let (http, _) = run(&mut library, 3, json!({"analysis":{"kind":"http"}}));
    assert_eq!(http["groups"].as_array().unwrap().len(), 1);
    assert_eq!(http["stats"]["average"], 2560.);
    assert_eq!(http["stats"]["failed"], 1.);
    assert_eq!(http["stats"]["known"], 3.);
    assert_eq!(http["stats"]["client"], 1);
    assert_eq!(http["stats"]["server"], 1);
    assert_eq!(http["stats"]["valid"], 2);
    let (linked, trace) = run(&mut library, 4, json!({"related":"A002"}));
    assert_eq!(linked["indexed"], true);
    assert_eq!(trace.as_array().unwrap().len(), 3);
    assert_eq!(trace[0]["ms"], 2400.);
    assert_eq!(library.query_page(1, 0, None).unwrap()["rows"], original);
    let (http, _) = run(
        &mut library,
        5,
        json!({"analysis":{"kind":"http","threshold":5001},"include":{"level":["ERROR"]}}),
    );
    assert_eq!(http["events"], 1);
    assert_eq!(http["stats"]["slow"], 0);
}
#[test]
fn method_groups_and_duration_rule() {
    let mut library = sample();
    let rule = happylog::Rule {
        unit: "ms".into(),
        format: "jsonl".into(),
        ..Default::default()
    };
    library.update(1, "reload", Some(rule)).unwrap();
    let (mapped, _) = run(&mut library, 8, json!({"analysis":{"kind":"http"}}));
    assert_eq!(mapped["stats"]["average"], 1940.);
    assert_eq!(mapped["stats"]["slow"], 1);
    assert_eq!(mapped["stats"]["valid"], 3);
    let path = std::env::temp_dir().join(format!("happy-http-{}.log", std::process::id()));
    fs::write(&path,"method=GET path=/reports?op=read status=504 timeout=true duration_ms=0\nmethod=POST path=/reports status=404 duration_ms=100\nmethod=GET path=/reports?op=list duration_ms=150").unwrap();
    let mut library = Library::default();
    library.add(vec![path.clone()]);
    let (http, _) = run(&mut library, 9, json!({"analysis":{"kind":"http"}}));
    assert_eq!(http["groups"].as_array().unwrap().len(), 2);
    assert_eq!(http["stats"]["failed"], 1.);
    assert_eq!(http["stats"]["known"], 2.);
    fs::remove_file(path).unwrap();
}

#[test]
fn full_request_across_pages() {
    for count in [65, 1001] {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("request.jsonl");
        let mut input = String::new();
        for index in 0..count {
            let row = json!({"ts":if index==0 {"2026-03-01T10:00:00Z"} else {"2026-03-01T10:00:01Z"},
                "level":if index==count-1 {"ERROR"} else {"INFO"},"trace":"many","span":index.to_string(),
                "parent":if index==0 {""} else {"0"},"duration_ms":if index==0 {2000} else {100}});
            input.push_str(&format!("{row}\n"));
        }
        fs::write(&path, input).unwrap();
        let mut library = Library::default();
        library.add(vec![path]);
        run(&mut library, 1, json!({"sort":"time"}));
        run(&mut library, 2, json!({"analysis":{"kind":"sql"}}));
        let (summary, _) = run(&mut library, 3, json!({"related":"many"}));
        let last = library.query_page(3, count - 1, None).unwrap();
        assert_eq!(last["rows"][0]["parentMs"], 2000.);
        assert_eq!(
            summary["until"].as_i64().unwrap() - summary["from"].as_i64().unwrap(),
            3_000_000
        );
        for target in [
            json!({"kind":"next","position":0}),
            json!({"kind":"line","id":1,"line":count}),
            json!({"kind":"previous","position":0}),
        ] {
            assert_eq!(library.locate(1, target).unwrap(), count - 1);
        }
    }
}
#[test]
fn builtin_and_custom_concurrent() {
    let mut library = Library::default();
    library.add(vec!["../../phase1/fixtures/java.txt".into()]);
    let (report, builtin) = run(&mut library, 11, json!({"analysis":{"kind":"sql"}}));
    assert_eq!(report["stats"]["paired"], 2);
    assert_eq!(builtin[0]["ms"], 4200.);
    assert_eq!(builtin[1]["ms"], 2400.);
    let (_, custom) = run(
        &mut library,
        12,
        json!({"analysis":{"kind":"sql","keys":"trace,span","begin":"BEGIN","end":"END"}}),
    );
    assert_eq!(custom, builtin);
    let (report, rows) = run(
        &mut library,
        13,
        json!({"text":"END","analysis":{"kind":"sql"}}),
    );
    assert_eq!(report["events"], 2);
    assert_eq!(rows[0]["call"]["start"]["inScope"], false);
    let (http, _) = run(&mut library, 14, json!({"analysis":{"kind":"http"}}));
    assert_eq!(http["count"], 0);
}
#[test]
fn mapped_composite_key() {
    let mut library = Library::default();
    library.add(vec!["../../phase1/fixtures/custom.txt".into()]);
    let rule = happylog::Rule {
        pattern: r"^[^|]+\|(?P<tenant>[^|]+)\|(?P<request>[^|]+)\|(?P<operation>[^|]+)\|".into(),
        ..Default::default()
    };
    library.update(1, "reload", Some(rule)).unwrap();
    let (report, rows) = run(
        &mut library,
        15,
        json!({"analysis":{"kind":"sql","begin":"begin$","end":"end$","keys":"tenant,request,operation"}}),
    );
    assert_eq!(report["stats"]["paired"], 2);
    assert_eq!(report["stats"]["pending"], 1);
    assert_eq!(rows[0]["ms"], 500.);
    assert_eq!(rows[1]["ms"], 200.);
}
#[test]
fn out_of_order_duplicate_and_orphan() {
    let dir = std::env::temp_dir();
    let first = dir.join(format!("happy-pair-{}.log", std::process::id()));
    let second = first.with_extension("txt");
    fs::write(&first,"10:00:01 trace=A span=1 END\n10:00:01 trace=A span=2 END\n10:00:02 trace=A span=2 END\n10:00:02 trace=B span=4 END").unwrap();
    fs::write(&second,"10:00:00 trace=A span=1 BEGIN sql=SELECT 1\n10:00:00 trace=A span=2 BEGIN sql=SELECT 2\n10:00:00 trace=A span=3 BEGIN sql=SELECT 3").unwrap();
    let mut library = Library::default();
    library.add(vec![first.clone(), second.clone()]);
    let (report, rows) = run(&mut library, 21, json!({"analysis":{"kind":"sql"}}));
    assert_eq!(report["stats"]["valid"], 1);
    assert_eq!(report["stats"]["pending"], 3);
    assert_eq!(rows[0]["ms"], 1000.);
    assert_eq!(rows[0]["call"]["start"]["id"], 2);
    fs::remove_file(first).unwrap();
    fs::remove_file(second).unwrap();
}
#[test]
fn conflicts_zero_and_microseconds() {
    let path = std::env::temp_dir().join(format!("happy-durations-{}.log", std::process::id()));
    fs::write(&path,"SQL 超时\n10:00:00 INFO start=10:00:00 sql=SELECT 0\n10:00:01 INFO start=10:00:02 sql=SELECT 1\n10:00:02 INFO start=10:00:00 took=4ms sql=SELECT 2\n10:00:03 INFO cost=800μs sql=SELECT 3\n10:00:04 INFO sql=SELECT 4").unwrap();
    let mut library = Library::default();
    library.add(vec![path.clone()]);
    let (report, _) = run(&mut library, 31, json!({"analysis":{"kind":"sql"}}));
    assert_eq!(report["stats"]["valid"], 2);
    assert_eq!(report["stats"]["total"], 5);
    assert_eq!(report["stats"]["sum"], 0.8);
    assert_eq!(report["stats"]["pending"], 1);
    let (report, _) = run(
        &mut library,
        32,
        json!({"analysis":{"kind":"sql","authority":"interval","group":"template"}}),
    );
    assert_eq!(report["stats"]["valid"], 3);
    assert_eq!(report["stats"]["max"], 2000.);
    assert_eq!(report["groups"].as_array().unwrap().len(), 1);
    fs::remove_file(path).unwrap();
}

#[test]
fn drain_converging_templates_keep_all_members() {
    let mut library = Library::default();
    let messages = [
        "alpha x y",
        "alpha p q",
        "alpha x z",
        "alpha r q",
        "alpha t 1",
        "alpha 2 s",
    ];
    library.add_paste(None, messages.join("\n")).unwrap();
    let (report, rows) = run(
        &mut library,
        1,
        json!({"cluster":{"normalize":true,"similarity":0.5,"scope":"all"}}),
    );
    assert_eq!(report["groups"], 2);
    assert_eq!(rows.as_array().unwrap().len(), messages.len());
    let groups = library.cluster_page(1, 0, None).unwrap();
    for group in groups.as_array().unwrap() {
        assert_eq!(group["message"], "alpha <*> <*>");
        assert_eq!(group["total"], 3);
    }
}

#[test]
fn exact_clusters_deduplicate_within_service() {
    let mut library = Library::default();
    let logs = ["api", "worker", "api"]
        .map(|service| json!({"service":service,"message":"same message"}).to_string());
    library.add_paste(None, logs.join("\n")).unwrap();
    let (report, _) = run(
        &mut library,
        1,
        json!({"cluster":{"normalize":false,"scope":"all"}}),
    );
    assert_eq!(report["groups"], 2);
    let groups = library.cluster_page(1, 0, None).unwrap();
    assert_eq!(groups[0]["service"], "api");
    assert_eq!(groups[0]["total"], 2);
    assert_eq!(groups[1]["service"], "worker");
    assert_eq!(groups[1]["total"], 1);
}

#[test]
fn dedup_groups_filtered_messages_across_pages_without_losing_members() {
    let mut library = Library::default();
    let mut logs = (0..70)
        .map(|index| {
            format!(
                "2026-01-02T10:21:06.{index:03}Z INFO sync trace=A{index} took={index}ms status=200"
            )
        })
        .collect::<Vec<_>>();
    logs.push("INFO ignored".into());
    logs.push("INFO sync failed".into());
    library.add_paste(None, logs.join("\n")).unwrap();
    let (report, rows) = run(
        &mut library,
        1,
        json!({"text":"sync","cluster":{"dedup":"template"}}),
    );
    assert_eq!(report["count"], 71);
    assert_eq!(report["groups"], 2);
    assert_eq!(report["repeated"], 1);
    let groups = library.cluster_page(1, 0, None).unwrap();
    assert_eq!(groups[0]["total"], 70);
    assert_eq!(groups[0]["level"], "INFO");
    assert_eq!(groups[0]["traces"], 70);
    assert_eq!(groups[1]["start"], 70);
    assert!(rows[0]["raw"].as_str().unwrap().contains("trace=A69"));
    let tail = library.query_page(1, 64, None).unwrap();
    assert!(
        tail["rows"][5]["raw"]
            .as_str()
            .unwrap()
            .contains("trace=A0 ")
    );
    assert_eq!(tail["rows"][6]["raw"], "INFO sync failed");
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("dedup.json");
    assert_eq!(library.export_analysis(1, &path, "json").unwrap(), 2);
    let exported: Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
    assert_eq!(exported["rows"][0]["level"], "INFO");
    assert_eq!(exported["rows"][0]["total"], 70);
    let (exact, _) = run(
        &mut library,
        2,
        json!({"text":"sync","cluster":{"dedup":"message"}}),
    );
    assert_eq!(exact["groups"], 71);
    assert_eq!(exact["repeated"], 0);
}

#[test]
fn repeated_groups_are_a_contiguous_prefix_across_pages() {
    let mut library = Library::default();
    let logs = (0..40)
        .map(|index| format!("INFO job {index}"))
        .collect::<Vec<_>>();
    library.add_paste(None, logs.join("\n")).unwrap();
    library.add_paste(None, logs[..33].join("\n")).unwrap();
    let (report, _) = run(&mut library, 1, json!({"cluster":{"dedup":"template"}}));
    assert_eq!(report["groups"], 40);
    assert_eq!(report["repeated"], 33);
    let page = library.cluster_page(1, 32, None).unwrap();
    assert_eq!(page[0]["total"], 2);
    assert_eq!(page[0]["start"], 64);
    assert_eq!(page[1]["total"], 1);
}

#[test]
fn dedup_keeps_amounts_stacks_and_literal_placeholders_distinct() {
    let mut library = Library::default();
    let logs = [
        "[2026-01-02T10:21:06Z] ERROR payment trace=A cost=20\n    at pay",
        "[2026-01-02T10:21:07Z] ERROR payment trace=B cost=20\n    at pay",
        "[2026-01-02T10:21:08Z] ERROR payment trace=C cost=30\n    at pay",
        "[2026-01-02T10:21:09Z] ERROR payment trace=D cost=20\n    at refund",
        "[2026-01-02T10:21:10Z] ERROR payment trace=<*> cost=20\n    at pay",
    ];
    library.add_paste(None, logs.join("\n")).unwrap();
    let (report, _) = run(&mut library, 1, json!({"cluster":{"dedup":"template"}}));
    assert_eq!(report["count"], 5);
    assert_eq!(report["groups"], 4);
    assert_eq!(library.cluster_page(1, 0, None).unwrap()[0]["total"], 2);
}

#[test]
fn dedup_preserves_diagnostic_and_business_differences() {
    let mut library = Library::default();
    let original = json!({"service":"api","level":"WARN","message":"同步失败 requestId=r1 订单 42","status":500,"method":"GET","path":"/orders","errorCode":"E1","exceptionType":"Timeout"});
    let mut logs = vec![original.to_string(), original.to_string()];
    for (key, value) in [
        ("message", json!("同步失败 requestId=r2 订单 42")),
        ("message", json!("同步成功 requestId=r1 订单 42")),
        ("message", json!("同步失败 requestId=r1 订单 43")),
        ("service", json!("db")),
        ("level", json!("ERROR")),
        ("status", json!(503)),
        ("method", json!("POST")),
        ("path", json!("/refunds")),
        ("errorCode", json!("E2")),
        ("exceptionType", json!("Rejected")),
    ] {
        let mut changed = original.clone();
        changed[key] = value;
        logs.push(changed.to_string());
    }
    library.add_paste(None, logs.join("\n")).unwrap();
    for (token, mode, expected) in [(1, "template", 3), (2, "message", 2)] {
        let (report, _) = run(&mut library, token, json!({"cluster":{"dedup":mode}}));
        assert_eq!(report["groups"], 13 - expected);
        let groups = library.cluster_page(token, 0, None).unwrap();
        assert_eq!(groups[0]["total"], expected);
    }
}

#[test]
fn drain_scope_and_threshold() {
    let mut library = Library::default();
    library.add_paste(None,"ERROR download red failed 42ms\nERROR download blue failed 1.2s\nINFO ready\nERROR BadRequestException status=400\nERROR BadRequestException status=500".into()).unwrap();
    let (report, _) = run(
        &mut library,
        1,
        json!({"cluster":{"normalize":true,"similarity":0.5,"scope":"all"}}),
    );
    assert_eq!(report["count"], 5);
    assert_eq!(report["groups"], 4);
    let groups = library.cluster_page(1, 0, None).unwrap();
    assert_eq!(groups[0]["message"], "ERROR download <*> failed <*>");
    assert_eq!(groups[0]["total"], 2);
    let (report, _) = run(
        &mut library,
        2,
        json!({"cluster":{"normalize":true,"similarity":1.0,"scope":"errors"}}),
    );
    assert_eq!(report["count"], 4);
    assert_eq!(report["groups"], 4);
}

#[test]
fn route_parameters_keep_original_evidence() {
    let mut library = Library::default();
    library.add_paste(None,"method=GET path=/api/v1/orders/4821/items/99 status=200\nmethod=GET path=/api/v1/orders/123/items/45 status=200\nmethod=GET path=/abc/abcdef0123456789/6fb282ea-189e-4b1e-8392-000000000001 status=200\nmethod=GET route=/fixed/42 path=/foo/1 status=200".into()).unwrap();
    let (report, rows) = run(&mut library, 1, json!({"analysis":{"kind":"http"}}));
    assert_eq!(report["groups"].as_array().unwrap().len(), 3);
    assert!(
        report["groups"]
            .to_string()
            .contains("/api/v1/orders/{id}/items/{id}")
    );
    assert!(report["groups"].to_string().contains("/abc/{hash}/{uuid}"));
    assert!(report["groups"].to_string().contains("/fixed/42"));
    assert!(rows.to_string().contains("/api/v1/orders/4821/items/99"));
    let (report, _) = run(
        &mut library,
        2,
        json!({"analysis":{"kind":"http","normalize_route":false}}),
    );
    assert_eq!(report["groups"].as_array().unwrap().len(), 4);
}

#[test]
fn search_across_styles() {
    let mut library = Library::default();
    library
        .add_paste(None, "IN\x1b[34mFO\x1b[0m done".into())
        .unwrap();
    let (summary, rows) = run(&mut library, 1, json!({"text":"INFO done"}));
    assert_eq!(summary["count"], 1);
    assert_eq!(rows[0]["marks"], json!([[0, 9]]));
    assert_eq!(rows[0]["level"], "INFO");
    assert!(rows[0]["raw"].as_str().unwrap().contains('\x1b'));
}
