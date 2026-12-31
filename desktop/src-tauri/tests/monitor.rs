use happylog::SessionManager;
use serde_json::{Value, json};
use std::{
    fs,
    io::Write,
    path::Path,
    thread,
    time::{Duration, Instant},
};

fn append(path: &Path, line: &str) {
    writeln!(
        fs::OpenOptions::new().append(true).open(path).unwrap(),
        "{line}"
    )
    .unwrap();
}

fn wait(manager: &mut SessionManager, check: impl Fn(&Value) -> bool) -> Value {
    let start = Instant::now();
    loop {
        let status = manager.status();
        if check(&status["files"]) {
            return status["files"].clone();
        }
        assert!(start.elapsed() < Duration::from_secs(8), "{status}");
        thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn independent_tail_merge_pause_and_screen() {
    let directory = tempfile::tempdir().unwrap();
    let first = directory.path().join("a.log");
    let second = directory.path().join("b.log");
    fs::write(&first, "history\n").unwrap();
    fs::write(&second, "history\n").unwrap();
    let mut manager = SessionManager::default();
    let ids = manager.add(vec![first.clone(), second.clone()]);
    wait(&mut manager, |files| {
        files[0]["done"] == true && files[1]["done"] == true
    });
    manager.start_monitor(ids.clone(), "new", false).unwrap();
    append(&second, "first");
    wait(&mut manager, |files| files[1]["count"] == 1);
    append(&first, "second");
    wait(&mut manager, |files| files[0]["count"] == 1);
    let rows = manager.view_window(&ids, 0, 2, false).unwrap();
    assert_eq!(rows[0]["raw"], "first");
    assert_eq!(rows[1]["raw"], "second");
    assert_eq!(
        manager.view_window(&ids, 1, 1, false).unwrap(),
        json!([rows[1]])
    );
    manager
        .search(
            77,
            serde_json::from_value(json!({"ids":ids,"text":"." ,"regex":true})).unwrap(),
        )
        .unwrap();
    let start = Instant::now();
    while !manager.poll_query(77).unwrap()["summary"].is_object() {
        assert!(start.elapsed() < Duration::from_secs(5));
        thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(
        manager.query_page(77, 0, None).unwrap()["rows"][0]["raw"],
        "first"
    );
    manager.monitor_action(vec![], "pause", true).unwrap();
    append(&second, "third");
    let files = wait(&mut manager, |files| files[1]["live"]["unseen"] == 1);
    assert_eq!(files[1]["count"], 1);
    manager.monitor_action(vec![], "resume", true).unwrap();
    wait(&mut manager, |files| files[1]["count"] == 2);
    assert_eq!(manager.refresh_live_query(77).unwrap()["incremental"], true);
    assert_eq!(
        manager.query_page(77, 0, None).unwrap()["rows"][2]["raw"],
        "third"
    );
    manager.monitor_action(vec![], "hide", true).unwrap();
    append(&first, "fourth");
    wait(&mut manager, |files| {
        files[0]["count"] == 1 && files[1]["count"] == 0
    });
    assert_eq!(manager.view(&ids, 0, false).unwrap()[0]["raw"], "fourth");
    manager.monitor_action(vec![], "show", true).unwrap();
    wait(&mut manager, |files| {
        files[0]["count"] == 2 && files[1]["count"] == 2
    });
    assert_eq!(
        manager.view_window(&ids, 2, 1, false).unwrap()[0]["raw"],
        "third"
    );
    manager.switch_session(1).unwrap();
    assert_eq!(manager.view(&ids, 0, false).unwrap()[0]["raw"], "history");
    assert!(manager.status()["files"][0]["live"].is_null());
}

#[test]
fn restart_cuts_all_files_at_eof_and_keeps_recording() {
    let directory = tempfile::tempdir().unwrap();
    let first = directory.path().join("first.log");
    let second = directory.path().join("second.log");
    let capture = directory.path().join("capture.txt");
    fs::write(&first, "").unwrap();
    fs::write(&second, "").unwrap();
    let mut manager = SessionManager::default();
    let ids = manager.add(vec![first.clone(), second.clone()]);
    manager.start_monitor(ids.clone(), "new", false).unwrap();
    manager
        .stream_action(ids[0], "record", Some(capture.clone()))
        .unwrap();
    append(&first, "ERROR old");
    append(&second, "before");
    wait(&mut manager, |files| {
        files[0]["count"] == 1 && files[1]["count"] == 1
    });
    manager.monitor_action(vec![], "pause", true).unwrap();
    manager.monitor_action(vec![], "stop", true).unwrap();
    append(&first, "record this too");
    write!(
        fs::OpenOptions::new().append(true).open(&first).unwrap(),
        "prefix"
    )
    .unwrap();
    append(&second, "must not appear");
    manager
        .monitor_action(vec![ids[0]], "restart", false)
        .unwrap();
    let state = manager.status();
    for file in state["files"].as_array().unwrap() {
        assert_eq!(file["count"], 0);
        assert_eq!(file["live"]["roundReceived"], 0);
        assert_eq!(file["live"]["roundErrors"], 0);
        assert_eq!(file["live"]["paused"], false);
        assert_eq!(file["live"]["stopped"], true);
    }
    append(&first, "fresh");
    append(&second, "ERROR new");
    manager.monitor_action(vec![], "read", true).unwrap();
    let files = wait(&mut manager, |files| {
        files[0]["count"] == 1 && files[1]["count"] == 1
    });
    assert_eq!(files[1]["live"]["roundErrors"], 1);
    assert_eq!(files[0]["live"]["roundReceived"], 1);
    assert_eq!(
        manager.view(&ids[..1], 0, false).unwrap()[0]["raw"],
        "fresh"
    );
    assert_eq!(
        manager.view(&ids[1..], 0, false).unwrap()[0]["raw"],
        "ERROR new"
    );
    manager.stream_action(ids[0], "finish", None).unwrap();
    assert_eq!(
        fs::read_to_string(capture).unwrap(),
        "ERROR old\nrecord this too\nprefixfresh\n"
    );
    manager.monitor_action(vec![], "restart", true).unwrap();
    append(&second, "next");
    wait(&mut manager, |files| files[1]["count"] == 1);
    assert_eq!(manager.view(&ids, 0, false).unwrap()[0]["raw"], "next");
}

#[test]
fn session_file_budget_evicts_oldest_across_sources() {
    let directory = tempfile::tempdir().unwrap();
    let mut manager = SessionManager::default();
    let paths: Vec<_> = (0..5)
        .map(|number| {
            let path = directory.path().join(format!("{number}.log"));
            fs::write(&path, "").unwrap();
            path
        })
        .collect();
    let ids = manager.add(paths.clone());
    manager.start_monitor(ids, "new", false).unwrap();
    for (index, path) in paths.iter().enumerate() {
        fs::write(path, "row\n".repeat(41000)).unwrap();
        wait(&mut manager, |files| {
            files[index]["live"]["received"] == 41000
        });
    }
    let files = wait(&mut manager, |files| files[0]["live"]["evicted"] == 5000);
    assert_eq!(files[0]["count"], 36000);
    assert_eq!(files[4]["count"], 41000);
}

#[test]
fn folder_discovery_ignores_existing_and_recorded_files() {
    let directory = tempfile::tempdir().unwrap();
    let original = directory.path().join("20261231.log");
    fs::write(&original, "before\n").unwrap();
    fs::write(directory.path().join("not-open.log"), "not selected\n").unwrap();
    let mut manager = SessionManager::default();
    let ids = manager.add(vec![original.clone()]);
    manager.start_monitor(ids.clone(), "new", true).unwrap();
    manager
        .stream_action(ids[0], "record", Some(directory.path().join("capture.log")))
        .unwrap();
    append(&original, "start");
    manager.monitor_action(vec![], "pause", true).unwrap();
    fs::write(directory.path().join("20270101.log"), "midnight\n").unwrap();
    fs::write(directory.path().join("ignored.tmp"), "ignore\n").unwrap();
    let files = wait(&mut manager, |files| files[1]["live"]["unseen"] == 1);
    assert_eq!(files.as_array().unwrap().len(), 2);
    assert_eq!(files[1]["name"], "20270101.log");
    assert_eq!(files[1]["count"], 0);
    manager.monitor_action(vec![], "resume", true).unwrap();
    wait(&mut manager, |files| files[1]["count"] == 1);
    assert_eq!(manager.view(&[2], 0, false).unwrap()[0]["raw"], "midnight");
    manager.monitor_action(vec![], "stop", true).unwrap();
    fs::write(directory.path().join("20270102.log"), "day two\n").unwrap();
    thread::sleep(Duration::from_millis(1250));
    assert_eq!(manager.status()["files"].as_array().unwrap().len(), 2);
    manager.monitor_action(vec![], "read", true).unwrap();
    wait(&mut manager, |files| files[2]["count"] == 1);
    manager.monitor_action(vec![], "stop", true).unwrap();
    let next = directory.path().join("20270103.log");
    fs::write(&next, "before clear\n").unwrap();
    manager.monitor_action(vec![], "restart", true).unwrap();
    assert_eq!(manager.status()["files"][3]["live"]["stopped"], true);
    append(&next, "after clear");
    manager.monitor_action(vec![], "read", true).unwrap();
    wait(&mut manager, |files| files[3]["count"] == 1);
    assert_eq!(
        manager.view(&[4], 0, false).unwrap()[0]["raw"],
        "after clear"
    );
}

#[test]
fn recent_lines_and_validation() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("wide.log");
    let text = (0..250)
        .map(|index| format!("第{index}行\n"))
        .collect::<String>();
    let bytes = "\u{feff}"
        .encode_utf16()
        .chain(text.encode_utf16())
        .flat_map(u16::to_le_bytes)
        .collect::<Vec<_>>();
    fs::write(&path, bytes).unwrap();
    let mut manager = SessionManager::default();
    let ids = manager.add(vec![path]);
    assert!(manager.start_monitor(vec![999], "new", false).is_err());
    assert!(manager.start_monitor(ids.clone(), "bad", false).is_err());
    assert_eq!(manager.list_sessions()["active"], 1);
    manager.start_monitor(ids.clone(), "100", false).unwrap();
    wait(&mut manager, |files| files[0]["count"] == 100);
    assert_eq!(manager.view(&ids, 0, false).unwrap()[0]["raw"], "第150行");
}
