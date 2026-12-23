use happylog::{Library, Rule, Source};
use serde_json::json;
use std::{fs, thread, time::Duration};
#[test]
fn windows_xml() {
    let rows = Source::open(
        1,
        "../../phase1/fixtures/windows.xml".into(),
        Rule::default(),
    )
    .unwrap()
    .preview()
    .unwrap();
    assert_eq!(rows.as_array().unwrap().len(), 2);
    assert_eq!(rows[0]["fields"]["event_id"], "1001");
    assert_eq!(rows[0]["fields"]["provider"], "Demo");
    assert_eq!(rows[0]["fields"]["record_id"], "921");
    assert_eq!(rows[1]["fields"]["record_id"], "922");
    assert_eq!(rows[0]["fields"]["EventData.Reason"], "延迟 > 2s");
    assert_eq!(rows[1]["time"], "2026-01-02T10:21:07Z");
}
#[test]
fn nested_array_xml_and_damage() {
    let directory = tempfile::tempdir().unwrap();
    let array = directory.path().join("logs.json");
    fs::write(
        &array,
        r#"[{"message":"hello, ]","request":{"id":"A1"}}, {"message":"next"}]"#,
    )
    .unwrap();
    let xml = directory.path().join("logs.xml");
    fs::write(&xml,r#"<logs xmlns:x="urn:demo"><x:event><msg>one &amp; two</msg></x:event><x:event><msg><![CDATA[中文]]></msg></x:event><broken>"#).unwrap();
    let mut library = Library::default();
    library.add(vec![array, xml]);
    for _ in 0..100 {
        let state = library.status();
        if state["files"][0]["done"] == true && state["files"][1]["issue"].is_string() {
            assert!(
                state["files"][1]["issue"]
                    .as_str()
                    .unwrap()
                    .contains("第 2 条")
            );
            let rows = library.view(&[1, 2], 0, false).unwrap();
            assert_eq!(rows[0]["fields"]["request.id"], "A1");
            assert_eq!(rows[1]["message"], "next");
            assert_eq!(rows[2]["fields"]["msg"], "one & two");
            assert_eq!(rows[3]["fields"]["msg"], "中文");
            assert_eq!(library.context(1, 2).unwrap().as_array().unwrap().len(), 2);
            return;
        }
        thread::sleep(Duration::from_millis(5));
    }
    panic!("unexpected state {}", library.status())
}
#[test]
#[ignore = "requires a local EVTX reference file"]
fn real_evtx() {
    let input = std::env::var_os("HAPPYLOG_EVTX").unwrap();
    let rows = Source::open(1, input.into(), Rule::default())
        .unwrap()
        .preview()
        .unwrap();
    let entries = rows.as_array().unwrap();
    assert!(entries.len() >= 2);
    for event in entries {
        assert!(event["fields"]["event_id"].is_string());
        assert!(event["fields"]["record_id"].is_string());
        assert!(event["fields"]["provider"].is_string());
        assert!(event["fields"]["computer"].is_string());
        assert_ne!(event["time"], json!(""));
    }
    assert_ne!(
        rows[0]["fields"]["record_id"],
        rows[1]["fields"]["record_id"]
    );
}
