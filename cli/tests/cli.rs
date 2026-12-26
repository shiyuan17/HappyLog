use serde_json::Value;
use std::{
    fs,
    io::Write,
    process::{Command, Output, Stdio},
};

fn run(args: &[&str], data: &[u8]) -> Output {
    let mut process = Command::new(env!("CARGO_BIN_EXE_happylog"))
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    process.stdin.take().unwrap().write_all(data).unwrap();
    process.wait_with_output().unwrap()
}

#[test]
fn piped_text_is_plain_and_control_free() {
    let result = run(&[], b"\x1b[31mERROR\x1b[0m failed\r\nsecond\x07\nlast");
    assert!(result.status.success());
    assert_eq!(result.stdout, b"ERROR failed\nsecond\nlast\n");
    assert!(result.stderr.is_empty());
    let output = run(&["--redact", "--json"], b"INFO password=private_value\n");
    assert!(output.status.success());
    assert!(
        !String::from_utf8(output.stdout)
            .unwrap()
            .contains("private_value")
    );
}

#[test]
fn json_predicate_and_level() {
    let sample = include_bytes!("../../desktop/examples/gateway.jsonl");
    let result = run(
        &[
            "--level",
            "error,warn",
            "--query",
            "duration >= 1000ms",
            "--json",
            "-",
        ],
        sample,
    );
    assert!(result.status.success(), "{:?}", result.stderr);
    let event: Value = serde_json::from_slice(&result.stdout).unwrap();
    assert_eq!(event["level"], "ERROR");
    assert_eq!(event["trace"], "A002");
    assert_eq!(event["source"], "stdin");
    assert_eq!(event["ms"], 5000.0);
    let output = run(&["--stats", "--regex", "A00[24]"], sample);
    assert_eq!(output.stdout, b"total\t2\nERROR\t1\nWARN\t1\n");
}

#[test]
fn analysis_uses_the_shared_engine() {
    for (kind, file) in [
        ("sql", "database.log"),
        ("http", "gateway.jsonl"),
        ("clusters", "gateway.jsonl"),
    ] {
        let path = format!("{}/../desktop/examples/{file}", env!("CARGO_MANIFEST_DIR"));
        let output = run(&["--analyze", kind, &path], b"");
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let report: Value = serde_json::from_slice(&output.stdout).unwrap();
        if kind == "clusters" {
            assert!(!report["top"].as_array().unwrap().is_empty())
        } else {
            assert_eq!(report["stats"]["valid"], if kind == "sql" { 3 } else { 2 })
        }
    }
}

#[test]
fn since_omits_missing_and_old_timestamps() {
    let output = run(
        &["--since", "30m"],
        b"old\n2001-02-03T00:01:56Z INFO old\n2099-10-11T00:01:56Z INFO later\n",
    );
    assert_eq!(output.stdout, b"2099-10-11T00:01:56Z INFO later\n");
}

#[test]
fn directory_and_tail_across_blocks() {
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path().join("sub");
    fs::create_dir(&folder).unwrap();
    fs::write(
        dir.path().join("one.log"),
        format!("skip\n{}\n\nlast\n", "x".repeat(75000)),
    )
    .unwrap();
    fs::write(folder.join("two.txt"), "skip\nsecond\n结束").unwrap();
    fs::write(folder.join("ignored.bin"), "not a log").unwrap();
    let result = run(&["-n", "2", dir.path().to_str().unwrap()], b"");
    assert_eq!(result.stdout, "\nlast\nsecond\n结束\n".as_bytes());
    let result = run(&["-n", "0", dir.path().to_str().unwrap()], b"");
    assert!(result.stdout.is_empty() && result.status.success());
}

#[test]
fn malformed_input_is_not_silently_accepted() {
    for args in [
        &["--regex", "["][..],
        &["--query", "level =="],
        &["--query", "| stats count()"],
        &["--since", "x"],
        &["--tui"],
        &["/missing/happylog-missing-file"],
    ] {
        let output = run(args, b"");
        assert!(!output.status.success(), "{args:?}");
        assert!(output.stdout.is_empty());
        assert!(!output.stderr.is_empty());
    }
}
