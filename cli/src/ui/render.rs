use super::{Model, Screen};
use crate::clean;
use anyhow::Result;
use happylog_core::Event;
use ratatui::{
    Frame,
    layout::{
        Constraint::{Length, Min},
        Layout, Rect,
    },
    style::{Color, Style, Stylize},
    text::{Line, Span},
    widgets::{Block, Borders, Paragraph, Wrap},
};

fn color(level: &str) -> Color {
    match level {
        "ERROR" | "FATAL" => Color::LightRed,
        "WARN" => Color::Yellow,
        "INFO" => Color::LightBlue,
        "DEBUG" | "TRACE" => Color::DarkGray,
        _ => Color::Cyan,
    }
}

fn prefix(model: &Model, event: &Event, index: usize, width: u16) -> Line<'static> {
    let active = model.cursor == index;
    let mut line = Line::from(vec![
        if model.marks.contains(&index) {
            "★ ".yellow()
        } else if active {
            "▶ ".cyan()
        } else {
            "  ".into()
        },
        format!("{:>4} ", event.line).dark_gray(),
    ]);
    if model.sources.names.len() > 1 {
        line.push_span(format!("#{} ", event.id).magenta());
    }
    if width > 60 {
        let level = if event.level.is_empty() {
            "·"
        } else {
            &event.level
        };
        line.push_span(format!("{level:<5.5} ").fg(color(level)).bold());
    }
    line
}

fn highlighted<'text>(model: &Model, text: &'text str) -> Line<'text> {
    let mut line = Line::default();
    let mut previous = 0;
    if let Some(term) = &model.view.find {
        for hit in term.find_iter(text).take(256) {
            line.push_span(&text[previous..hit.start()]);
            line.push_span(hit.as_str().black().on_yellow());
            previous = hit.end();
        }
    }
    line.push_span(&text[previous..]);
    line
}

fn draw_rows(frame: &mut Frame, area: Rect, model: &Model, screen: &mut Screen) -> Result<()> {
    if model.visible.is_empty() {
        let message = if model.ended && model.scanned == model.end() {
            " 无匹配记录 · r 重置筛选"
        } else {
            " 等待日志…"
        };
        frame.render_widget(message.dark_gray(), area);
        return Ok(());
    }
    let position = model.position();
    let height = area.height as usize;
    screen.page = height.max(1);
    if position < screen.top || position >= screen.top + height || model.follow {
        screen.top =
            (position + 1).saturating_sub(if model.follow { height } else { height / 2 + 1 });
    }
    let mut rows = Vec::new();
    let mut used = 0;
    for slot in (screen.top..=position)
        .rev()
        .chain(position + 1..model.visible.len())
    {
        if used >= height {
            break;
        }
        let index = model.visible[slot];
        let Some(event) = model.event(index)? else {
            continue;
        };
        let gutter = prefix(model, &event, index, area.width);
        let width = (area.width as usize).saturating_sub(gutter.width()).max(1);
        let raw = event.raw.replace('\t', "    ");
        let size = if screen.wrap {
            Paragraph::new(raw.as_str())
                .wrap(Wrap { trim: false })
                .line_count(width as u16)
                .clamp(1, height)
        } else {
            1
        };
        if slot < position && used + size > height {
            break;
        }
        rows.push((
            slot,
            index,
            gutter,
            raw,
            event.level,
            size.min(height - used),
        ));
        used += size;
    }
    rows.sort_by_key(|row| row.0);
    if let Some(first) = rows.first() {
        screen.top = first.0;
    }
    screen.page = rows.len().max(1);
    let mut vertical = area.y;
    for (_, index, gutter, raw, level, size) in rows {
        let style = if index == model.cursor {
            Style::new().bg(Color::Indexed(24)).fg(Color::White)
        } else if matches!(level.as_str(), "ERROR" | "FATAL" | "WARN") {
            Style::new().fg(color(&level))
        } else {
            Style::default()
        };
        let row = Rect::new(area.x, vertical, area.width, size as u16);
        let left = (gutter.width() as u16).min(area.width);
        frame.render_widget(Block::default().style(style), row);
        frame.render_widget(gutter, Rect::new(row.x, row.y, left, 1));
        let body = Rect::new(row.x + left, row.y, row.width - left, row.height);
        let paragraph = Paragraph::new(highlighted(model, &raw));
        frame.render_widget(
            if screen.wrap {
                paragraph.wrap(Wrap { trim: false })
            } else {
                paragraph.scroll((0, screen.horizontal))
            },
            body,
        );
        vertical += row.height;
    }
    Ok(())
}

pub fn draw(frame: &mut Frame, model: &Model, screen: &mut Screen) -> Result<()> {
    let area = frame.area();
    if area.height < 5 || area.width < 24 {
        frame.render_widget("请放大终端 · q 退出", area);
        return Ok(());
    }
    let [header, body, status, keys] =
        Layout::vertical([Length(1), Min(1), Length(1), Length(1)]).areas(area);
    let state = if model.scanned < model.scan_end() {
        " INDEX ".yellow()
    } else if model.paused_at.is_some() {
        " PAUSE ".yellow()
    } else if model.ended {
        " EOF ".gray()
    } else if model.follow {
        " LIVE ".light_green()
    } else {
        " READ ".cyan()
    };
    let source = if model.sources.names.len() == 1 {
        model.source(0)
    } else if let Some(id) = model.view.source {
        format!("#{} {}", id + 1, model.source(id))
    } else {
        format!("{} 个来源 · Tab 切换", model.sources.names.len())
    };
    let rate = if model.sources.stream && !model.ended {
        format!("{} lines/s  ", model.rate)
    } else {
        String::new()
    };
    frame.render_widget(
        Line::from(vec![
            " HappyLog ".black().on_cyan().bold(),
            state.bold(),
            rate.gray(),
            Span::raw(source),
        ])
        .on_black(),
        header,
    );
    let count = model.visible.len();
    let selected = if count > 0 { model.position() + 1 } else { 0 };
    let mut summary = Line::from(vec![format!(" {selected}/{count} ").cyan()]);
    if let Some(pause) = model.paused_at {
        summary.push_span(format!(" 新增 {} ", model.end().saturating_sub(pause)).yellow());
    }
    if model.first > 0 {
        summary.push_span(format!(" 已淘汰 {} ", model.first).yellow())
    }
    if model.view.find.is_some() {
        summary.push_span(format!(" 命中 {} ", model.matches.len()).yellow())
    }
    if !model.view.filter.is_empty() {
        summary.push_span(format!(" 包含 {} ", model.view.filter).green())
    }
    if !model.view.level.is_empty() {
        summary.push_span(format!(" {} ", model.view.level).green())
    }
    if !model.view.trace.is_empty() {
        summary.push_span(format!(" trace={} ", clean(&model.view.trace)).green())
    }
    if !model.view.expression.is_empty() {
        summary.push_span(format!(" {} ", model.view.expression).green())
    }
    if !model.view.exclude.is_empty() {
        summary.push_span(format!(" !{} ", model.view.exclude).green())
    }
    if model.view.folded {
        summary.push_span(" 已隐藏续行 ".yellow())
    }
    if model.view.marked_only {
        summary.push_span(" 书签 ".yellow())
    }
    summary.push_span(format!(" ERROR {} ", model.errors.len()).light_red());
    summary.push_span(format!(" WARN {} ", model.warnings.len()).yellow());
    if screen.wrap {
        summary.push_span(" WRAP ".cyan())
    }
    frame.render_widget(summary.on_black(), status);
    if screen.prompt == Some('f') {
        let level = super::LEVELS[screen.level];
        let value = if level.is_empty() { "全部" } else { level };
        frame.render_widget(Paragraph::new(format!(
            " 级别   {value}    Tab 切换\n 包含   {}▏\n\n 可输入 timeout !health 排除包含 health 的行\n Enter 应用   Ctrl+U 清空输入   Esc 取消",screen.draft
        )).block(Block::bordered().title(" 筛选日志 ".cyan())).wrap(Wrap{trim:false}),body);
    } else if screen.help {
        frame.render_widget(Paragraph::new(
            "j/k 或 ↑/↓ 移动   PgUp/PgDn 翻页   g/G 首尾   ←/→ 横滚\n/ 查找   n/N 下个/上个命中   f 筛选   r 重置\nF 跟随   空格 暂停/恢复   Ctrl+L 清屏   Tab 切换来源\ne/E 下个/上个错误   b 书签   B 只看书签   w 换行\nEnter 详情   ↑/↓ 滚动详情   Esc 返回   q 退出\nz 隐藏续行   t 同请求   :level ERROR   :trace A002   :goto 42\n:query duration > 500ms   :time 2026-01-02T02:21:07Z\n按任意键返回"
        ).block(Block::bordered().title(" 快捷键 ")).wrap(Wrap{trim:false}),body);
    } else {
        let detail_height = if screen.detail {
            body.height.div_ceil(2)
        } else {
            0
        };
        let [logs, detail] = Layout::vertical([Min(1), Length(detail_height)]).areas(body);
        draw_rows(frame, logs, model, screen)?;
        if screen.detail
            && count > 0
            && let Some(event) = model.event(model.cursor)?
        {
            let title = format!(
                " {} : {}  {}  {}  trace={}  ",
                model.source(event.id as usize - 1),
                event.line,
                clean(&event.level),
                clean(&event.service),
                clean(&event.trace)
            );
            let text = serde_json::from_str::<serde_json::Value>(&event.raw)
                .ok()
                .filter(|value| value.is_object() || value.is_array())
                .map(|value| serde_json::to_string_pretty(&value))
                .transpose()?
                .unwrap_or(event.raw);
            frame.render_widget(
                Paragraph::new(text)
                    .block(Block::default().borders(Borders::TOP).title(title.cyan()))
                    .scroll((screen.scroll, 0))
                    .wrap(Wrap { trim: false }),
                detail,
            );
        }
    }
    if let Some(kind) = screen.prompt {
        let label = match kind {
            '/' => "/ 查找 ",
            'f' => "f 筛选 ",
            _ => ":",
        };
        frame.render_widget(
            Line::from(vec![
                label.cyan(),
                screen.draft.as_str().into(),
                "▏".cyan(),
                model.note.as_str().yellow(),
            ]),
            keys,
        );
    } else if !model.note.is_empty() {
        frame.render_widget(model.note.as_str().yellow(), keys)
    } else {
        let tip = if screen.detail {
            " ↑↓ 滚动详情  Esc 返回"
        } else if area.width < 68 {
            " / 搜索  f 筛选  ? 帮助  q 退出"
        } else {
            " / 搜索  f 筛选  F 跟随  e 错误  Enter 详情  w 换行  ? 帮助  q 退出"
        };
        frame.render_widget(tip, keys);
    }
    Ok(())
}
