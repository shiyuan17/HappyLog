use happylog::{Library, PrivacyConfig, masked, privacy_config};
use std::{
    fs, thread,
    time::{Duration, Instant},
};

#[test]
fn raw_windows_follow_file_order_and_mask_policy() {
    let dir = tempfile::tempdir().unwrap();
    let paths = (0..20).map(|index| {
        let path = dir.path().join(format!("{index:02}.log"));
        let text = if index == 10 {
            String::new()
        } else {
            format!("INFO password=private account=sample\n{{\"token\":\"private\",\"message\":\"{}\"}}\n", "正文".repeat(4000))
        };
        fs::write(&path, text).unwrap();
        path
    }).collect::<Vec<_>>();
    let mut library = Library::default();
    let ids = library.add(paths.clone());
    let begin = Instant::now();
    while library.status()["files"]
        .as_array()
        .unwrap()
        .iter()
        .any(|item| item["done"] != true)
    {
        assert!(begin.elapsed() < Duration::from_secs(20));
        thread::sleep(Duration::from_millis(5));
    }
    let original = library.raw_window(&ids, 0, 1).unwrap();
    assert!(
        original.read().unwrap()[0]["raw"]
            .as_str()
            .unwrap()
            .contains("private")
    );
    privacy_config(Some(PrivacyConfig {
        mask_reading: true,
        ..Default::default()
    }))
    .unwrap();
    assert!(original.read().is_err());
    for start in [0, 1, 18, 19, 20, 37, 38, 500] {
        let window = library.raw_window(&ids, start, 8).unwrap();
        let full = masked(library.view_window(&ids, start, 8, false).unwrap());
        let rows = window.read().unwrap();
        assert_eq!(
            rows.as_array().unwrap().len(),
            full.as_array().unwrap().len()
        );
        assert_eq!(rows, window.read().unwrap());
        assert!(!rows.to_string().contains("private"));
        for (index, row) in rows.as_array().unwrap().iter().enumerate() {
            for key in ["id", "line", "raw", "stamp", "level", "trace"] {
                assert_eq!(row[key], full[index][key]);
            }
            let detail = library
                .view_window(
                    &[row["id"].as_u64().unwrap() as u32],
                    row["detailIndex"].as_u64().unwrap() as usize,
                    1,
                    false,
                )
                .unwrap();
            assert_eq!(masked(detail)[0], full[index]);
        }
    }
    let first = library.raw_window(&ids, 0, 8).unwrap();
    let page = first.buffered(None).unwrap();
    let epoch = serde_json::from_value(page["pageEpoch"].clone()).unwrap();
    assert_eq!(page["rows"][1]["previewOnly"], true);
    let preview = page["rows"][1]["raw"].as_str().unwrap();
    assert_eq!(preview.chars().count(), 2048);
    assert!(!page.to_string().contains("private"));
    let full = first.read().unwrap();
    assert!(full[1]["raw"].as_str().unwrap().chars().count() > 2048);
    let old = library.raw_window(&ids, 0, 1).unwrap();
    assert_eq!(old.buffered(Some(epoch)).unwrap()["reuse"], true);
    assert!(old.read().unwrap().to_string().contains("sample"));
    privacy_config(Some(PrivacyConfig {
        mask_reading: true,
        custom_keys: vec!["account".into()],
        ..Default::default()
    }))
    .unwrap();
    assert!(!library.current_raw_window(&old));
    assert!(old.read().is_err());
    let updated = library.raw_window(&ids, 0, 1).unwrap();
    let fresh = updated.buffered(Some(epoch)).unwrap();
    assert_ne!(fresh["pageEpoch"], page["pageEpoch"]);
    assert!(!fresh.to_string().contains("sample"));
    let current = serde_json::from_value(fresh["pageEpoch"].clone()).unwrap();
    assert!(!updated.read().unwrap().to_string().contains("sample"));
    fs::write(&paths[0], "short").unwrap();
    assert!(updated.buffered(Some(current)).is_err());
    assert!(updated.read().is_err());
    let status = library.status();
    assert!(status["files"][0]["issue"].is_string());
    assert!(!library.current_raw_window(&updated));
    assert!(library.raw_window(&ids, 0, 1).is_none());
    library.update(ids[0], "reload", None).unwrap();
    let remaining = library.raw_window(&ids[1..], 0, 1).unwrap();
    library.update(ids[1], "remove", None).unwrap();
    assert!(!library.current_raw_window(&remaining));
}
