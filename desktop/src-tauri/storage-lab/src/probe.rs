use crate::Result;
use cpu_time::ProcessTime;
use serde_json::{Value, json};
use std::{
    fs,
    path::Path,
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

fn bytes(dir: &Path) -> u64 {
    fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| {
            let Ok(meta) = entry.metadata() else { return 0 };
            if meta.is_dir() {
                bytes(&entry.path())
            } else {
                meta.len()
            }
        })
        .sum()
}

pub fn measure(dir: &Path, run: impl FnOnce() -> Result<Value>) -> Result<Value> {
    let (done, wait) = mpsc::channel::<()>();
    thread::scope(|scope| {
        let monitor = scope.spawn(move || {
            let mut peak = [0_u64; 3];
            loop {
                let rss = memory_stats::memory_stats().map_or(0, |stats| stats.physical_mem as u64);
                let sample = [rss, bytes(dir), bytes(&dir.join("spill"))];
                for (max, current) in peak.iter_mut().zip(sample) {
                    *max = (*max).max(current);
                }
                if !matches!(
                    wait.recv_timeout(Duration::from_millis(20)),
                    Err(mpsc::RecvTimeoutError::Timeout)
                ) {
                    return peak;
                }
            }
        });
        let cpu = ProcessTime::now();
        let start = Instant::now();
        let result = run();
        let elapsed = crate::ms(start);
        let cpu_ms = cpu.elapsed().as_secs_f64() * 1000.0;
        drop(done);
        let [rss, scratch, spill] = monitor.join().unwrap();
        let mut output = result?;
        output["wall_ms"] = json!(elapsed);
        output["cpu_ms"] = json!(cpu_ms);
        output["peak_rss"] = json!(rss);
        output["peak_scratch"] = json!(scratch);
        output["peak_spill"] = json!(spill);
        Ok(output)
    })
}
