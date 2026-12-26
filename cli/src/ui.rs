mod render;
use crate::{
    Reader,
    input::{Line, Sources},
    model::{Model, View},
};
use anyhow::Result;
use crossterm::{
    event::{self, Event, KeyCode, KeyEvent, KeyEventKind, KeyModifiers},
    execute,
    terminal::{self, EnterAlternateScreen, LeaveAlternateScreen},
};
use ratatui::{Terminal, backend::CrosstermBackend};
use regex::RegexBuilder;
use signal_hook::{
    consts::{SIGHUP, SIGINT, SIGTERM},
    flag,
};
use std::{
    io,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc::{Receiver, TryRecvError},
    },
    time::{Duration, Instant},
};

struct Restore;
impl Drop for Restore {
    fn drop(&mut self) {
        let _ = terminal::disable_raw_mode();
        let _ = execute!(io::stdout(), LeaveAlternateScreen, crossterm::cursor::Show);
    }
}

#[derive(Default)]
struct Screen {
    top: usize,
    page: usize,
    wrap: bool,
    help: bool,
    detail: bool,
    scroll: u16,
    horizontal: u16,
    prompt: Option<char>,
    draft: String,
    seek: bool,
    level: usize,
}
const LEVELS: [&str; 7] = [
    "",
    "ERROR,FATAL",
    "WARN,ERROR,FATAL",
    "INFO",
    "DEBUG",
    "TRACE",
    "WARN",
];

impl Screen {
    fn apply(&mut self, model: &mut Model, kind: char) -> Result<()> {
        let value = self.draft.trim();
        match kind {
            '/' => {
                model.view.find = if value.is_empty() {
                    None
                } else {
                    Some(
                        RegexBuilder::new(&regex::escape(value))
                            .case_insensitive(true)
                            .build()?,
                    )
                };
                self.seek = model.view.find.is_some();
            }
            'f' => {
                let (include, exclude) = value
                    .strip_prefix('!')
                    .map(|word| ("", word))
                    .or_else(|| value.split_once(" !"))
                    .unwrap_or((value, ""));
                model.view.filter = include.to_lowercase();
                model.view.exclude = exclude.to_lowercase();
                model.view.level = LEVELS[self.level].into();
            }
            _ => match value {
                "reset" => model.view = View::default(),
                "clear" => {
                    model.view.start = model.end();
                    model.latest();
                }
                "follow" => {
                    model.latest();
                    return Ok(());
                }
                "wrap" => {
                    self.wrap = !self.wrap;
                    return Ok(());
                }
                _ => {
                    if let Some(expression) = value.strip_prefix("query ") {
                        model.view.condition = Some(crate::predicate(expression)?);
                        model.view.expression = expression.into();
                    } else if let Some(time) = value.strip_prefix("time ") {
                        let stamp = happylog_core::Parser::new(Default::default())
                            .map_err(anyhow::Error::msg)?
                            .event(0, 0, 0, 0, time.to_string())
                            .order
                            .ok_or_else(|| anyhow::anyhow!("expected YYYY-MM-DDTHH:MM:SSZ"))?;
                        model.reset();
                        model.seek_time = Some(stamp);
                        return Ok(());
                    } else if let Some(level) = value.strip_prefix("level ") {
                        model.view.level = level.to_uppercase()
                    } else if let Some(trace) = value.strip_prefix("trace ") {
                        model.view.trace = trace.into()
                    } else if let Some(number) = value.strip_prefix("goto ") {
                        let pos = number.parse::<usize>()?.saturating_sub(1);
                        model.move_by(isize::MIN);
                        model.move_by(pos as isize);
                        return Ok(());
                    } else {
                        anyhow::bail!(
                            ":query | :time | :level | :trace | :goto | :clear | :reset | :wrap | :follow | :q"
                        )
                    }
                }
            },
        }
        model.reset();
        self.top = 0;
        Ok(())
    }

    fn key(&mut self, model: &mut Model, key: KeyEvent) -> bool {
        use KeyCode::*;
        let ctrl = key.modifiers.contains(KeyModifiers::CONTROL);
        if ctrl && key.code == Char('c') {
            return true;
        }
        model.note.clear();
        if self.help {
            self.help = false;
            return false;
        }
        if let Some(kind) = self.prompt {
            match key.code {
                Esc => self.prompt = None,
                Tab if kind == 'f' => self.level = (self.level + 1) % LEVELS.len(),
                Enter => {
                    if kind == ':' && self.draft.trim() == "q" {
                        return true;
                    }
                    match self.apply(model, kind) {
                        Ok(()) => self.prompt = None,
                        Err(error) => model.note = error.to_string(),
                    }
                }
                Backspace => {
                    self.draft.pop();
                }
                Char('u') if ctrl => self.draft.clear(),
                Char(value) if !ctrl && !value.is_control() && self.draft.len() < 4096 => {
                    self.draft.push(value)
                }
                _ => (),
            }
            return false;
        }
        if self.detail {
            match key.code {
                Up | Char('k') => self.scroll = self.scroll.saturating_sub(1),
                Down | Char('j') => self.scroll = self.scroll.saturating_add(1),
                PageDown => self.scroll = self.scroll.saturating_add(8),
                PageUp => self.scroll = self.scroll.saturating_sub(8),
                _ => self.detail = false,
            }
            return false;
        }
        match key.code {
            Char('q') => return true,
            Char('?') => self.help = true,
            Char('j') | Down => model.move_by(1),
            Char('k') | Up => model.move_by(-1),
            Left => self.horizontal = self.horizontal.saturating_sub(12),
            Right => self.horizontal = self.horizontal.saturating_add(12),
            PageUp => model.move_by(-(self.page as isize)),
            PageDown => model.move_by(self.page as isize),
            Home | Char('g') => model.move_by(isize::MIN),
            End | Char('G') => model.move_by(isize::MAX),
            Char('F') => model.latest(),
            Char(' ') if model.sources.stream => {
                if model.follow {
                    model.pause()
                } else {
                    model.latest()
                }
            }
            Char('w') => {
                self.wrap = !self.wrap;
                self.horizontal = 0;
            }
            Char('z') => {
                model.view.folded = !model.view.folded;
                model.reset();
            }
            Char('t') if !model.visible.is_empty() => {
                if !model.view.trace.is_empty() {
                    model.view.trace.clear();
                    model.reset()
                } else if let Ok(Some(event)) = model.event(model.cursor) {
                    if event.trace.is_empty() {
                        model.note = "当前记录没有 Trace ID".into()
                    } else {
                        model.pause();
                        model.view.trace = event.trace;
                        model.reset()
                    }
                }
            }
            Char('e') | Char('E') => model.jump(true, key.code == Char('E')),
            Char('n') | Char('N') => model.jump(false, key.code == Char('N')),
            Char('b') if !model.visible.is_empty() => {
                model.pause();
                if !model.marks.insert(model.cursor) {
                    model.marks.remove(&model.cursor);
                }
                if model.view.marked_only {
                    model.reset()
                }
            }
            Char('B') => {
                model.view.marked_only = !model.view.marked_only;
                model.reset()
            }
            Char('l') if ctrl => {
                model.view.start = model.end();
                model.reset();
                model.latest()
            }
            Char('r') | Esc => {
                model.view = View::default();
                model.reset();
                self.horizontal = 0;
                self.seek = false;
            }
            Tab => {
                model.view.source = match model.view.source {
                    None => Some(0),
                    Some(id) if id + 1 < model.sources.names.len() => Some(id + 1),
                    _ => None,
                };
                model.reset();
            }
            Char(kind @ ('/' | 'f' | ':')) => {
                model.pause();
                self.prompt = Some(kind);
                self.draft.clear();
                if kind == 'f' {
                    self.level = LEVELS
                        .iter()
                        .position(|level| *level == model.view.level)
                        .unwrap_or(0);
                    self.draft = model.view.filter.clone();
                    if !model.view.exclude.is_empty() {
                        self.draft.push_str(" !");
                        self.draft.push_str(&model.view.exclude)
                    }
                }
            }
            Enter if !model.visible.is_empty() => {
                model.pause();
                self.detail = true;
                self.scroll = 0;
            }
            _ => (),
        }
        false
    }
}

pub fn run(sources: Sources, reader: Reader, rx: Receiver<Result<Line>>) -> Result<()> {
    let quitting = Arc::new(AtomicBool::new(false));
    for signal in [SIGTERM, SIGINT, SIGHUP] {
        flag::register(signal, quitting.clone())?;
    }
    terminal::enable_raw_mode()?;
    let _restore = Restore;
    execute!(io::stdout(), EnterAlternateScreen)?;
    let mut term = Terminal::new(CrosstermBackend::new(io::stdout()))?;
    term.clear()?;
    let mut model = Model::new(sources, reader);
    let mut screen = Screen::default();
    let mut dirty = true;
    let mut sample = Instant::now();
    let mut last = 0;
    while !quitting.load(Ordering::Relaxed) {
        let deadline = Instant::now() + Duration::from_millis(20);
        while Instant::now() < deadline {
            if model.scanned < model.scan_end() {
                model.scan()?;
                dirty = true;
            } else if !model.ended {
                match rx.try_recv() {
                    Ok(item) => model.append(item?),
                    Err(TryRecvError::Empty) => break,
                    Err(TryRecvError::Disconnected) => {
                        model.ended = true;
                        dirty = true;
                    }
                }
            } else {
                break;
            }
        }
        if model.sources.stream && sample.elapsed() >= Duration::from_secs(1) {
            let rate =
                ((model.end() - last) as f64 / sample.elapsed().as_secs_f64()).round() as usize;
            dirty |= model.rate != rate;
            model.rate = rate;
            last = model.end();
            sample = Instant::now();
        }
        if model.scanned == model.scan_end()
            && (model.ended || model.paused_at.is_some())
            && model.seek_time.take().is_some()
        {
            model.note = "没有找到指定时间之后的记录".into();
        }
        if screen.seek {
            if let Some(index) = model.matches.front() {
                model.cursor = *index;
                screen.seek = false
            } else if (model.ended || model.paused_at.is_some())
                && model.scanned == model.scan_end()
            {
                model.note = "No matches".into();
                screen.seek = false
            }
        }
        if dirty {
            let mut result = Ok(());
            term.draw(|frame| result = render::draw(frame, &model, &mut screen))?;
            result?;
            dirty = false;
        }
        let delay = if Instant::now() >= deadline {
            0
        } else if !model.ended && !model.sources.stream {
            1
        } else {
            50
        };
        if event::poll(Duration::from_millis(delay))? {
            match event::read()? {
                Event::Key(key) if key.kind != KeyEventKind::Release => {
                    if screen.key(&mut model, key) {
                        break;
                    }
                    dirty = true;
                }
                Event::Resize(_, _) => dirty = true,
                _ => (),
            }
        }
    }
    Ok(())
}
