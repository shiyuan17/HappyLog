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
