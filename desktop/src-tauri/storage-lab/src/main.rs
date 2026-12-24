mod app;
mod bitmap;
mod data;
mod probe;
mod sql;

use happylog::lab;
use serde_json::{Value, json};
use std::{
    env, fs,
    io::{BufReader, copy, sink},
    path::PathBuf,
    process::Command,
    time::Instant,
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

struct Settings {
    rows: u64,
    coverage: u32,
    high: bool,
    memory: u32,
    case: String,
    input: PathBuf,
}

fn ms(start: Instant) -> f64 {
    start.elapsed().as_secs_f64() * 1000.0
}

fn distribution(mut times: Vec<f64>) -> Value {
    times.sort_unstable_by(f64::total_cmp);
    let quantile = |percent: usize| times[(times.len() * percent).div_ceil(100) - 1];
    json!({"n":times.len(), "p50":quantile(50), "p95":quantile(95), "max":quantile(100)})
}

impl Settings {
    fn run(&self) -> Result<Value> {
        match self.case.as_str() {
            "read" => {
                let file = fs::File::open(&self.input)?;
                let bytes = copy(&mut BufReader::with_capacity(1 << 20, file), &mut sink())?;
                assert_eq!(bytes, self.rows * data::WIDTH);
                Ok(json!({"rows": self.rows, "bytes":bytes}))
            }
            "boundary" => lab::scan(&self.input, false, |_| Ok(())),
            "parse" => self.feed(|event| {
                std::hint::black_box(event);
                Ok(())
            }),
            "app" => app::run(self),
            "page" => app::replay(self),
            "bitmap-keys" => Ok(bitmap::run(self.rows as usize)),
            "sqlite" | "sqlite-keys" | "sqlite-load-keys" => sql::sqlite(self),
            #[cfg(feature = "duckdb-engine")]
            "duckdb" | "duckdb-keys" | "duckdb-load-keys" => sql::duckdb(self),
            _ => Err("unknown case or missing duckdb-engine feature".into()),
        }
    }
}

fn main() -> Result<()> {
    let args = env::args().skip(1).collect::<Vec<_>>();
    if args.len() != 5 {
        return Err(
            "usage: storage-lab ROWS COVERAGE_PERCENT high|low MEMORY_MIB CASE[,CASE...]".into(),
        );
    }
    let mut settings = Settings {
        rows: args[0].parse()?,
        coverage: args[1].parse()?,
        high: match args[2].as_str() {
            "high" => true,
            "low" => false,
            _ => return Err("trace cardinality must be high or low".into()),
        },
        memory: args[3].parse()?,
        case: args[4].clone(),
        input: PathBuf::new(),
    };
    if !(128..=200_000_000).contains(&settings.rows)
        || settings.coverage > 100
        || !(32..=4096).contains(&settings.memory)
    {
        return Err("expected 128..200000000 rows, 0..100 percent and 32..4096 MiB".into());
    }
    if let Some(input) = env::var_os("HAPPYLOG_LAB_INPUT") {
        settings.input = input.into();
        let dir = env::current_dir()?;
        if env::var_os("HAPPYLOG_CONFIG_DIR")
            .map(PathBuf::from)
            .as_ref()
            != Some(&dir)
            || !dir.join("spill").is_dir()
            || dir.join("bench.db").exists()
            || dir.join("order.bin").exists()
        {
            return Err("worker requires a fresh isolated lab directory".into());
        }
        let mut output = probe::measure(&dir, || settings.run())?;
        assert_eq!(output["rows"], settings.rows);
        output["case"] = json!(settings.case);
        output["trace"] = json!(args[2]);
        output["coverage"] = json!(settings.coverage);
        output["memory_mib"] = json!(settings.memory);
        println!("{output}");
        return Ok(());
    }
    let root = tempfile::tempdir()?;
    let input = root.path().join("input.jsonl");
    if args[4].split(',').any(|case| !case.ends_with("-keys")) {
        settings.generate(&input)?;
    }
    for case in args[4].split(',') {
        let scratch = tempfile::tempdir_in(root.path())?;
        let dir = scratch.path();
        let spill = dir.join("spill");
        fs::create_dir(&spill)?;
        fs::write(
            dir.join("settings.json"),
            json!({"cache_dir":dir,"cache_quota_mib":32768}).to_string(),
        )?;
        let status = Command::new(env::current_exe()?)
            .args(&args[..4])
            .arg(case)
            .current_dir(dir)
            .env("HAPPYLOG_LAB_INPUT", &input)
            .env("HAPPYLOG_CONFIG_DIR", dir)
            .env("TEMP", &spill)
            .env("TMP", &spill)
            .env("TMPDIR", &spill)
            .status()?;
        scratch.close()?;
        if !status.success() {
            return Err(format!("{case} failed: {status}").into());
        }
    }
    root.close()?;
    Ok(())
}
