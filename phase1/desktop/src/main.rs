//! A timed, self-contained desktop experiment. Only the supplied inputs are readable.
use happylog_probe::{Config, Control, ms, peak_bytes, pipe::Window, scan};
use serde_json::{Value, json};
use std::{
    fs::File,
    io::{self, Read},
    path::PathBuf,
    sync::{Arc, Mutex, atomic::Ordering::Relaxed},
    thread,
    time::Instant,
};
use tauri::{AppHandle, State};

#[derive(Default)]
struct Run {
    ctl: Control,
    stopped: Mutex<Option<Instant>>,
    done: Mutex<Option<Value>>,
    live: Mutex<Option<Value>>,
}

struct Probe {
    seconds: u32,
    paths: Vec<PathBuf>,
    run: Arc<Run>,
    file: Mutex<Option<File>>,
}

fn work(run: &Run, paths: &[PathBuf]) -> io::Result<Value> {
    if paths.is_empty() {
        let mut window = Window::new(8 * 1024 * 1024);
        let mut update = None;
        window.observe(io::stdin().lock(), |w| {
            if w.seen != 0 && update.is_none_or(|t| ms(t) > 50.0) {
                *run.live.lock().unwrap() = Some(snapshot(w));
                update = Some(Instant::now());
            }
        })?;
        *run.live.lock().unwrap() = Some(snapshot(&window));
        return Ok(
            json!({"seen":window.seen,"retained":window.rows.len(),"oversized":window.oversized}),
        );
    }
    let cfg = Config {
        chunk: 1024 * 1024,
        stride: 256,
        workers: 2,
        nocache: false,
    };
    let mut scans = 0;
    while !run.ctl.cancel.load(Relaxed) {
        let _indexes = scan(paths, cfg, b"HAPPYLOG_NEVER_PRESENT", &run.ctl)?;
        if !run.ctl.cancel.load(Relaxed) {
            scans += 1
        }
    }
    let stop_ms = run.stopped.lock().unwrap().map(ms);
    Ok(
        json!({"complete_scans":scans,"stop_ms":stop_ms,"scanned_bytes":run.ctl.bytes.load(Relaxed)}),
    )
}

fn snapshot(w: &Window) -> Value {
    let rows: Vec<_> = w
        .rows
        .iter()
        .skip(w.rows.len().saturating_sub(48))
        .map(|v| {
            String::from_utf8_lossy(&v[..v.len().min(2048)])
                .trim_end()
                .to_owned()
        })
        .collect();
    json!({"rows":rows,"seen":w.seen})
}

#[tauri::command]
fn start(probe: State<Probe>) -> Value {
    let run = probe.run.clone();
    let paths = probe.paths.clone();
    let count = paths.len();
    thread::spawn(move || {
        let outcome = work(&run, &paths).unwrap_or_else(|e| json!({"error":e.to_string()}));
        *run.done.lock().unwrap() = Some(outcome);
    });
    json!({"seconds":probe.seconds,"count":count})
}

#[tauri::command]
fn page(probe: State<Probe>) -> Result<Vec<String>, String> {
    // On the UI test path stream only a bounded page of real records per request.
    let mut input = probe.file.lock().unwrap();
    if input.is_none() {
        let path = probe.paths.first().ok_or("not in file mode")?;
        *input = Some(File::open(path).map_err(|e| e.to_string())?);
    }
    let file = input.as_mut().unwrap();
    let mut buf = Vec::new();
    file.take(128 * 1024)
        .read_to_end(&mut buf)
        .map_err(|e| e.to_string())?;
    let Some(end) = buf
        .iter()
        .enumerate()
        .filter_map(|(i, &b)| (b == b'\n').then_some(i))
        .take(48)
        .last()
    else {
        return Err("need more newline-delimited sample data".into());
    };
    use std::io::Seek;
    file.seek_relative((end + 1) as i64 - buf.len() as i64)
        .map_err(|e| e.to_string())?;
    Ok(String::from_utf8_lossy(&buf[..=end])
        .lines()
        .map(str::to_owned)
        .collect())
}

#[tauri::command]
fn status(probe: State<Probe>) -> Value {
    let done = probe.run.done.lock().unwrap().clone();
    let live = probe.run.live.lock().unwrap().take();
    json!({"done":done,"live":live,"bytes":probe.run.ctl.bytes.load(Relaxed)})
}

#[tauri::command]
fn cancel(probe: State<Probe>) {
    *probe.run.stopped.lock().unwrap() = Some(Instant::now());
    probe.run.ctl.cancel.store(true, Relaxed);
}

#[tauri::command]
fn painted(through: u64) {
    println!("{}", json!({"painted":through}));
}

#[tauri::command]
fn finish(app: AppHandle, metrics: Value) {
    println!("{}", json!({"ui":metrics,"host_peak_bytes":peak_bytes()}));
    app.exit(if metrics.get("error").is_some() { 1 } else { 0 });
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let mode = args.next().ok_or("expected SECONDS FILE... or pipe")?;
    let (seconds, paths) = if mode == "pipe" {
        (0, vec![])
    } else {
        let seconds = mode.parse::<u32>()?;
        let paths: Vec<_> = args.map(PathBuf::from).collect();
        if seconds == 0 || paths.is_empty() {
            return Err("expected SECONDS FILE...".into());
        }
        (seconds, paths)
    };
    let probe = Probe {
        seconds,
        paths,
        run: Arc::default(),
        file: Mutex::default(),
    };

    tauri::Builder::default()
        .manage(probe)
        .invoke_handler(tauri::generate_handler![
            start, page, status, cancel, painted, finish
        ])
        .run(tauri::generate_context!())?;
    Ok(())
}
