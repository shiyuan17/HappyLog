use crate::{Result, Settings};
use happylog::{Event, lab};
use serde_json::{Value, json};
use std::{
    fs::File,
    io::{BufWriter, Write},
    path::Path,
    time::Instant,
};

pub const WIDTH: u64 = 500;
pub const EPOCH: i64 = 1_735_689_600_000_000;

impl Settings {
    pub fn trace(&self, line: u64) -> String {
        let number = (line - 1) / 8;
        format!("t{:010}", if self.high { number } else { number % 32 })
    }

    pub fn keys(&self, line: u64) -> (Option<i64>, Option<i64>) {
        let mixed = (line as u32).wrapping_mul(2_654_435_761);
        let ms = (mixed % 100 < self.coverage).then_some(i64::from(mixed % 10007));
        let time =
            (!line.is_multiple_of(91)).then_some(EPOCH + (line * 37 % 60) as i64 * 1_000_000);
        (ms, time)
    }

    pub fn generate(&self, path: &Path) -> Result<()> {
        let mut file = BufWriter::with_capacity(1 << 20, File::create(path)?);
        let mut buffer = Vec::with_capacity(WIDTH as usize);
        for line in 1..=self.rows {
            let (ms, time) = self.keys(line);
            let level = if line.is_multiple_of(100) {
                "ERROR"
            } else {
                "INFO"
            };
            let trace = self.trace(line);
            let service = line % 128 / 64;
            buffer.clear();
            write!(
                buffer,
                r#"{{"level":"{level}","service":"svc{service}","trace":"{trace}","status":"200","kind":"http","type":"request","#
            )?;
            if let Some(ms) = ms {
                write!(buffer, r#""duration_ms":{ms},"#)?;
            }
            if time.is_some() {
                write!(buffer, r#""ts":"2025-01-01T00:00:{:02}Z","#, line * 37 % 60)?;
            }
            write!(buffer, r#""message":"request {line} "#)?;
            buffer.resize(WIDTH as usize - 3, b'x');
            buffer.extend_from_slice(b"\"}\n");
            file.write_all(&buffer)?;
        }
        file.flush()?;
        Ok(())
    }

    pub fn feed(&self, mut consume: impl FnMut(&Event) -> Result<()>) -> Result<Value> {
        if !self.case.ends_with("-keys") {
            return lab::scan(&self.input, true, consume);
        }
        let start = Instant::now();
        let mut event = Event {
            id: 0,
            line: 0,
            end: 0,
            offset: 0,
            raw: String::new(),
            fields: [("status", "200"), ("kind", "http"), ("type", "request")]
                .map(|(name, value)| (name.into(), value.into()))
                .into(),
            time: String::new(),
            level: String::new(),
            service: String::new(),
            trace: String::new(),
            message: String::new(),
            ms: None,
            issue: String::new(),
            order: None,
            shift_ms: None,
        };
        for line in 1..=self.rows {
            let (ms, time) = self.keys(line);
            event.line = line;
            event.end = line;
            event.offset = (line - 1) * WIDTH;
            event.ms = ms.map(|value| value as f64);
            event.order = time;
            event.level.clear();
            event.level.push_str(if line.is_multiple_of(100) {
                "ERROR"
            } else {
                "INFO"
            });
            event.service.clear();
            event
                .service
                .push_str(if line % 128 < 64 { "svc0" } else { "svc1" });
            if line % 8 == 1 {
                event.trace = self.trace(line);
            }
            consume(&event)?;
        }
        Ok(json!({"rows": self.rows, "projected_ms": crate::ms(start)}))
    }
}
