use happylog::Library;
use serde_json::{Value, json};
use std::{
    fs,
    io::{Read, Write},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

struct Input(mpsc::Receiver<Vec<u8>>);
impl Read for Input {
    fn read(&mut self, output: &mut [u8]) -> std::io::Result<usize> {
        let Ok(message) = self.0.recv() else {
            return Ok(0);
        };
        output[..message.len()].copy_from_slice(&message);
        Ok(message.len())
    }
}
fn wait(library: &mut Library, condition: impl Fn(&Value) -> bool) -> Value {
    let start = Instant::now();
    loop {
        let state = library.status()["files"][0].clone();
        if condition(&state["live"]) {
            return state;
        }
        assert!(start.elapsed() < Duration::from_secs(8), "{state}");
        thread::sleep(Duration::from_millis(10))
    }
}
#[test]
fn pipe_record_and_reopen() {
    let directory = tempfile::tempdir().unwrap();
    let output = directory.path().join("range.log");
    let mut library = Library::default();
    let (sender, receiver) = mpsc::channel();
    let id = library.pipe(Input(receiver)).unwrap();
    let send = |first: usize, last: usize| {
        let lines = (first..=last)
            .map(|index| format!("INFO seq={index}\n"))
            .collect::<String>();
        sender.send(lines.into_bytes()).unwrap()
    };
    send(1, 200);
    wait(&mut library, |live| live["received"] == 200);
    library
        .stream_action(id, "record", Some(output.clone()))
        .unwrap();
    library.stream_action(id, "pause", None).unwrap();
    send(201, 800);
    let state = wait(&mut library, |live| live["recorded"] == 600);
    assert_eq!(state["count"], 200);
    assert_eq!(state["live"]["unseen"], 600);
    library.stream_action(id, "finish", None).unwrap();
    assert!(
        library
            .stream_action(id, "record", Some(output.clone()))
            .is_err()
    );
    send(801, 1000);
    wait(&mut library, |live| live["received"] == 1000);
    library.stream_action(id, "resume", None).unwrap();
    assert_eq!(library.status()["files"][0]["count"], 1000);
    library.stream_action(id, "clear", None).unwrap();
    assert_eq!(library.status()["files"][0]["count"], 0);
    drop(library);
    assert_eq!(
        fs::read_to_string(&output).unwrap(),
        (201..=800)
            .map(|index| format!("INFO seq={index}\n"))
            .collect::<String>()
    );
    let mut library = Library::default();
    library.add(vec![output]);
    for _ in 0..100 {
        if library.status()["files"][0]["done"] == true {
            break;
        }
        thread::sleep(Duration::from_millis(5))
    }
    assert_eq!(
        library.view(&[1], 599, false).unwrap()[0]["fields"]["seq"],
        "800"
    );
}
#[test]
fn rotate_pause_and_truncate() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("current.log");
    fs::write(&path, "before\n").unwrap();
    let mut library = Library::default();
    library.add(vec![path.clone()]);
    library.follow(1, false).unwrap();
    let mut file = fs::OpenOptions::new().append(true).open(&path).unwrap();
    let bytes = "中文\n".as_bytes();
    file.write_all(&bytes[..1]).unwrap();
    wait(&mut library, |live| live["partial"] == true);
    file.write_all(&bytes[1..]).unwrap();
    wait(&mut library, |live| live["received"] == 1);
    library.stream_action(1, "stop", None).unwrap();
    file.write_all(b"old\n").unwrap();
    fs::rename(&path, dir.path().join("old.log")).unwrap();
    fs::write(&path, "new\n").unwrap();
    library.stream_action(1, "read", None).unwrap();
    wait(&mut library, |live| {
        live["rotations"] == 1 && live["received"] == 3
    });
    let rows = library.view(&[1], 0, false).unwrap();
    assert_eq!(
        json!([rows[0]["raw"], rows[1]["raw"], rows[2]["raw"]]),
        json!(["中文", "old", "new"])
    );
    fs::write(&path, "x\n").unwrap();
    wait(&mut library, |live| {
        live["received"] == 4 && live["warning"].as_str().unwrap().contains("截断")
    });
}
#[test]
fn paused_filter_and_pressure() {
    let mut library = Library::default();
    let (sender, receiver) = mpsc::channel();
    let id = library.pipe(Input(receiver)).unwrap();
    library.stream_action(id, "pause", None).unwrap();
    let data = (0..1000)
        .map(|index| if index % 10 == 0 { "ERROR\n" } else { "INFO\n" })
        .collect::<String>();
    sender.send(data.into_bytes()).unwrap();
    let state = wait(&mut library, |live| live["received"] == 1000);
    assert_eq!(state["count"], 0);
    let pending = library
        .pending_matches(
            serde_json::from_value(json!({"ids":[id],"include":{"level":["ERROR"]}})).unwrap(),
        )
        .unwrap();
    assert_eq!(pending, json!({"count":100,"partial":false}));
    library.stream_action(id, "resume", None).unwrap();
    assert_eq!(library.status()["files"][0]["count"], 1000);
    library
        .search(
            1,
            serde_json::from_value(json!({"ids":[id],"include":{"level":["ERROR"]}})).unwrap(),
        )
        .unwrap();
    for _ in 0..200 {
        let status = library.poll_query(1).unwrap();
        if status["summary"].is_object() {
            assert_eq!(status["summary"]["count"], 100);
            break;
        }
        thread::sleep(Duration::from_millis(5))
    }
    assert_eq!(
        library.query_page(1, 64, None).unwrap()["rows"]
            .as_array()
            .unwrap()
            .len(),
        36
    );
    for _ in 0..5 {
        sender.send("x\n".repeat(10000).into_bytes()).unwrap()
    }
    sender.send("末行".as_bytes().to_vec()).unwrap();
    drop(sender);
    let state = wait(&mut library, |live| live["ended"] == true);
    assert_eq!(state["live"]["evicted"], 1001);
    assert_eq!(state["count"], 50000);
    assert_eq!(library.view(&[id], 49999, false).unwrap()[0]["raw"], "末行");
}
