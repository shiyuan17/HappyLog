use happylog::{Library, Rule, Source};
use serde_json::{Value, json};
use std::{
    fs,
    path::PathBuf,
    time::{Duration, Instant},
};

struct Temp(PathBuf);
impl Temp {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("happylog-{}-{name}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        Self(dir)
    }
    fn write(&self, name: &str, data: impl AsRef<[u8]>) -> PathBuf {
        let path = self.0.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, data).unwrap();
        path
    }
}
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
#[test]
fn folders_are_recursive_and_skip_unrelated_files() {
    let dir = Temp::new("folders");
    let log = dir.write("日志/服务/app.LOG", "INFO ok\n");
    dir.write("日志/备份/app.log.1", "ERROR old\n");
    dir.write("日志/网关.NDJSON", "{\"level\":\"WARN\"}\n");
    dir.write("日志/图片.png", [0, 1]);
    let mut gzip = flate2::write::GzEncoder::new(Vec::new(), Default::default());
    std::io::Write::write_all(&mut gzip, b"INFO zipped\n").unwrap();
    dir.write("日志/压缩.log.1.gz", gzip.finish().unwrap());
    let root = dir.0.join("日志");
    #[cfg(unix)]
    std::os::unix::fs::symlink(&root, root.join("loop")).unwrap();
    let mut lib = Library::default();
    lib.add(vec![root.clone(), log, root]);
    let status = loaded(&mut lib);
    assert_eq!(status["warnings"], json!([]));
    let files = status["files"].as_array().unwrap();
    assert_eq!(files.len(), 4);
    assert!(
        lib.view(&[1, 2, 3, 4], 0, false)
            .unwrap()
            .to_string()
            .contains("INFO zipped")
    );
    assert!(files.iter().all(|file| file["count"] == 1));
    assert!(files.iter().any(|file| file["rule"]["format"] == "jsonl"));
    fs::create_dir(dir.0.join("empty")).unwrap();
    lib.add(vec![dir.0.join("empty")]);
    assert!(
        lib.status()["warnings"][0]
            .as_str()
            .unwrap()
            .contains("未找到")
    );
}

fn loaded(lib: &mut Library) -> Value {
    let t = Instant::now();
    loop {
        let s = lib.status();
        if s["files"]
            .as_array()
            .unwrap()
            .iter()
            .all(|f| f["done"] == true || f["issue"].is_string())
        {
            return s;
        }
        assert!(t.elapsed() < Duration::from_secs(5), "{s}");
        std::thread::sleep(Duration::from_millis(2))
    }
}
#[test]
fn golden() {
    let mut lib = Library::default();
    let ids = lib.add(vec![
        "../examples/gateway.jsonl".into(),
        "../examples/database.log".into(),
    ]);
    assert_eq!(ids.len(), 2);
    loaded(&mut lib);
    let rows = lib.view(&ids, 0, true).unwrap();
    let data = rows.as_array().unwrap();
    assert_eq!(data.len(), 6);
    assert_eq!(
        data.iter()
            .map(|r| (r["id"].as_u64().unwrap(), r["line"].as_u64().unwrap()))
            .collect::<Vec<_>>(),
        [(2, 4), (1, 2), (2, 3), (2, 1), (1, 1), (1, 3)]
    );
    assert_eq!(
        data.iter().map(|r| r["ms"].as_f64()).collect::<Vec<_>>(),
        [
            Some(0.8),
            Some(120.),
            Some(2400.),
            Some(4200.),
            Some(5000.),
            None
        ]
    );
    assert_eq!(rows[3]["end"], 2);
    assert_eq!(
        rows[3]["fields"]["sql"],
        "SELECT total\n    FROM reports WHERE id=42"
    );
    assert_eq!(lib.context(2, 1).unwrap().as_array().unwrap().len(), 3);
    let rule = Rule {
        unit: "ms".into(),
        ..Default::default()
    };
    assert_eq!(lib.preview(1, rule).unwrap()[2]["ms"], 700.);
    assert_eq!(lib.view(&ids, 0, true).unwrap()[5]["ms"], Value::Null);
}
#[test]
fn encodings_and_stack() {
    let dir = Temp::new("stack");
    let text = "前导行\r\n10:00:00 ERROR 中文\r\njava.lang.TimeoutException: 错误\r\n    at foo\r\n10:00:02 INFO 好";
    let mut wide = vec![255, 254];
    wide.extend(text.encode_utf16().flat_map(u16::to_le_bytes));
    let mut be = vec![254, 255];
    be.extend(text.encode_utf16().flat_map(u16::to_be_bytes));
    for (encoding, bytes) in [
        ("", wide),
        ("", be),
        ("gb18030", encoding_rs::GB18030.encode(text).0.to_vec()),
        ("", text.as_bytes().to_vec()),
    ] {
        let path = dir.write("input", bytes);
        let rows = Source::open(
            1,
            path,
            Rule {
                encoding: encoding.into(),
                ..Default::default()
            },
        )
        .unwrap()
        .preview()
        .unwrap();
        assert_eq!(rows.as_array().unwrap().len(), 3);
        assert_eq!(rows[0]["raw"], "前导行");
        assert_eq!(
            rows[1]["raw"],
            "10:00:00 ERROR 中文\r\njava.lang.TimeoutException: 错误\r\n    at foo"
        );
        assert_eq!(rows[2]["line"], 5);
    }
}
#[test]
fn custom_and_malformed() {
    let dir = Temp::new("rules");
    let p = dir.write("sample", "unmatched\n[one] svc=abc\nmore\n[two] nope");
    let mut lib = Library::default();
    lib.add(vec![p]);
    let rule: Rule = serde_json::from_value(
        json!({"start":"^\\[","pattern":"svc=(?P<appId>\\w+)","fields":{"service":"appId"}}),
    )
    .unwrap();
    let rows = lib.preview(1, rule.clone()).unwrap();
    assert_eq!(rows[1]["service"], "abc");
    assert_eq!(rows[1]["end"], 3);
    assert_eq!(rows[2]["issue"], "提取规则未匹配");
    lib.update(1, "reload", Some(rule)).unwrap();
    assert!(
        lib.update(
            1,
            "reload",
            Some(Rule {
                pattern: "[".into(),
                ..Default::default()
            })
        )
        .is_err()
    );
    loaded(&mut lib);
    assert_eq!(lib.view(&[1], 0, false).unwrap(), rows);
    let p = dir.write(
        "sample.jsonl",
        "{\"req\":{\"id\":12345678901234567890123}}\n{broken\n{\"msg\":\"ok\"}\n",
    );
    let rule: Rule =
        serde_json::from_value(json!({"format":"jsonl","fields":{"trace":"req.id"}})).unwrap();
    let rows = Source::open(1, p, rule).unwrap().preview().unwrap();
    assert_eq!(rows[0]["trace"], "12345678901234567890123");
    assert_eq!(rows[1]["raw"], "{broken");
    assert_eq!(rows[1]["issue"], "JSON 行无效");
    assert_eq!(rows[2]["message"], "ok");
}
#[test]
fn multiple_sources() {
    let dir = Temp::new("sources");
    let a = dir.write("a/current.log", "2026-01-02T10:00:00+08:00 INFO first\n");
    let b = dir.write("b/current.log", "2026-01-02T02:00:00Z INFO second\n");
    let c = dir.write("a/current.log.1", "2026-01-02T01:59:59Z INFO third");
    let mut lib = Library::default();
    let ids = lib.add(vec![a.clone(), a.clone(), b, c, dir.0.join("missing")]);
    assert_eq!(lib.status()["warnings"].as_array().unwrap().len(), 1);
    assert_eq!(loaded(&mut lib)["files"].as_array().unwrap().len(), 3);
    let rows = lib.view(&ids, 0, true).unwrap();
    assert_eq!(
        json!([rows[0]["id"], rows[1]["id"], rows[2]["id"]]),
        json!([3, 1, 2])
    );
    fs::write(a, "changed").unwrap();
    assert!(lib.context(1, 1).is_err());
    lib.update(1, "reload", None).unwrap();
    loaded(&mut lib);
    assert_eq!(lib.view(&[1], 0, true).unwrap()[0]["raw"], "changed");
}
#[test]
#[cfg(unix)]
fn permission_failure_and_retry() {
    use std::os::unix::fs::PermissionsExt;
    let dir = Temp::new("permission");
    let readable = dir.write("ok.log", "first");
    let blocked = dir.write("other.log", "second");
    let permissions = fs::metadata(&blocked).unwrap().permissions();
    fs::set_permissions(&blocked, fs::Permissions::from_mode(0o000)).unwrap();
    if fs::File::open(&blocked).is_ok() {
        fs::set_permissions(&blocked, permissions).unwrap();
        return;
    }
    let mut library = Library::default();
    let ids = library.add(vec![blocked.clone(), readable]);
    fs::set_permissions(&blocked, permissions).unwrap();
    assert_eq!(ids.len(), 1);
    assert!(
        library.status()["warnings"][0]
            .as_str()
            .unwrap()
            .contains("other.log")
    );
    loaded(&mut library);
    assert_eq!(library.view(&ids, 0, true).unwrap()[0]["raw"], "first");
    let recovered = library.add(vec![blocked]);
    loaded(&mut library);
    assert_eq!(
        library.view(&recovered, 0, true).unwrap()[0]["raw"],
        "second"
    );
}
#[test]
fn paged_context() {
    let dir = Temp::new("page");
    let text = (0..6001)
        .map(|n| format!("10:00:00 INFO n={n}\n   next\n"))
        .collect::<String>();
    let mut lib = Library::default();
    lib.add(vec![dir.write("large", text)]);
    assert_eq!(loaded(&mut lib)["files"][0]["cached"], false);
    for start in [0, 63, 255, 256, 513, 6000] {
        let row = &lib.view(&[1], start, false).unwrap()[0];
        assert_eq!(row["line"], start * 2 + 1);
        assert_eq!(row["fields"]["n"], start.to_string());
    }
    let rows = lib.context(1, 513).unwrap();
    assert_eq!(rows[0]["line"], 507);
    assert_eq!(rows[6]["line"], 519);
}
