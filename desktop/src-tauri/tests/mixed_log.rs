use happylog::{Library, Query};
use serde_json::{Value, json};
use std::{fs, thread, time::Duration};

#[test]
fn mixed_redaction_preserves_parseable_nested_json() {
    let nested = json!({"password":"example-private-value","enabled":true}).to_string();
    let raw = format!(
        "INFO Res:{}",
        json!({"Data":{"text":nested},"token":"example-private-token"})
    );
    let masked = happylog::masked(json!({"raw":raw,"message":raw,"fields":{"Data.text":nested}}));
    assert!(!masked.to_string().contains("example-private"));
    let body: Value = serde_json::from_str(
        masked["raw"]
            .as_str()
            .unwrap()
            .strip_prefix("INFO Res:")
            .unwrap(),
    )
    .unwrap();
    let inner: Value = serde_json::from_str(body["Data"]["text"].as_str().unwrap()).unwrap();
    assert_eq!(inner["enabled"], true);
}

#[test]
fn large_arrays_do_not_hide_top_level_status() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("array.log");
    fs::write(
        &path,
        format!("INFO Res:{}", json!({"Data":vec![1;2000],"StatusCode":200})),
    )
    .unwrap();
    let mut library = Library::default();
    library.add(vec![path]);
    assert_eq!(search(&mut library, "StatusCode=200", &[])["count"], 1);
    let row = library.reveal_event(1, 1).unwrap();
    assert_eq!(row["fields"]["Data[0]"], "1");
    assert!(row["fields"].as_object().unwrap().len() <= 513);
}

fn search(library: &mut Library, expression: &str, facets: &[&str]) -> Value {
    let query = Query {
        ids: vec![1],
        expression: expression.into(),
        facet_fields: facets.iter().map(|name| name.to_string()).collect(),
        ..Default::default()
    };
    library.search(1, query).unwrap();
    for _ in 0..2000 {
        let state = library.poll_query(1).unwrap();
        if let Some(summary) = state.get("summary") {
            assert_eq!(summary["errors"], json!([]));
            return summary.clone();
        }
        thread::sleep(Duration::from_millis(5));
    }
    panic!("query timed out");
}

#[test]
fn mixed_response_fields_survive_indexing_and_filtering() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("mixed.log");
    let text = r#"2026-12-24 15:38:25,813 INFO ID:5 Time:117 Res:{"StatusCode":200,"Data":{"DicKey":"SysConfig","text":"test=wrong"}}
2026-12-24 15:38:25,815 INFO ID:6 Time:17 Res: {"StatusCode":500}
INFO status=404 body={"StatusCode":200,"level":"ERROR"}
INFO body:{"StatusCode":42
INFO payload: [{"code":1}]
INFO ID:7 Time:8
"#;
    fs::write(&path, text).unwrap();
    let mut library = Library::default();
    library.add(vec![path]);
    let summary = search(&mut library, "", &[]);
    assert_eq!(summary["count"], 6);
    assert!(
        summary["knownFields"]
            .as_array()
            .unwrap()
            .contains(&json!("StatusCode"))
    );
    let row = library.reveal_event(1, 1).unwrap();
    assert_eq!(row["raw"], text.lines().next().unwrap());
    assert_eq!(row["fields"]["ID"], "5");
    assert_eq!(row["fields"]["Time"], "117");
    assert!(row["fields"].get("test").is_none());
    assert_eq!(search(&mut library, "StatusCode=200", &[])["count"], 2);
    assert_eq!(search(&mut library, "statusCode=500", &[])["count"], 1);
    assert_eq!(search(&mut library, "status=200", &[])["count"], 1);
    assert_eq!(
        search(&mut library, "status=404 AND level=INFO", &[])["count"],
        1
    );
    assert_eq!(search(&mut library, "StatusCode!=200", &[])["count"], 1);
    assert_eq!(
        search(&mut library, "StatusCode=200 AND Time>100", &[])["count"],
        1
    );
    assert_eq!(
        search(&mut library, "data.dickey=SysConfig", &[])["count"],
        1
    );
    assert_eq!(search(&mut library, "[0].code=1", &[])["count"], 1);
    assert_eq!(search(&mut library, "ID=7", &[])["count"], 1);
    let facets = search(&mut library, "status=200", &["StatusCode"]);
    assert_eq!(facets["facets"]["StatusCode"], json!([["200", 1]]));
    assert_eq!(
        search(&mut library, "Typo=200", &[])["missingFields"],
        json!(["Typo"])
    );
    assert!(
        search(&mut library, "StatusCode=300", &[])
            .get("missingFields")
            .is_none()
    );
}
