use happylog::Library;
use serde_json::json;
use std::fs;

#[test]
fn restore_validates_files_and_never_copies_logs() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("incident.happylog");
    let first = dir.path().join("one.log");
    let second = dir.path().join("two.log");
    fs::write(&first, "INFO private_log_value").unwrap();
    fs::write(&second, "ERROR failure").unwrap();
    let mut library = Library::default();
    library.add(vec![first.clone(), second.clone()]);
    let view = json!({"marks":{"1-1":"check"},"start":64,"reading":{"preset":"json","layouts":{
        "json":{"order":["z","request","user.id"],"hidden":[],"widths":{"request":200},"pinned":["z"]}
    }}});
    library.save_workspace(&path, view.clone()).unwrap();
    assert!(
        !fs::read_to_string(&path)
            .unwrap()
            .contains("private_log_value")
    );
    let mut reopened = Library::default();
    assert_eq!(reopened.open_workspace(&path).unwrap()["view"], view);
    let mut damaged: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    let bad = dir.path().join("invalid.happylog");
    for invalid in [
        json!({"selected":"invalid"}),
        json!({"marks":{"1-1":{}}}),
        json!({"start":-1}),
        json!({"query":{"locate":{"text":[]}}}),
        json!({"layout":{}}),
        json!({"reading":{"preset":"unknown"}}),
        json!({"reading":{"layouts":{"http":{"order":[false]}}}}),
        json!({"reading":{"chartOpen":"yes"}}),
        json!({"reading":{"detailWidth":8000}}),
        json!({"reading":{"detailTab":"missing"}}),
    ] {
        damaged["view"] = invalid;
        fs::write(&bad, damaged.to_string()).unwrap();
        assert!(reopened.open_workspace(&bad).is_err());
        assert_eq!(reopened.status()["files"].as_array().unwrap().len(), 2);
    }
    damaged["view"] = view.clone();
    damaged["version"] = json!(1);
    fs::write(&bad, damaged.to_string()).unwrap();
    assert_eq!(reopened.open_workspace(&bad).unwrap()["view"], view);
    damaged["version"] = json!(3);
    fs::write(&bad, damaged.to_string()).unwrap();
    assert!(reopened.open_workspace(&bad).is_err());
    fs::write(&first, "updated").unwrap();
    let result = reopened.open_workspace(&path).unwrap();
    assert_eq!(result["status"]["files"][0]["id"], 2);
    assert_eq!(result["status"]["files"].as_array().unwrap().len(), 1);
    assert_eq!(result["status"]["warnings"].as_array().unwrap().len(), 1);
    fs::remove_file(second).unwrap();
    assert!(reopened.open_workspace(&path).is_err());
    assert_eq!(reopened.status()["files"][0]["id"], 2);
}
