use crate::{Result, Settings, data::EPOCH, distribution, ms};
use happylog::lab;
use serde_json::{Value, json};
use std::{
    fs::{self, File},
    io::{BufReader, BufWriter, Read, Write},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

enum Db {
    Sqlite(rusqlite::Connection),
    #[cfg(feature = "duckdb-engine")]
    Duck(duckdb::Connection),
}

pub fn sqlite(settings: &Settings) -> Result<Value> {
    let start = Instant::now();
    let db = rusqlite::Connection::open("bench.db")?;
    db.execute_batch(&format!(
        "PRAGMA journal_mode=OFF; PRAGMA temp_store=FILE; PRAGMA cache_size=-{};
         BEGIN; CREATE TABLE matches(source, line, offset, stamp, level, service, status,
         kind, type, hit, first_key, second_key, end_line, trace, ms);",
        settings.memory * 1024
    ))?;
    lab::register_quantiles(&db)?;
    let mut writer = lab::SqlWriter::new(&db)?;
    let mut report = settings.feed(|event| writer.push(event))?;
    writer.finish()?;
    db.execute_batch("COMMIT")?;
    report["load_ms"] = json!(ms(start));
    report["version"] = json!(rusqlite::version());
    Db::Sqlite(db).compare(settings, report)
}

#[cfg(feature = "duckdb-engine")]
pub fn duckdb(settings: &Settings) -> Result<Value> {
    let start = Instant::now();
    let db = duckdb::Connection::open("bench.db")?;
    db.execute_batch(&format!(
        "SET threads=4; SET memory_limit='{}MiB'; SET temp_directory='spill';
         SET max_temp_directory_size='20GiB'; SET autoinstall_known_extensions=false;
         SET autoload_known_extensions=false;
         CREATE TABLE matches(source INTEGER, line BIGINT, \"offset\" BIGINT, stamp BIGINT,
         level VARCHAR, service VARCHAR, status VARCHAR, kind VARCHAR, \"type\" VARCHAR,
         hit BOOLEAN, first_key BIGINT, second_key BIGINT, end_line BIGINT, trace VARCHAR, ms DOUBLE);",
        settings.memory
    ))?;
    let mut writer = db.appender("matches")?;
    let mut report = settings.feed(|event| {
        writer.append_row(duckdb::params![
            0_i32,
            event.line as i64,
            event.offset as i64,
            event.order,
            event.level,
            event.service,
            event.fields.get("status"),
            event.fields.get("kind"),
            event.fields.get("type"),
            false,
            Option::<i64>::None,
            Option::<i64>::None,
            event.end as i64,
            event.trace,
            event.ms
        ])?;
        Ok(())
    })?;
    writer.flush()?;
    drop(writer);
    db.execute_batch("CHECKPOINT")?;
    report["load_ms"] = json!(ms(start));
    report["version"] = json!(db.query_row("SELECT version()", [], |row| row.get::<_, String>(0))?);
    Db::Duck(db).compare(settings, report)
}

impl Db {
    fn scalar(&self, sql: &str) -> Result<i64> {
        Ok(match self {
            Self::Sqlite(db) => db.query_row(sql, [], |row| row.get(0))?,
            #[cfg(feature = "duckdb-engine")]
            Self::Duck(db) => db.query_row(sql, [], |row| row.get(0))?,
        })
    }

    fn sort(&self, order: &str) -> Result<()> {
        let sql = format!("SELECT line FROM matches ORDER BY {order}, line ASC");
        let mut file = BufWriter::with_capacity(1 << 20, File::create("order.bin")?);
        let mut push = |line: i64| -> Result<()> {
            file.write_all(&u32::try_from(line)?.to_le_bytes())?;
            Ok(())
        };
        match self {
            Self::Sqlite(db) => {
                let mut stmt = db.prepare(&sql)?;
                let mut rows = stmt.query([])?;
                while let Some(row) = rows.next()? {
                    push(row.get(0)?)?;
                }
            }
            #[cfg(feature = "duckdb-engine")]
            Self::Duck(db) => {
                use duckdb::arrow::{
                    array::Int64Array,
                    datatypes::{DataType, Field, Schema},
                };
                let schema = Schema::new(vec![Field::new("line", DataType::Int64, false)]);
                let mut stmt = db.prepare(&sql)?;
                for batch in stmt.stream_arrow([], schema.into())? {
                    let values = batch
                        .column(0)
                        .as_any()
                        .downcast_ref::<Int64Array>()
                        .ok_or("expected BIGINT")?;
                    for &line in values.values() {
                        push(line)?;
                    }
                }
            }
        }
        file.flush()?;
        Ok(())
    }

    fn interrupt(&self) -> Result<Value> {
        let cancel: Box<dyn Fn() + Send> = match self {
            Self::Sqlite(db) => {
                let handle = db.get_interrupt_handle();
                Box::new(move || handle.interrupt())
            }
            #[cfg(feature = "duckdb-engine")]
            Self::Duck(db) => {
                let handle = db.interrupt_handle();
                Box::new(move || handle.interrupt())
            }
        };
        let (stop, wait) = mpsc::channel::<()>();
        let worker = thread::spawn(move || {
            let mut first = None;
            while wait.recv_timeout(Duration::from_millis(10))
                == Err(mpsc::RecvTimeoutError::Timeout)
            {
                first.get_or_insert_with(Instant::now);
                cancel();
            }
            first
        });
        let result = self.scalar(
            "WITH part AS (SELECT line FROM matches LIMIT 10000)
            SELECT CAST(sum((a.line+b.line)%127) AS BIGINT) FROM part a CROSS JOIN part b",
        );
        let end = Instant::now();
        drop(stop);
        let first = worker.join().unwrap();
        let interrupted = match result {
            Err(error) if error.to_string().to_lowercase().contains("interrupt") => true,
            Err(error) => return Err(error),
            Ok(_) => false,
        };
        assert_eq!(self.scalar("SELECT 1")?, 1);
        Ok(
            json!({"interrupted":interrupted,"stop_ms":first.map(|time|end.saturating_duration_since(time).as_secs_f64()*1000.0)}),
        )
    }

    fn compare(&self, settings: &Settings, mut report: Value) -> Result<Value> {
        report["base_bytes"] = json!(fs::metadata("bench.db")?.len());
        if settings.case.ends_with("-load-keys") {
            let count = self.scalar("SELECT count(*) FROM matches")?;
            let sum = self.scalar("SELECT CAST(sum(line) AS BIGINT) FROM matches")?;
            assert_eq!(count, settings.rows as i64);
            assert_eq!(sum, count * (count + 1) / 2);
            report["verified_rows"] = json!(count);
            return Ok(report);
        }
        let expected = Oracle::new(settings);
        let queries = [
            ("none", "level='FATAL'".to_string(), 0),
            ("rare", "level='ERROR'".into(), settings.rows / 100),
            ("half", "service='svc1'".into(), expected.half),
            ("all", "line>0".into(), settings.rows),
            (
                "combined",
                format!(
                    "service='svc1' AND stamp>={} AND stamp<{} AND ms>=5000",
                    EPOCH + 15_000_000,
                    EPOCH + 45_000_000
                ),
                expected.combined,
            ),
            (
                "trace",
                format!("trace='{}'", settings.trace(1)),
                expected.trace,
            ),
        ];
        for (name, predicate, count) in &queries {
            let sql = format!("SELECT count(*) FROM matches WHERE {predicate}");
            let mut samples = Vec::new();
            for _ in 0..3 {
                let start = Instant::now();
                let actual = self.scalar(&sql)?;
                samples.push(ms(start));
                assert_eq!(actual, *count as i64, "{name}");
            }
            report["counts_ms"][*name] = distribution(samples);
        }
        let start = Instant::now();
        let grouped = self.scalar(
            "SELECT CAST(coalesce(sum(total),0) AS BIGINT) FROM
            (SELECT service,level,sum(ms) AS total FROM matches GROUP BY service,level) AS agg",
        )?;
        report["group_ms"] = json!(ms(start));
        assert_eq!(grouped, expected.total);
        for percent in [50, 95, 99] {
            let func = match self {
                Self::Sqlite(_) => format!("p{percent}(ms)"),
                #[cfg(feature = "duckdb-engine")]
                Self::Duck(_) => format!("quantile_disc(ms, 0.{percent})"),
            };
            let start = Instant::now();
            let value = self.scalar(&format!(
                "SELECT CAST(coalesce({func},-1) AS BIGINT) FROM matches"
            ))?;
            report[format!("p{percent}_ms")] = json!(ms(start));
            assert_eq!(value, expected.percentile(percent));
        }
        for desc in [true, false] {
            #[cfg(feature = "duckdb-engine")]
            if let Self::Duck(db) = self {
                db.execute_batch("SET profiling_output='sort.json'; SET enable_profiling='json';")?;
            }
            let start = Instant::now();
            let direction = if desc { "DESC" } else { "ASC" };
            self.sort(&format!("ms {direction} NULLS LAST, stamp ASC NULLS LAST"))?;
            report[if desc { "desc_ms" } else { "asc_ms" }] = json!(ms(start));
            #[cfg(feature = "duckdb-engine")]
            if let Self::Duck(db) = self {
                db.execute_batch("PRAGMA disable_profiling")?;
                let stats: Value = serde_json::from_reader(File::open("sort.json")?)?;
                report[if desc {
                    "desc_spill_bytes"
                } else {
                    "asc_spill_bytes"
                }] = stats["system_peak_temp_dir_size"].clone();
                fs::remove_file("sort.json")?;
            }
            check_order(settings, |line| {
                let (duration, time) = settings.keys(line);
                (
                    duration.map_or(i64::MAX, |value| if desc { -value } else { value }),
                    time.unwrap_or(i64::MAX),
                )
            })?;
        }
        if settings.rows <= 1_000_000 {
            for (name, order) in [
                ("monotonic", "line ASC"),
                ("local", "((line-1) >> 10) ASC, stamp ASC NULLS LAST"),
                ("random", "stamp ASC NULLS LAST"),
            ] {
                let start = Instant::now();
                self.sort(order)?;
                report["time_ms"][name] = json!(ms(start));
                check_order(settings, |line| {
                    let time = settings.keys(line).1.unwrap_or(i64::MAX);
                    match name {
                        "monotonic" => (line as i64, 0),
                        "local" => (((line - 1) >> 10) as i64, time),
                        _ => (0, time),
                    }
                })?;
            }
        }
        let start = Instant::now();
        let maximum = self.scalar("SELECT CAST(coalesce(max(ms),-1) AS BIGINT) FROM matches")?;
        let mean =
            self.scalar("SELECT CAST(round(coalesce(avg(ms),-1)*1000000) AS BIGINT) FROM matches")?;
        report["max_avg_ms"] = json!(ms(start));
        assert_eq!(maximum, expected.percentile(100));
        let valid = expected.histogram.iter().sum::<u64>();
        let average = if valid == 0 {
            -1.0
        } else {
            expected.total as f64 / valid as f64
        };
        assert!((mean as f64 - average * 1e6).abs() <= 1.0);
        report["cancel"] = self.interrupt()?;
        let start = Instant::now();
        let index: Result<()> = match self {
            Self::Sqlite(db) => db
                .execute_batch(
                    "CREATE INDEX faults ON matches(level) WHERE level IN ('ERROR','FATAL');
                 CREATE INDEX by_trace ON matches(trace) WHERE trace<>'';",
                )
                .map_err(Into::into),
            #[cfg(feature = "duckdb-engine")]
            Self::Duck(db) => db
                .execute_batch("CREATE INDEX by_trace ON matches(trace); CHECKPOINT;")
                .map_err(Into::into),
        };
        report["index_ms"] = json!(ms(start));
        match index {
            Ok(()) => {
                report["indexed_bytes"] = json!(fs::metadata("bench.db")?.len());
                let sql = format!(
                    "SELECT count(*) FROM matches WHERE trace<>'' AND trace='{}'",
                    settings.trace(1)
                );
                let start = Instant::now();
                assert_eq!(self.scalar(&sql)?, expected.trace as i64);
                report["trace_indexed_ms"] = json!(ms(start));
            }
            Err(error) if error.to_string().to_lowercase().contains("out of memory") => {
                report["index_error"] = json!(error.to_string());
                assert_eq!(
                    self.scalar("SELECT count(*) FROM matches")?,
                    settings.rows as i64
                );
            }
            Err(error) => return Err(error),
        }
        Ok(report)
    }
}

fn check_order(settings: &Settings, keys: impl Fn(u64) -> (i64, i64)) -> Result<()> {
    let file = File::open("order.bin")?;
    assert_eq!(file.metadata()?.len(), settings.rows * 4);
    let mut input = BufReader::with_capacity(1 << 20, file);
    let mut previous = None;
    for _ in 0..settings.rows {
        let mut bytes = [0; 4];
        input.read_exact(&mut bytes)?;
        let line = u64::from(u32::from_le_bytes(bytes));
        assert!((1..=settings.rows).contains(&line));
        let key = (keys(line), line);
        assert!(
            previous.is_none_or(|before| before < key),
            "incorrect order at line {line}"
        );
        previous = Some(key);
    }
    Ok(())
}

#[derive(Default)]
struct Oracle {
    half: u64,
    combined: u64,
    trace: u64,
    total: i64,
    histogram: Vec<u64>,
}

impl Oracle {
    fn new(settings: &Settings) -> Self {
        let mut result = Self {
            histogram: vec![0; 10007],
            ..Self::default()
        };
        for line in 1..=settings.rows {
            let (duration, time) = settings.keys(line);
            let half = line % 128 >= 64;
            result.half += u64::from(half);
            result.trace += u64::from(if settings.high {
                line <= 8
            } else {
                (line - 1) % 256 < 8
            });
            if let Some(value) = duration {
                result.total += value;
                result.histogram[value as usize] += 1;
                result.combined += u64::from(
                    half && value >= 5000
                        && time.is_some_and(|stamp| {
                            (15_000_000..45_000_000).contains(&(stamp - EPOCH))
                        }),
                );
            }
        }
        result
    }

    fn percentile(&self, percent: u64) -> i64 {
        let mut rank = (self.histogram.iter().sum::<u64>() * percent).div_ceil(100);
        if rank == 0 {
            return -1;
        }
        for (value, &count) in self.histogram.iter().enumerate() {
            if rank <= count {
                return value as i64;
            }
            rank -= count;
        }
        unreachable!()
    }
}
