use happylog::{PrivacyConfig, masked, privacy_config};
use serde_json::json;
use std::io::Read;

static POLICY: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[test]
fn custom_and_optional_masks_are_atomic() {
    let _guard = POLICY.lock().unwrap();
    let colored = "\x1b[31mERROR\x1b[0m token=abc500 status=500";
    let event = masked(json!({"raw":colored,"fields":{"status":"500","token":"abc500"}}));
    assert_eq!(event["raw"], "\x1b[31mERROR\x1b[0m token=•••• status=500");
    assert_eq!(event["fields"]["status"], "500");
    let config = PrivacyConfig {
        mask_reading: true,
        mask_params: true,
        phone: true,
        email: true,
        id_card: true,
        bank_card: true,
        private_ip: true,
        custom_keys: vec!["account".into()],
        custom_patterns: vec!["ticket-[0-9]+".into()],
    };
    privacy_config(Some(config)).unwrap();
    assert!(
        privacy_config(Some(PrivacyConfig {
            custom_patterns: vec!["(".into()],
            ..Default::default()
        }))
        .is_err()
    );
    let row = masked(
        json!({"raw":"account=private status=500 13812345678 demo@example.com 11010119900101123X 6222021234567890 192.168.1.23 ticket-345","fields":{"account":"private","status":"500"}}),
    );
    assert_eq!(
        row["raw"],
        "account=•••• status=500 •••• •••• •••• •••• •••• ••••"
    );
    assert_eq!(row["fields"]["account"], "••••");
    assert_eq!(row["fields"]["status"], "500");
    let csv = masked(
        json!({"raw":"500,\"secret,abc\"","message":"500,\"secret,abc\"","fields":{"status":"500","account":"secret,abc"}}),
    );
    assert_eq!(csv["raw"], "500,••••");
    assert!(!csv.to_string().contains("secret"));
    assert!(privacy_config(None).unwrap().phone);
    privacy_config(Some(PrivacyConfig::default())).unwrap();
}

#[test]
fn mask_params_toggle_and_strict_evidence() {
    let _guard = POLICY.lock().unwrap();
    privacy_config(Some(PrivacyConfig {
        mask_params: false,
        custom_keys: vec!["account".into()],
        ..Default::default()
    }))
    .unwrap();
    let raw = "ERROR marker params=[paramValue, secondValue] bindings=bindValue password=passValue token=tokenValue account=accountValue Authorization: Bearer authValue";
    let row = masked(
        json!({"raw":raw,"fields":{"params":"paramValue","bindings":"bindValue","password":"passValue","token":"tokenValue","Authorization":"authValue"}}),
    );
    assert_eq!(row["fields"]["params"], "paramValue");
    assert_eq!(row["fields"]["bindings"], "bindValue");
    assert!(
        row["raw"]
            .as_str()
            .unwrap()
            .contains("params=[paramValue, secondValue] bindings=bindValue")
    );
    for key in ["password", "token", "Authorization"] {
        assert_eq!(row["fields"][key], "••••");
    }
    for secret in ["passValue", "tokenValue", "authValue", "accountValue"] {
        assert!(!row.to_string().contains(secret));
    }
    let mut library = happylog::Library::default();
    library.add_paste(None, format!("{raw}\n")).unwrap();
    let start = std::time::Instant::now();
    while library.status()["files"][0]["done"] != true {
        assert!(start.elapsed().as_secs() < 10);
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
    let directory = tempfile::tempdir().unwrap();
    let bookmarks = json!([{"id":1,"line":1,"note":"bindings=noteValue"}]);
    let request =
        serde_json::from_value(json!({"scope":"list","ids":[1],"bookmarks":bookmarks})).unwrap();
    let status = happylog::ExportStatus::default();
    let pack = library.evidence_job(request).unwrap()(&status).unwrap();
    let check = |content: &str| {
        assert!(!content.contains("Value"), "{content}");
    };
    check(&pack.preview.to_string());
    let path = directory.path().join("evidence.zip");
    assert_eq!(pack.save(&path, &status).unwrap(), 1);
    let mut archive = zip::ZipArchive::new(std::fs::File::open(path).unwrap()).unwrap();
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index).unwrap();
        let mut content = String::new();
        entry.read_to_string(&mut content).unwrap();
        check(&content);
        if entry.name() == "events.jsonl" {
            assert!(content.contains("marker"));
        }
    }
    for format in ["md", "html"] {
        let path = directory.path().join(format!("report.{format}"));
        let request = serde_json::from_value(json!({"format":format,"ids":[1],"bookmarks":bookmarks,"conditions":["params=conditionValue"]})).unwrap();
        library.export_report(request, &path).unwrap();
        let content = std::fs::read_to_string(path).unwrap();
        assert!(content.contains("marker"));
        check(&content);
    }
    privacy_config(Some(PrivacyConfig::default())).unwrap();
}
