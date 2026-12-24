use serde_json::Value;
use std::process::Command;

fn run(coverage: &str, trace: &str, cases: &str) {
    let output = Command::new(env!("CARGO_BIN_EXE_storage-lab"))
        .env_remove("HAPPYLOG_LAB_INPUT")
        .args(["12345", coverage, trace, "128", cases])
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let records = String::from_utf8(output.stdout).unwrap();
    assert_eq!(records.lines().count(), cases.split(',').count());
    for (line, case) in records.lines().zip(cases.split(',')) {
        let record: Value = serde_json::from_str(line).unwrap();
        assert_eq!(record["case"], case);
        assert_eq!(record["rows"], 12345);
        assert!(record["index_error"].is_null());
    }
}

#[test]
fn sqlite_pipeline() {
    run(
        "50",
        "high",
        "read,boundary,parse,sqlite,app,page,sqlite-load-keys",
    );
    run("0", "low", "sqlite-keys,bitmap-keys");
}

#[cfg(feature = "duckdb-engine")]
#[test]
fn duckdb_pipeline() {
    run("100", "high", "duckdb,duckdb-keys");
    run("0", "low", "duckdb-keys");
}
