use happylog::{ExportRequest, ExportStatus, Library, Rule, masked, strip_ansi};
use serde_json::{Value, json};
use std::{
    fs,
    io::Write,
    thread,
    time::{Duration, Instant},
};

fn wait(library: &mut Library) -> Value {
    let start = Instant::now();
    loop {
        let status = library.status();
        if status["files"]
            .as_array()
            .unwrap()
            .iter()
            .all(|file| file["done"] == true)
        {
            return status;
        }
        assert!(start.elapsed() < Duration::from_secs(10), "{status}");
        thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn source_directory_only_for_open_local_files() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("example.log");
    fs::write(&path, "INFO hello\n").unwrap();
    let mut library = Library::default();
    let id = library.add(vec![path])[0];
    assert_eq!(
        library.source_directory(id).unwrap(),
        folder.path().canonicalize().unwrap()
    );
    let paste = library.add_paste(None, "sample".into()).unwrap();
    assert!(library.source_directory(paste).is_err());
    library.follow(id, true).unwrap();
    assert_eq!(
        library.source_directory(id).unwrap(),
        folder.path().canonicalize().unwrap()
    );
    library.update(id, "remove", None).unwrap();
    assert!(library.source_directory(id).is_err());
}

#[test]
fn ansi_credentials_and_paste() {
    let raw = "\x1b[1;31mERROR\x1b[0m token=abc123 status=500 duration=3200ms";
    let plain = "ERROR token=abc123 status=500 duration=3200ms";
    assert_eq!(strip_ansi(raw), plain);
    assert_eq!(strip_ansi("\x1b[?25lhello\x1b[2J"), "hello");
    assert_eq!(
        happylog::privacy::clean("\x1b[31mred\x1b[0m\x07"),
        "\x1b[31mred\x1b[0m�"
    );
    assert_eq!(
        masked(json!({"raw":"token=\"a b\";password='x y' end=yes"}))["raw"],
        "token=••••;password=•••• end=yes"
    );
    let mut library = Library::default();
    let id = library
        .add_paste(Some("paste.log".into()), format!("{raw}\nWARN second\x07"))
        .unwrap();
    let status = wait(&mut library);
    assert_eq!(status["files"][0]["name"], "paste.log");
    assert_eq!(status["files"][0]["count"], 2);
    let rows = masked(library.view(&[id], 0, false).unwrap());
    assert_eq!(
        strip_ansi(rows[0]["raw"].as_str().unwrap()),
        "ERROR token=•••• status=500 duration=3200ms"
    );
    assert_eq!(rows[0]["level"], "ERROR");
    assert_eq!(rows[0]["ms"], 3200.);
    assert_eq!(
        library.reveal_event(id, 1).unwrap()["fields"]["token"],
        "abc123"
    );
    assert_eq!(library.reveal_event(id, 2).unwrap()["raw"], "WARN second�");
    assert!(library.reveal_event(id, 3).is_err());
    let directory = tempfile::tempdir().unwrap();
    let output = directory.path().join("log.txt");
    let plan = library
        .export_plan(ExportRequest {
            ids: vec![id],
            filtered: false,
            token: None,
            selected: None,
            partial: false,
        })
        .unwrap();
    plan.save(&output, false, true, &ExportStatus::default())
        .unwrap();
    assert!(fs::read_to_string(output).unwrap().contains(plain));
    library
        .update(
            id,
            "reload",
            Some(Rule {
                format: "lines".into(),
                ..Default::default()
            }),
        )
        .unwrap();
    assert!(library.storage()["documents"].as_u64().unwrap() > 0);
    library.update(id, "remove", None).unwrap();
    assert_eq!(library.storage()["documents"], 0);
}

#[test]
fn archived_sources_are_bounded_and_named() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    let data = b"INFO imported\n";
    fs::write(
        root.join("app.log.1.zst"),
        zstd::encode_all(&data[..], 1).unwrap(),
    )
    .unwrap();
    let mut zip = zip::ZipWriter::new(fs::File::create(root.join("logs.zip")).unwrap());
    for path in [
        "nested/app.log",
        "../skip.log",
        "/absolute.log",
        "C:\\drive.log",
        "image.png",
    ] {
        zip.start_file(path, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(data).unwrap();
    }
    zip.finish().unwrap();
    let mut tar = tar::Builder::new(Vec::new());
    let mut header = tar::Header::new_gnu();
    header.set_size(data.len() as u64);
    header.set_mode(0o644);
    tar.append_data(&mut header, "app/error.log", &data[..])
        .unwrap();
    let bytes = tar.into_inner().unwrap();
    fs::write(root.join("bundle.tar"), &bytes).unwrap();
    let mut encoder = flate2::write::GzEncoder::new(Vec::new(), Default::default());
    encoder.write_all(&bytes).unwrap();
    let archive = encoder.finish().unwrap();
    for file in ["bundle.tar.gz", "bundle.tgz"] {
        fs::write(root.join(file), &archive).unwrap()
    }
    let mut library = Library::default();
    let ids = library.add(vec![root.into()]);
    let warnings = library.status()["warnings"].clone();
    assert_eq!(warnings.as_array().unwrap().len(), 3, "{warnings}");
    assert_eq!(ids.len(), 5);
    let status = wait(&mut library);
    assert!(
        status
            .to_string()
            .contains("bundle.tar.gz :: app/error.log")
    );
    assert!(status.to_string().contains("logs.zip :: nested/app.log"));
    assert_eq!(library.storage()["documents"], 5 * data.len());
    for row in library.view(&ids, 0, false).unwrap().as_array().unwrap() {
        assert_eq!(row["raw"], "INFO imported")
    }
    header.set_size(513 * 1024 * 1024);
    header.set_cksum();
    let big = root.join("huge.tar");
    fs::write(&big, header.as_bytes()).unwrap();
    assert!(library.add(vec![big]).is_empty());
    assert!(library.status()["warnings"].to_string().contains("超限"));
}

#[test]
fn timestamps() {
    let mut library = Library::default();
    let id=library.add_paste(None,"1704162067\n1704162067123\n1704162067123456\n1704162067.123\n2024/01/02 01:01:07.123\n[02/Jan/2024:01:01:07 +0000]\nJan  2 01:01:07".into()).unwrap();
    let rows = library
        .preview(
            id,
            Rule {
                format: "lines".into(),
                ..Default::default()
            },
        )
        .unwrap();
    for (index, expected) in [
        1704162067000000_i64,
        1704162067123000,
        1704162067123456,
        1704162067123000,
        1704157267123000,
        1704157267000000,
        90067000000,
    ]
    .iter()
    .enumerate()
    {
        assert_eq!(rows[index]["stamp"], *expected, "{}", rows[index]);
    }
}

#[test]
fn automatic_presets() {
    for (format, text, key, value) in [
        (
            "nginx_access",
            r#"10.0.0.1 - - [02/Jan/2024:01:01:07 +0000] "GET /items/12 HTTP/1.1" 200 100 "-" "Agent" 0.32"#,
            "request_time",
            "0.32",
        ),
        (
            "log4j",
            "2024-01-02 01:01:07,000 [worker] ERROR com.example.Main - failed\n    at com.example.Main.run",
            "logger",
            "com.example.Main",
        ),
        (
            "log4j",
            "2024-01-02T01:01:07.000Z  INFO 12 --- [main] com.example.Main : started",
            "thread",
            "main",
        ),
        (
            "syslog",
            "Jan  2 01:01:07 server sshd[42]: ready",
            "pid",
            "42",
        ),
        (
            "syslog",
            "<34>1 2024-01-02T01:01:07Z server sshd 42 ID47 - hello",
            "message",
            "hello",
        ),
        (
            "k8s_cri",
            "2024-01-02T01:01:07Z stdout F ready",
            "stream",
            "stdout",
        ),
        (
            "csv",
            "level,message\nINFO,\"hello, world\"",
            "message",
            "hello, world",
        ),
        ("tsv", "level\tmessage\nINFO\thello", "message", "hello"),
        (
            "mysql_slow",
            "# Time: 2024-01-02T01:01:07Z\n# User@Host: root\n# Query_time: 1.5 Lock_time: 0 Rows_examined: 99\nSET timestamp=1704162067;\nSELECT 1;",
            "sql",
            "SELECT 1;",
        ),
    ] {
        let mut library = Library::default();
        let id = library.add_paste(None, text.into()).unwrap();
        let status = wait(&mut library);
        assert_eq!(status["files"][0]["rule"]["format"], format, "{text}");
        let rows = library.view(&[id], 0, false).unwrap();
        assert_eq!(rows.as_array().unwrap().len(), 1, "{rows}");
        assert_eq!(rows[0]["fields"][key], value, "{rows}");
        assert_eq!(rows[0]["issue"], "", "{rows}");
    }
}

#[test]
fn sparse_chinese_responses_are_not_korean() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("response.log");
    let row = r#"2026-12-30 09:11:48,565 INFO ID:1 Time:100 Res:{"StatusCode":200,"Info":"请求(或处理)成功","Data":[],"ErrorCode":null}"#;
    for count in [1, 10, 1000] {
        let sample = format!("{row}\r\n").repeat(count);
        fs::write(&path, encoding_rs::GB18030.encode(&sample).0).unwrap();
        let mut library = Library::default();
        let id = library.add(vec![path.clone()])[0];
        assert_eq!(
            wait(&mut library)["files"][0]["encoding"],
            encoding_rs::GB18030.name()
        );
        assert_eq!(library.view(&[id], 0, false).unwrap()[0]["raw"], row);
        let korean = Rule {
            encoding: "euc-kr".into(),
            ..Default::default()
        };
        let preview = library.preview(id, korean).unwrap();
        assert!(
            preview[0]["raw"]
                .as_str()
                .unwrap()
                .contains("헝헹(샀뇹잿)냥묘")
        );
    }
}

#[test]
fn legacy_encodings_and_manual_override() {
    for (encoding, name, text) in [
        (
            encoding_rs::EUC_KR,
            "euc-kr",
            "서버 연결에 실패했습니다. 요청을 다시 확인해 주세요.",
        ),
        (
            encoding_rs::SHIFT_JIS,
            "shift_jis",
            "これは日本語のログです。サーバーに接続できませんでした。",
        ),
        (
            encoding_rs::BIG5,
            "big5",
            "系統伺服器日誌顯示連線異常，請檢查網路設定與資料庫連線。",
        ),
        (
            encoding_rs::GB18030,
            "gb18030",
            "这是中文日志，连接服务器时出现网络异常，请检查数据库。",
        ),
        (
            encoding_rs::WINDOWS_1252,
            "windows-1252",
            "Échec de la connexion au réseau – vérifiez les paramètres.",
        ),
    ] {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("legacy.log");
        let sample = format!("INFO {text}\n").repeat(10);
        fs::write(&path, encoding.encode(&sample).0).unwrap();
        let mut library = Library::default();
        let id = library.add(vec![path])[0];
        let status = wait(&mut library);
        assert_eq!(
            library.view(&[id], 0, false).unwrap()[0]["raw"],
            format!("INFO {text}"),
            "{status}"
        );
        let rule = Rule {
            encoding: name.into(),
            ..Default::default()
        };
        assert_eq!(
            library.preview(id, rule).unwrap()[0]["raw"],
            format!("INFO {text}")
        );
    }
}

#[test]
fn http_fields_and_context_share_query_semantics() {
    let mut library = Library::default();
    let sample = r#"{"level":"INFO","http":{"method":"GET","target":"/items?token=private","status_code":504},"request_time":"1.25","remote_addr":"127.0.0.1","body_bytes_sent":900}
{"level":"WARN","request":"POST /reports HTTP/1.1","statusCode":201,"durationMs":16}"#;
    let id = library.add_paste(None, sample.into()).unwrap();
    wait(&mut library);
    let query = serde_json::from_value(
        json!({"expression":"status >= 500 AND status < 600","include":{"method":["GET"]}}),
    )
    .unwrap();
    let rows = library.filtered_context(id, 1, 3, Some(&query)).unwrap();
    assert_eq!(rows[0]["excluded"], false);
    assert_eq!(rows[1]["excluded"], true);
    assert_eq!(rows[0]["fields"]["status"], "504");
    assert_eq!(rows[0]["level"], "INFO");
    assert_eq!(rows[0]["fields"]["ip"], "127.0.0.1");
    assert_eq!(rows[0]["fields"]["bytes"], "900");
    assert_eq!(rows[0]["ms"], 1250.0);
    assert_eq!(rows[1]["fields"]["method"], "POST");
    assert_eq!(rows[1]["fields"]["path"], "/reports");
    assert_eq!(rows[1]["ms"], 16.0);
    assert!(!masked(rows).to_string().contains("private"));
}
