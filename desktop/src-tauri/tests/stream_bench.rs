use happylog::Library;
use std::{
    io::Read,
    thread,
    time::{Duration, Instant},
};

struct Numbered {
    next: u64,
    limit: u64,
}
impl Read for Numbered {
    fn read(&mut self, output: &mut [u8]) -> std::io::Result<usize> {
        let mut written = 0;
        while written + 500 <= output.len() && self.next <= self.limit {
            let record = &mut output[written..written + 500];
            record.fill(b' ');
            let prefix = format!("INFO seq={} ", self.next);
            record[..prefix.len()].copy_from_slice(prefix.as_bytes());
            record[499] = b'\n';
            self.next += 1;
            written += 500;
        }
        Ok(written)
    }
}
#[test]
#[ignore = "accelerated 18M + 1.5M live inputs"]
fn bounded_stream() {
    for limit in [18_000_000, 1_500_000] {
        let mut library = Library::default();
        let start = Instant::now();
        let id = library.pipe(Numbered { next: 1, limit }).unwrap();
        let mut peak = 0;
        let mut polls = vec![];
        loop {
            let tick = Instant::now();
            let state = library.status();
            let live = &state["files"][0]["live"];
            let seen = live["received"].as_u64().unwrap();
            let kept = live["retained"].as_u64().unwrap();
            let bytes = live["bytes"].as_u64().unwrap();
            peak = peak.max(bytes);
            assert!(bytes <= 16 * 1024 * 1024);
            assert_eq!(seen, kept + live["evicted"].as_u64().unwrap());
            if kept > 0 {
                let rows = library
                    .view(&[id], kept.saturating_sub(64) as usize, false)
                    .unwrap();
                for (index, row) in rows.as_array().unwrap().iter().rev().enumerate() {
                    assert_eq!(row["fields"]["seq"], (seen - index as u64).to_string());
                }
            }
            polls.push(tick.elapsed());
            if live["ended"] == true {
                assert_eq!(seen, limit);
                break;
            }
            thread::sleep(Duration::from_millis(50))
        }
        polls.sort();
        println!(
            "{limit} records {:?}, peak bytes {peak}, {} polls P95 {:?}",
            start.elapsed(),
            polls.len(),
            polls[(polls.len() * 95).div_ceil(100) - 1]
        )
    }
}
