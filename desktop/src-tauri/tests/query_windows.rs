use happylog::{Library, PrivacyConfig, privacy_config};
use serde_json::json;
use std::{fs, sync::mpsc, time::Duration};

#[test]
fn completion_projection_and_masked_cache_follow_the_snapshot() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("window.jsonl");
    fs::write(&path, r#"{"level":"INFO","service":"db","account":"sample","note":"second","token":"private","duration_ms":2}
{"level":"INFO","service":"api","account":"sample","note":"first","token":"private","duration_ms":1}
"#).unwrap();
    let mut library = Library::default();
    let ids = library.add(vec![path.clone()]);
    for (token, sort) in [(1, ""), (2, "duration")] {
        let (ready, wait) = mpsc::channel();
        library
            .search_with_notify(
                token,
                serde_json::from_value(json!({"ids":ids,"sort":sort})).unwrap(),
                move || ready.send(()).unwrap(),
            )
            .unwrap();
        wait.recv_timeout(Duration::from_secs(10)).unwrap();
        let state = library.poll_query(token).unwrap();
        assert_eq!(state["summary"]["count"], 2);
        let table = library
            .query_columns(token, 0, 64, None, &["account".into()])
            .unwrap();
        let row = &table["rows"][0];
        assert_eq!(row["line"], token);
        assert_eq!(row["partial"], true);
        assert_eq!(row["fields"], json!({"account":"sample"}));
        assert!(!table.to_string().contains("private"));
        let detail = library.query_window(token, 0, 1, None).unwrap();
        assert_eq!(
            detail["rows"][0]["fields"]["note"],
            if token == 1 { "second" } else { "first" }
        );
        assert!(!detail.to_string().contains("private"));
        assert_eq!(detail, library.query_window(token, 0, 1, None).unwrap());
    }
    let page_epoch = |library: &Library| {
        let page = library.query_columns(2, 0, 64, None, &[]).unwrap();
        serde_json::from_value::<(u64, u64)>(page["pageEpoch"].clone()).unwrap()
    };
    let epoch = page_epoch(&library);
    let request = library.reader_query(2).unwrap();
    let local = request.read(0, 64, None, None, None, true).unwrap();
    assert_eq!(local["rows"][0]["fields"]["token"], "private");
    assert_eq!(local["rows"][0]["partial"], true);
    assert!(library.current_reader_query(&request));
    let view = library.reader_view(&ids);
    let rows = view.read(0, 64, false, false, None, true).unwrap();
    assert_eq!(rows[1]["viewRank"], 1);
    assert_eq!(rows[1]["fields"]["token"], "private");
    let full = library.buffered_window(2, 0, 192, None, None).unwrap();
    assert_eq!(full["pageEpoch"], json!(epoch));
    assert_eq!(full["rows"][0]["fields"]["note"], "first");
    let direct = library.buffered_view(&ids, 0, 128, false, None).unwrap();
    let direct_epoch = serde_json::from_value(direct["pageEpoch"].clone()).unwrap();
    assert_eq!(
        library
            .buffered_view(&ids, 0, 64, false, Some(direct_epoch))
            .unwrap()["reuse"],
        true
    );
    assert!(!library.validate_prefetched(2, (0, epoch.1)).unwrap());
    assert!(library.validate_prefetched(2, epoch).unwrap());
    assert!(!library.validate_prefetched(1, epoch).unwrap());
    privacy_config(Some(PrivacyConfig {
        mask_reading: true,
        custom_keys: vec!["account".into()],
        ..Default::default()
    }))
    .unwrap();
    assert!(!library.validate_prefetched(2, epoch).unwrap());
    assert!(!library.current_reader_view(&view));
    assert!(!library.current_reader_query(&request));
    let protected = library
        .reader_query(2)
        .unwrap()
        .read(0, 64, None, None, Some(epoch), true)
        .unwrap();
    assert_eq!(protected["rows"][0]["fields"]["token"], "••••");
    assert_eq!(protected["rows"][0]["fields"]["account"], "••••");
    let fresh = library
        .buffered_view(&ids, 0, 64, false, Some(direct_epoch))
        .unwrap();
    assert_eq!(fresh["rows"][0]["fields"]["account"], "••••");
    let masked = library.query_page(2, 0, None).unwrap();
    assert!(!masked.to_string().contains("sample"));
    assert_eq!(masked["rows"][0]["fields"]["account"], "••••");
    privacy_config(Some(PrivacyConfig::default())).unwrap();
    assert_eq!(
        library.query_page(2, 0, None).unwrap()["rows"][0]["fields"]["account"],
        "sample"
    );
    let epoch = page_epoch(&library);
    fs::write(&path, "{}").unwrap();
    assert!(library.validate_prefetched(2, epoch).is_err());
    assert!(library.query_page(2, 0, None).is_err());
}
