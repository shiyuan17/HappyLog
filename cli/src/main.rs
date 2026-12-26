mod input;
mod model;
mod ui;

use anyhow::{Context, Result, anyhow, bail};
use clap::Parser;
use happylog_core::{Event, Parser as LogParser, Rule, filter};
use regex::{Regex, RegexBuilder};
use std::{
    collections::BTreeMap,
    fs::File,
    io::{self, IsTerminal, Write},
    path::PathBuf,
    sync::mpsc::Receiver,
    time::{SystemTime, UNIX_EPOCH},
};

#[derive(Parser)]
#[command(
    version,
    about = "HappyLog · interactive Linux log reader and streaming filter"
)]
struct Args {
    #[arg(help = "Text / JSONL files or directories; omit or use - for stdin")]
    paths: Vec<PathBuf>,
    #[arg(
        short,
        long,
        help = "Follow files by name (default: start with last 200 lines)"
    )]
    follow: bool,
    #[arg(
        short = 'n',
        long,
        help = "Start with last N physical lines per file (before filtering)"
    )]
    lines: Option<usize>,
    #[arg(
        long,
        value_delimiter = ',',
        help = "Comma-separated levels, e.g. ERROR,WARN"
    )]
    level: Vec<String>,
    #[arg(
        long,
        conflicts_with = "regex",
        help = "Case-insensitive literal filter"
    )]
    grep: Option<String>,
    #[arg(long, help = "Case-insensitive regular expression")]
    regex: Option<String>,
    #[arg(long, help = "HappyLog predicate, e.g. duration >= 1000ms")]
    query: Option<String>,
    #[arg(long,value_parser=since,help="Only dated records since startup minus 30m, 2h, 1d, etc.")]
    since: Option<i64>,
    #[arg(
        long,
        help = "Mask common sensitive fields before displaying or writing logs"
    )]
    redact: bool,
    #[arg(
        long,
        group = "output",
        help = "Write raw text without interactive controls"
    )]
    plain: bool,
    #[arg(
        long,
        group = "output",
        help = "Write one parsed JSON object per record"
    )]
    json: bool,
    #[arg(
        long,
        group = "output",
        conflicts_with = "follow",
        help = "Count matching records by level at EOF"
    )]
    stats: bool,
    #[arg(long,group="output",value_parser=["sql","http","clusters"],conflicts_with_all=["follow","lines"],help="Static files only: output a masked JSON report")]
    analyze: Option<String>,
    #[arg(long, group = "output", help = "Require interactive mode")]
    tui: bool,
}

fn since(value: &str) -> Result<i64> {
    let (amount, unit) = value
        .split_at_checked(value.len().saturating_sub(1))
        .context("expected 30m, 2h, 1d")?;
    let scale = match unit {
        "s" => 1,
        "m" => 60,
        "h" => 3600,
        "d" => 86400,
        _ => bail!("expected suffix s, m, h or d"),
    };
    let delta = amount
        .parse::<u64>()?
        .checked_mul(scale * 1_000_000)
        .context("range too large")?;
    let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_micros() as i64;
    Ok(now - i64::try_from(delta)?)
}

type Predicate = Box<dyn Fn(&Event) -> bool + Send + Sync>;
fn predicate(expression: &str) -> Result<Predicate> {
    if filter::validate(expression).map_err(|err| anyhow!("{err}"))? {
        bail!("--query accepts predicates only, not aggregate pipelines")
    }
    filter::compile(expression).map_err(anyhow::Error::msg)
}

fn clean(text: &str) -> String {
    happylog_core::strip_ansi(text)
        .chars()
        .filter(|ch| !ch.is_control() || *ch == '\t')
        .collect()
}

struct Reader {
    parser: LogParser,
    levels: Vec<String>,
    since: Option<i64>,
    matcher: Option<Regex>,
    condition: Option<Predicate>,
    redact: bool,
}
impl Reader {
    fn new(args: &Args) -> Result<Self> {
        let pattern = args
            .grep
            .as_ref()
            .map(|word| regex::escape(word))
            .or_else(|| args.regex.clone());
        let matcher = pattern
            .map(|pattern| RegexBuilder::new(&pattern).case_insensitive(true).build())
            .transpose()?;
        let parser = LogParser::new(Rule::default()).map_err(anyhow::Error::msg)?;
        Ok(Self {
            parser,
            matcher,
            levels: args
                .level
                .iter()
                .map(|level| level.trim().to_uppercase())
                .collect(),
            condition: args.query.as_deref().map(predicate).transpose()?,
            since: args.since,
            redact: args.redact,
        })
    }
    fn event(&self, line: input::Line) -> Option<Event> {
        let raw = clean(&line.text);
        if self
            .matcher
            .as_ref()
            .is_some_and(|matcher| !matcher.is_match(&raw))
        {
            return None;
        }
        let mut event = self.parser.event(
            line.source as u32 + 1,
            line.number,
            line.number,
            line.offset,
            raw,
        );
        if (!self.levels.is_empty() && !self.levels.contains(&event.level))
            || self
                .since
                .is_some_and(|cutoff| event.order.is_none_or(|stamp| stamp < cutoff))
            || self
                .condition
                .as_ref()
                .is_some_and(|condition| !condition(&event))
        {
            return None;
        }
        if self.redact {
            let masked = happylog_core::privacy::clean_strict(&event.raw);
            event = self
                .parser
                .event(event.id, event.line, event.end, event.offset, masked);
        }
        Some(event)
    }
}

fn output(
    args: &Args,
    reader: Reader,
    names: &[String],
    rx: Receiver<Result<input::Line>>,
) -> Result<()> {
    let mut counts = BTreeMap::new();
    let mut total = 0_u64;
    let mut out = io::stdout().lock();
    for item in rx {
        let line = item?;
        let name = &names[line.source];
        if args.plain
            && args.level.is_empty()
            && args.query.is_none()
            && args.since.is_none()
            && !args.redact
            && reader.matcher.is_none()
        {
            writeln!(out, "{}", clean(&line.text))?;
            continue;
        }
        let Some(event) = reader.event(line) else {
            continue;
        };
        if args.stats {
            total += 1;
            *counts
                .entry(if event.level.is_empty() {
                    "UNKNOWN".into()
                } else {
                    event.level
                })
                .or_insert(0_u64) += 1;
        } else if args.json {
            let mut value = serde_json::to_value(event)?;
            value["source"] = name.clone().into();
            writeln!(out, "{value}")?;
        } else {
            writeln!(out, "{}", event.raw)?
        }
    }
    if args.stats {
        writeln!(out, "total\t{total}")?;
        for (level, count) in counts {
            writeln!(out, "{}\t{count}", clean(&level))?
        }
    }
    Ok(())
}

fn run(mut args: Args) -> Result<()> {
    if let Some(kind) = &args.analyze {
        return report(&args, kind);
    }
    if args.paths.is_empty() && io::stdin().is_terminal() {
        bail!("pass a log file or pipe logs into happylog (see --help)")
    }
    let interactive = !args.plain
        && !args.json
        && !args.stats
        && io::stdout().is_terminal()
        && std::env::var("TERM").as_deref() != Ok("dumb")
        && File::open("/dev/tty").is_ok();
    if args.tui && !interactive {
        bail!("interactive output requires a terminal and /dev/tty")
    }
    if !interactive && !args.json && !args.stats {
        args.plain = true
    }
    let reader = Reader::new(&args)?;
    let sources = input::Sources::open(&args)?;
    let rx = sources.start()?;
    if interactive {
        ui::run(sources, reader, rx)
    } else {
        output(&args, reader, &sources.names, rx)
    }
}

fn report(args: &Args, kind: &str) -> Result<()> {
    use happylog_core::{Library, masked};
    use serde_json::json;
    if args.paths.is_empty()
        || args
            .paths
            .iter()
            .any(|path| path == std::path::Path::new("-"))
    {
        bail!("--analyze needs static files")
    }
    let reader = Reader::new(args)?;
    let mut library = Library::default();
    let ids = library.add(args.paths.clone());
    let status = library.status();
    if ids.is_empty()
        || status["warnings"]
            .as_array()
            .is_some_and(|warnings| !warnings.is_empty())
    {
        bail!("could not open sources: {}", status["warnings"])
    }
    let mut query = json!({"ids":ids,"expression":args.query.as_deref().unwrap_or(""),
        "text":args.grep.as_ref().or(args.regex.as_ref()).map(String::as_str).unwrap_or(""),
        "regex":args.regex.is_some()});
    if !reader.levels.is_empty() {
        query["include"] = json!({"level":reader.levels})
    }
    if let Some(start) = args.since {
        query["range"] = json!([start, i64::MAX])
    }
    if kind == "clusters" {
        query["cluster"] = json!(true)
    } else {
        query["analysis"] = json!({"kind":kind})
    }
    library
        .search(1, serde_json::from_value(query)?)
        .map_err(anyhow::Error::msg)?;
    let mut result = loop {
        let state = library.poll_query(1).map_err(anyhow::Error::msg)?;
        let summary = &state["summary"];
        if summary.is_object() {
            if summary["errors"]
                .as_array()
                .is_some_and(|errors| !errors.is_empty())
            {
                bail!("{}", summary["errors"])
            }
            break json!({"kind":kind,"groups":summary["groups"],"stats":summary["stats"]});
        }
        std::thread::sleep(std::time::Duration::from_millis(15));
    };
    if kind == "clusters" {
        result["top"] = library
            .cluster_page(1, 0, None)
            .map_err(anyhow::Error::msg)?
    }
    writeln!(io::stdout().lock(), "{}", masked(result))?;
    Ok(())
}

fn main() -> std::process::ExitCode {
    match run(Args::parse()) {
        Ok(()) => std::process::ExitCode::SUCCESS,
        Err(err)
            if err
                .downcast_ref::<io::Error>()
                .is_some_and(|cause| cause.kind() == io::ErrorKind::BrokenPipe) =>
        {
            std::process::ExitCode::SUCCESS
        }
        Err(err) => {
            eprintln!("happylog: {}", clean(&format!("{err:#}")));
            std::process::ExitCode::FAILURE
        }
    }
}
