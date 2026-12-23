use happylog::{ExportRequest, ExportStatus, Library, masked};
use serde_json::{Value, json};
use std::{fs, sync::atomic::Ordering::Relaxed, thread, time::Duration};
fn wait(library: &mut Library) {
    for _ in 0..200 {
        if library.status()["files"][0]["done"] == true {
            return;
        }
        thread::sleep(Duration::from_millis(5))
    }
    panic!("未完成")
}
fn selection() -> ExportRequest {
    ExportRequest {
        ids: vec![1],
        filtered: false,
        token: None,
        selected: None,
        partial: false,
    }
}
#[test]
fn secrets_and_control_characters() {
    for value in [
        json!({"raw":"Authorization: Bearer secret123\nCookie: a=secret123; next=secret123\npassword=secret123","fields":{"auth.access_token":"secret123","params[0]":"secret123"}}),
        json!({"raw":r#"{"password":"secret123","headers":{"Authorization":"Bearer secret123"},"params":["secret123"]}"#}),
        json!({"raw":"<Event><Password>secret123</Password><Data Name=\"Token\">secret123</Data></Event>"}),
        json!({"raw":"token=secret123\u{1b}","marks":[[1,2]]}),
    ] {
        let safe = masked(value);
        assert!(!safe.to_string().contains("secret123"), "{safe}");
        assert!(safe.get("marks").is_none())
    }
    assert_eq!(
        masked(json!({"raw":"plain\u{1b}[31m"}))["raw"],
        "plain\u{1b}[31m"
    );
}
#[test]
fn masked_fields_match_preview_and_export() {
    let directory = tempfile::tempdir().unwrap();
    let input = directory.path().join("cookie.log");
    fs::write(&input, "Cookie: sid=private1; theme=private2\nINFO sql=SELECT ? params=[user=private3]\nINFO user_password=private4\n").unwrap();
    let mut library = Library::default();
    library.add(vec![input]);
    wait(&mut library);
    let rows = masked(library.view(&[1], 0, false).unwrap());
    assert!(!rows.to_string().contains("private"), "{rows}");
    assert_eq!(masked(library.context(1, 1).unwrap()), rows);
    let plan = library.export_plan(selection()).unwrap();
    assert_eq!(plan.preview().unwrap()["first"]["raw"], rows[0]["raw"]);
    let target = directory.path().join("out.jsonl");
    plan.save(&target, true, false, &ExportStatus::default())
        .unwrap();
    let data = fs::read_to_string(target).unwrap();
    for secret in ["private1", "private2", "private3", "private4"] {
        assert!(!data.contains(secret), "{data}");
    }
}
#[test]
fn export_sorted_selection_cancel_and_replace() {
    let directory = tempfile::tempdir().unwrap();
    let input = directory.path().join("source.log");
    let original = (0..140)
        .map(|index| format!("INFO took={index}ms password=secret123\n"))
        .collect::<String>();
    fs::write(&input, &original).unwrap();
    let mut library = Library::default();
    library.add(vec![input.clone()]);
    wait(&mut library);
    library
        .search(
            1,
            serde_json::from_value(
                json!({"ids":[1],"expression":"duration >= 10ms","sort":"duration","desc":true}),
            )
            .unwrap(),
        )
        .unwrap();
    loop {
        if library.poll_query(1).unwrap()["summary"].is_object() {
            break;
        }
        thread::sleep(Duration::from_millis(2))
    }
    assert!(
        library
            .export_plan(ExportRequest {
                filtered: true,
                ..selection()
            })
            .is_err()
    );
    assert!(
        library
            .export_plan(ExportRequest {
                ids: vec![2],
                token: Some(1),
                ..selection()
            })
            .is_err()
    );
    library.add(vec!["../examples/gateway.jsonl".into()]);
    library.update(2, "remove", None).unwrap();
    assert_eq!(
        library.query_page(1, 0, None).unwrap()["rows"][0]["line"],
        140
    );
    let plan = library
        .export_plan(ExportRequest {
            token: Some(1),
            ..selection()
        })
        .unwrap();
    assert_eq!(plan.total, 130);
    assert!(!plan.preview().unwrap().to_string().contains("secret123"));
    library.cancel_query(0);
    let target = directory.path().join("results.jsonl");
    let status = ExportStatus::default();
    status.cancel.store(true, Relaxed);
    assert!(plan.save(&target, true, false, &status).is_err());
    assert!(!target.exists());
    assert_eq!(
        plan.save(&target, true, false, &ExportStatus::default())
            .unwrap(),
        130
    );
    let data = fs::read_to_string(&target).unwrap();
    assert!(!data.contains("secret123"));
    for (index, row) in data.lines().enumerate() {
        let value: Value = serde_json::from_str(row).unwrap();
        assert_eq!(value["line"], 140 - index);
    }
    let selected = library
        .export_plan(ExportRequest {
            selected: Some([1, 5]),
            ..selection()
        })
        .unwrap();
    assert!(
        selected
            .save(&input, false, true, &ExportStatus::default())
            .is_err()
    );
    assert_eq!(fs::read_to_string(&input).unwrap(), original);
    let raw = directory.path().join("one.txt");
    selected
        .save(&raw, false, true, &ExportStatus::default())
        .unwrap();
    assert!(
        fs::read_to_string(raw)
            .unwrap()
            .contains("took=4ms password=secret123")
    );
    fs::write(&input, "new").unwrap();
    let stale = directory.path().join("stale.txt");
    assert!(
        plan.save(&stale, false, false, &ExportStatus::default())
            .is_err()
    );
    assert!(!stale.exists());
}
#[test]
fn partial_sources_keep_valid_records_and_require_confirmation() {
    let directory = tempfile::tempdir().unwrap();
    let paths = ["long.log", "bad.xml", "good.log"].map(|name| directory.path().join(name));
    fs::write(
        &paths[0],
        format!("first\n{}\ncontinued\n", "x".repeat(1048577)),
    )
    .unwrap();
    fs::write(&paths[1], r#"<!DOCTYPE root [<!ENTITY ext SYSTEM "file:///missing">]><root><entry>&ext;</entry></root>"#).unwrap();
    fs::write(&paths[2], "healthy\n").unwrap();
    let mut library = Library::default();
    let ids = library.add(paths.to_vec());
    for _ in 0..200 {
        let state = library.status();
        if state["files"][0]["done"] == true
            && state["files"][2]["done"] == true
            && state["files"][0]["issue"].is_string()
            && state["files"][1]["issue"].is_string()
        {
            break;
        }
        thread::sleep(Duration::from_millis(5));
    }
    let state = library.status();
    assert!(state["files"][0]["issue"].to_string().contains("1 MiB"));
    assert!(state["files"][1]["issue"].is_string());
    let rows = library.view(&ids, 0, false).unwrap();
    assert_eq!(rows[0]["raw"], "first");
    assert!(rows[1]["raw"].as_str().unwrap().len() < 9000);
    assert!(rows[1]["issue"].as_str().unwrap().contains("1 MiB"));
    assert_eq!(rows[2]["raw"], "continued");
    assert_eq!(rows[3]["raw"], "healthy");
    assert!(
        library
            .export_plan(ExportRequest {
                ids: ids.clone(),
                ..selection()
            })
            .is_err()
    );
    let plan = library
        .export_plan(ExportRequest {
            ids: ids.clone(),
            partial: true,
            ..selection()
        })
        .unwrap();
    assert_eq!(
        plan.save(
            &directory.path().join("partial.txt"),
            false,
            false,
            &ExportStatus::default()
        )
        .unwrap(),
        4
    );
    fs::remove_file(&paths[0]).unwrap();
    assert_eq!(library.view(&ids, 0, false).unwrap()[0]["raw"], "healthy");
}
#[test]
fn frozen_live_export() {
    let directory = tempfile::tempdir().unwrap();
    let file = directory.path().join("input.log");
    fs::write(&file, "one\ntwo\n").unwrap();
    let mut library = Library::default();
    library.add(vec![file.clone()]);
    library.follow(1, true).unwrap();
    for _ in 0..100 {
        if library.status()["files"][0]["count"] == 2 {
            break;
        }
        thread::sleep(Duration::from_millis(10));
    }
    let snapshot = library.export_plan(selection()).unwrap();
    use std::io::Write;
    writeln!(
        fs::OpenOptions::new().append(true).open(&file).unwrap(),
        "three"
    )
    .unwrap();
    for _ in 0..100 {
        if library.status()["files"][0]["count"] == 3 {
            break;
        }
        thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(library.status()["files"][0]["count"], 3);
    let target = directory.path().join("snapshot.txt");
    assert_eq!(
        snapshot
            .save(&target, false, false, &ExportStatus::default())
            .unwrap(),
        2
    );
    assert!(!fs::read_to_string(target).unwrap().contains("three"))
}
