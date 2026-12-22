use happylog_probe::{Config, Control, ms, peak_bytes, pipe::Window, preview, scan};
use serde_json::json;
use std::{env, io, path::PathBuf, sync::atomic::Ordering::Relaxed, thread, time::Instant};

fn number(arg: &str, min: usize, max: usize) -> io::Result<usize> {
    arg.parse()
        .ok()
        .filter(|n| (min..=max).contains(n))
        .ok_or_else(|| io::Error::other(format!("expected {min}..={max}")))
}

fn main() -> io::Result<()> {
    let args: Vec<_> = env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("scan" | "cancel") if args.len() >= 7 => {
            let cfg = Config {
                chunk: number(&args[1], 1, 16384)? * 1024,
                stride: number(&args[2], 0, 1 << 24)?,
                workers: number(&args[3], 1, 32)?,
                nocache: match args[4].as_str() {
                    "normal" => false,
                    "nocache" => true,
                    _ => return Err(io::Error::other("unknown cache mode")),
                },
            };
            let paths: Vec<PathBuf> = args[6..].iter().map(PathBuf::from).collect();
            let start = Instant::now();
            let head = preview(&paths[0], false)?;
            let head_ms = ms(start);
            let start = Instant::now();
            let tail = preview(paths.last().unwrap(), true)?;
            let tail_ms = ms(start);
            let ctl = Control::default();
            let start = Instant::now();
            let mut cancel_at = None;
            let indexes = thread::scope(|s| {
                let job = s.spawn(|| scan(&paths, cfg, args[5].as_bytes(), &ctl));
                if args[0] == "cancel" {
                    while ctl.bytes.load(Relaxed) == 0 && !job.is_finished() {
                        thread::yield_now();
                    }
                    if !job.is_finished() {
                        cancel_at = Some(Instant::now());
                        ctl.cancel.store(true, Relaxed);
                    }
                }
                job.join().unwrap()
            })?;
            let scan_ms = ms(start);
            let cancel_ms = cancel_at.map(ms);
            let mut lookups = Vec::new();
            let mut positions = Vec::new();
            if cfg.stride > 0 && cancel_at.is_none() {
                for (file, index) in paths.iter().zip(&indexes) {
                    if index.rows == 0 {
                        continue;
                    }
                    for row in [index.rows / 2, index.rows - 1] {
                        let t = Instant::now();
                        let offset = index.locate(file, cfg.stride, row)?;
                        lookups.push(ms(t));
                        positions.push(offset);
                    }
                }
            }
            let first = indexes
                .iter()
                .enumerate()
                .find_map(|(i, ix)| ix.first.map(|pos| [i as u64, pos]));
            println!(
                "{}",
                json!({
                    "head_ms":head_ms,"tail_ms":tail_ms,"head_rows":head.len(),
                    "tail_hit":tail.iter().any(|line|line.contains(&args[5])),
                    "scan_ms":scan_ms,"cancel_ms":cancel_ms, "complete":cancel_at.is_none(),
                    "bytes":ctl.bytes.load(Relaxed),"rows":indexes.iter().map(|ix|ix.rows).sum::<u64>(),
                    "hits":indexes.iter().map(|ix|ix.hits).sum::<u64>(),"first":first,
                    "index_bytes":indexes.iter().map(|ix|ix.offsets.len()*8).sum::<usize>(),
                    "lookup_ms":lookups,"offsets":positions,"rss_bytes":peak_bytes()
                })
            );
        }
        Some("pipe") if args.len() == 2 => {
            let mut w = Window::new(number(&args[1], 1, 1024 * 1024 * 1024)?);
            let t = Instant::now();
            w.ingest(io::stdin().lock())?;
            println!(
                "{}",
                json!({"seen":w.seen,"retained":w.rows.len(),"payload_bytes":w.bytes,
                "oversized":w.oversized,"elapsed_ms":ms(t),"rss_bytes":peak_bytes()})
            );
        }
        #[cfg(windows)]
        Some("events") if args.len() == 3 => {
            happylog_probe::events::verify(&args[1], number(&args[2], 1, 1000)?)?
        }
        _ => {
            return Err(io::Error::other(
                "scan|cancel KiB stride workers normal|nocache needle FILE... | pipe BYTES | events CHANNEL LIMIT (Windows)",
            ));
        }
    }
    Ok(())
}
