use crate::{
    Library, Result, Source, clusters, privacy,
    query::{Fallible, Output},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    io::{BufWriter, Write},
    path::Path,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicUsize, Ordering::Relaxed},
    },
};

#[derive(Deserialize)]
pub struct ExportRequest {
    pub ids: Vec<u32>,
    pub filtered: bool,
    pub token: Option<u64>,
    pub selected: Option<[u64; 2]>,
    pub partial: bool,
}
pub struct ExportPlan {
    sources: Vec<(Arc<Source>, usize)>,
    output: Option<Arc<Mutex<Output>>>,
    selected: Option<[u64; 2]>,
    ranges: Vec<[usize; 2]>,
    chronological: bool,
    pub total: usize,
}
#[derive(Default)]
pub struct ExportStatus {
    pub written: AtomicUsize,
    pub cancel: AtomicBool,
}

impl Library {
    pub fn storage(&self) -> Value {
        let mut documents = 0;
        let mut indexes = 0;
        for source in &self.sources {
            if source.managed.is_some() {
                documents += source.size()
            }
            if let Some(Ok(doc)) = source.document.get() {
                documents += doc.disk_bytes()
            }
            indexes += source.progress.lock().unwrap().marks.capacity()
                * std::mem::size_of::<crate::Mark>()
        }
        let (queries, group_indexes) = self.query_storage();
        indexes += group_indexes;
        let estimated = self
            .sources
            .iter()
            .map(|source| source.size() / 4)
            .sum::<u64>();
        json!({"documents":documents,"indexes":indexes,"queries":queries,"estimated":estimated,"persistent":crate::query::columnar::cache::bytes()})
    }
    pub fn export_plan(&self, request: ExportRequest) -> Result<ExportPlan> {
        self.plan_for(request, 0)
    }
    fn plan_for(&self, request: ExportRequest, slot: usize) -> Result<ExportPlan> {
        if request.filtered && request.token.is_none() {
            return Err("当前筛选尚无有效结果，请重新查询".into());
        }
        let output = if let Some(token) = request.token {
            let (_, output) = self.queries[slot]
                .current
                .as_ref()
                .filter(|(active, _)| *active == token)
                .ok_or("查询已更新，请重新预览")?;
            Some(output.clone())
        } else {
            None
        };
        let mut sources = vec![];
        let mut total = 0;
        if let Some(output) = &output {
            let result = output.lock().unwrap();
            if result
                .sources
                .iter()
                .map(|source| source.id)
                .ne(request.ids.iter().copied())
            {
                return Err("来源范围已改变，请重新查询".into());
            }
            if request.selected.is_none()
                && !request.partial
                && result.summary["errors"]
                    .as_array()
                    .is_some_and(|errors| !errors.is_empty())
            {
                return Err("存在未完成来源，请确认仅导出已处理部分".into());
            }
            total = result.summary["count"].as_u64().unwrap_or_default() as usize;
            sources.extend(result.sources.iter().map(|source| (source.clone(), 0)));
        } else {
            for source in self
                .sources
                .iter()
                .filter(|source| request.ids.contains(&source.id))
            {
                let progress = source.progress.lock().unwrap();
                if (!progress.done || progress.error.is_some())
                    && !request.partial
                    && request.selected.is_none()
                {
                    return Err("索引未完成，请等待或仅导出已处理部分".into());
                }
                if progress.count == 0 {
                    continue;
                }
                sources.push((source.clone(), progress.count));
                total += progress.count;
            }
        }
        if let Some([id, _]) = request.selected {
            sources.retain(|(source, _)| source.id as u64 == id);
            total = 1
        }
        if sources.is_empty() || total == 0 {
            return Err("没有可导出的记录".into());
        }
        Ok(ExportPlan {
            sources,
            output,
            selected: request.selected,
            ranges: Vec::new(),
            chronological: false,
            total,
        })
    }
}

impl ExportPlan {
    pub fn select_ranges(mut self, ranges: Vec<[usize; 2]>, chronological: bool) -> Result<Self> {
        if self.selected.is_some() || ranges.is_empty() {
            return Err("选区无效".into());
        }
        let mut previous = 0;
        let mut count = 0;
        for &[start, end] in &ranges {
            if start < previous || end <= start || end > self.total {
                return Err("选区已变化，请重新选择".into());
            }
            count += end - start;
            previous = end;
        }
        self.total = count;
        self.ranges = ranges;
        self.chronological = chronological;
        Ok(self)
    }

    fn visit_ranges(&self, mut emit: impl FnMut(Value) -> Fallible<bool>) -> Fallible<()> {
        if let Some(output) = &self.output {
            for &[begin, end] in &self.ranges {
                for start in (begin..end).step_by(crate::PAGE) {
                    let limit = (end - start).min(crate::PAGE);
                    let mut page = output
                        .lock()
                        .unwrap()
                        .page_limit(start, None, limit, false)?;
                    let rows = page["rows"].as_array_mut().ok_or("无法读取结果页")?;
                    if rows.len() != limit {
                        return Err("选区已变化".into());
                    }
                    for row in rows {
                        if !emit(row.take())? {
                            return Ok(());
                        }
                    }
                }
            }
            return Ok(());
        }
        if self.chronological {
            for (source, _) in &self.sources {
                source.ensure_small_cache()?
            }
            let locks: Vec<_> = self
                .sources
                .iter()
                .map(|(source, _)| source.progress.lock().unwrap())
                .collect();
            let mut ordered = Vec::new();
            for (progress, (_, count)) in locks.iter().zip(&self.sources) {
                let cached = progress
                    .cache
                    .as_ref()
                    .ok_or("时间排序已变化，请重新选择")?;
                ordered.extend(cached.iter().take(*count));
            }
            ordered
                .sort_by_key(|event| (event.order.is_none(), event.order, event.id, event.offset));
            for &[start, end] in &self.ranges {
                for event in ordered.get(start..end).ok_or("选区已变化")? {
                    if !emit(json!(event))? {
                        return Ok(());
                    }
                }
            }
            return Ok(());
        }
        let mut base = 0;
        for (source, count) in &self.sources {
            for &[begin, end] in &self.ranges {
                let stop = end.saturating_sub(base).min(*count);
                for start in (begin.saturating_sub(base)..stop).step_by(crate::PAGE) {
                    let limit = (stop - start).min(crate::PAGE);
                    let rows = source.page(start, limit)?;
                    if rows.len() != limit {
                        return Err("选区已变化".into());
                    }
                    for row in rows {
                        if !emit(json!(row))? {
                            return Ok(());
                        }
                    }
                }
            }
            base += count;
        }
        Ok(())
    }

    fn visit(&self, mut emit: impl FnMut(Value) -> Fallible<bool>) -> Fallible<()> {
        if !self.ranges.is_empty() {
            return self.visit_ranges(emit);
        }
        if let Some([_, line]) = self.selected {
            let source = &self.sources[0].0;
            let mark = {
                let progress = source.progress.lock().unwrap();
                let slot = progress.marks.partition_point(|mark| mark.line <= line);
                slot.checked_sub(1)
                    .map(|index| progress.marks[index])
                    .unwrap_or(source.first())
            };
            let mut selected = None;
            source.walk(mark, false, |position, end, raw, bad| {
                if position.line == line {
                    selected = Some(json!(source.parse(position, end, raw, bad)))
                }
                position.line < line
            })?;
            emit(selected.ok_or("选中记录已过期")?)?;
        } else if let Some(output) = &self.output {
            for start in (0..self.total).step_by(crate::PAGE) {
                let mut page = output.lock().unwrap().page(start, None)?;
                for row in page["rows"].as_array_mut().ok_or("无法读取结果页")? {
                    if !emit(row.take())? {
                        return Ok(());
                    }
                }
            }
        } else {
            for (source, count) in &self.sources {
                if *count == 0 {
                    continue;
                }
                let mut seen = 0;
                let mut failure = None;
                let mut stopped = false;
                source.walk(source.first(), false, |position, end, raw, bad| {
                    seen += 1;
                    match emit(json!(source.parse(position, end, raw, bad))) {
                        Ok(more) => {
                            stopped = !more;
                            more && seen < *count
                        }
                        Err(error) => {
                            failure = Some(error);
                            false
                        }
                    }
                })?;
                if let Some(error) = failure {
                    return Err(error);
                }
                if stopped {
                    return Ok(());
                }
            }
        }
        Ok(())
    }
    fn record(&self, mut row: Value, original: bool) -> Value {
        let source = self
            .sources
            .iter()
            .find(|(source, _)| row["id"] == source.id)
            .unwrap();
        row["source"] = json!(source.0.display_path());
        for key in ["matched", "marks", "stamp"] {
            row.as_object_mut().unwrap().remove(key);
        }
        if original {
            row
        } else {
            privacy::public_strict(row)
        }
    }
    pub fn preview(&self) -> Result<Value> {
        let mut first = Value::Null;
        self.visit(|row| {
            first = self.record(row, false);
            Ok(false)
        })
        .map_err(|error| error.to_string())?;
        Ok(json!({"total":self.total,"first":first}))
    }
    pub fn save(
        &self,
        path: &Path,
        jsonl: bool,
        original: bool,
        status: &ExportStatus,
    ) -> Result<usize> {
        self.save_format(
            path,
            if jsonl { "jsonl" } else { "txt" },
            None,
            original,
            status,
        )
    }
    pub fn save_format(
        &self,
        path: &Path,
        format: &str,
        columns: Option<Vec<String>>,
        original: bool,
        status: &ExportStatus,
    ) -> Result<usize> {
        let columns = columns.filter(|list| !list.is_empty()).unwrap_or_else(|| {
            ["time", "level", "service", "trace", "duration", "message"]
                .map(String::from)
                .to_vec()
        });
        let save = || -> Fallible<usize> {
            if path.exists() {
                return Err("文件已存在，请更换名称".into());
            }
            let mut temp = tempfile::NamedTempFile::new_in(path.parent().ok_or("保存位置无效")?)?;
            let mut writer = BufWriter::new(temp.as_file_mut());
            let delimited = match format {
                "csv" | "tsv" => {
                    if format == "csv" {
                        writer.write_all(b"\xef\xbb\xbf")?
                    }
                    true
                }
                "txt" | "jsonl" | "raw" => false,
                _ => return Err("未知格式".into()),
            };
            let mut table = csv::WriterBuilder::new()
                .delimiter(if format == "csv" { b',' } else { b'\t' })
                .from_writer(&mut writer);
            if delimited {
                table.write_record(columns.iter().map(|key| {
                    privacy::display_strict("", key.strip_prefix("json:").unwrap_or(key))
                }))?;
            }
            let emit = |row| -> Fallible<Value> {
                if status.cancel.load(Relaxed) {
                    return Err("已取消导出".into());
                }
                Ok(self.record(row, original))
            };
            if delimited {
                self.visit(|row| {
                    let data = emit(row)?;
                    let document = if columns.iter().any(|key| key.starts_with("json:")) {
                        data["raw"]
                            .as_str()
                            .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
                    } else {
                        None
                    };

                    table.write_record(columns.iter().map(|key| {
                        if let Some(field) = key.strip_prefix("json:") {
                            let value = document
                                .as_ref()
                                .and_then(|doc| doc.get(field))
                                .unwrap_or(&data["fields"][field]);
                            return crate::strip_ansi(&cell(value));
                        }
                        let name = if key == "duration" { "ms" } else { key };
                        let value = data.get(name).unwrap_or(&data["fields"][name]);
                        crate::strip_ansi(&cell(value))
                    }))?;

                    status.written.fetch_add(1, Relaxed);
                    Ok(true)
                })?;
                table.flush()?;
            }
            drop(table);
            if !delimited {
                self.visit(|row| {
                    let data = emit(row)?;
                    if format == "jsonl" {
                        serde_json::to_writer(&mut writer, &data)?;
                        writeln!(writer)?
                    } else if format == "raw" {
                        writeln!(
                            writer,
                            "{}",
                            crate::strip_ansi(data["raw"].as_str().unwrap_or_default())
                        )?
                    } else {
                        writeln!(
                            writer,
                            "[{} #{} {}–{}] {}",
                            data["source"].as_str().unwrap_or_default(),
                            data["id"],
                            data["line"],
                            data["end"],
                            crate::strip_ansi(data["raw"].as_str().unwrap_or_default())
                        )?
                    }
                    status.written.fetch_add(1, Relaxed);
                    Ok(true)
                })?;
            }
            writer.flush()?;
            drop(writer);
            temp.as_file().sync_all()?;
            for (source, _) in &self.sources {
                source.check()?
            }
            if status.cancel.load(Relaxed) {
                return Err("已取消导出".into());
            }
            if status.written.load(Relaxed) != self.total {
                return Err("数量不一致，未生成导出文件".into());
            }
            temp.persist_noclobber(path)?;
            Ok(self.total)
        };
        save().map_err(|error| {
            format!(
                "已处理 {} / {} 条 · {error}",
                status.written.load(Relaxed),
                self.total
            )
        })
    }
}
fn cell(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Null => String::new(),
        _ => value.to_string(),
    }
}
fn atomic<T>(path: &Path, write: impl FnOnce(&mut std::fs::File) -> Fallible<T>) -> Result<T> {
    let save = || -> Fallible<T> {
        let mut temp = tempfile::NamedTempFile::new_in(path.parent().ok_or("保存位置无效")?)?;
        let result = write(temp.as_file_mut())?;
        temp.as_file().sync_all()?;
        temp.persist_noclobber(path)?;
        Ok(result)
    };
    save().map_err(|error| error.to_string())
}

mod evidence;
pub use evidence::{Evidence, EvidenceRequest};

#[derive(Deserialize)]
pub struct Bookmark {
    pub id: u32,
    pub line: u64,
    #[serde(default)]
    pub note: String,
}
#[derive(Default, Deserialize)]
#[serde(default)]
pub struct ReportRequest {
    pub ids: Vec<u32>,
    pub token: Option<u64>,
    pub conditions: Vec<String>,
    pub bookmarks: Vec<Bookmark>,
    pub format: String,
    pub title: Option<String>,
}
fn escape(text: &str) -> String {
    privacy::display_strict("", text)
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}
impl Library {
    pub fn export_analysis(&self, token: u64, path: &Path, format: &str) -> Result<usize> {
        let (_, active) = self.queries[1]
            .current
            .as_ref()
            .filter(|(key, _)| *key == token)
            .ok_or("分析已更新")?;
        atomic(path, |file| {
            let result = active.lock().unwrap();
            let mut rows = vec![];
            if let Some(groups) = result.summary["groups"]
                .as_array()
                .filter(|_| result.summary["analysisKind"] != "errors")
            {
                rows = groups.clone()
            } else if result.summary["groups"].is_number() {
                let mut stmt=result.db.prepare("SELECT service,label,total,first,last,traces,level FROM groups JOIN patterns ON patterns.rowid=pattern ORDER BY groups.rowid")?;
                for item in stmt.query_map([], |row| {
                    let mut entry = json!({
                        "service":row.get::<_,String>(0)?, "message":row.get::<_,String>(1)?,
                        "total":row.get::<_,u64>(2)?, "first":row.get::<_,Option<i64>>(3)?,
                        "last":row.get::<_,Option<i64>>(4)?, "traces":row.get::<_,usize>(5)?
                    });
                    if let Some(level) = row.get::<_, Option<String>>(6)? {
                        entry["level"] = json!(level);
                    }
                    Ok(entry)
                })? {
                    rows.push(item?)
                }
            } else {
                for start in (0..result.summary["count"].as_u64().unwrap_or_default() as usize)
                    .step_by(crate::PAGE)
                {
                    rows.extend(
                        result.page(start, None)?["rows"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .cloned(),
                    )
                }
            }
            let count = rows.len();
            let data = privacy::public_strict(json!({"stats":result.summary["stats"],"rows":rows}));
            match format {
                "json" => serde_json::to_writer_pretty(file, &data)?,
                "csv" => {
                    file.write_all(b"\xef\xbb\xbf")?;
                    let mut writer = csv::Writer::from_writer(file);
                    if let Some(first) = data["rows"][0].as_object() {
                        writer.write_record(first.keys())?;
                        for row in data["rows"].as_array().unwrap() {
                            writer.write_record(first.keys().map(|key| cell(&row[key])))?;
                        }
                    }
                    writer.flush()?;
                }
                _ => return Err("未知分析格式".into()),
            }
            Ok(count)
        })
    }
    pub fn export_report(&self, request: ReportRequest, path: &Path) -> Result<Value> {
        if !matches!(request.format.as_str(), "md" | "html") {
            return Err("未知报告格式".into());
        }
        atomic(path, |file| {
            let plan = self.export_plan(ExportRequest {
                ids: request.ids,
                token: request.token,
                filtered: request.token.is_some(),
                partial: true,
                selected: None,
            })?;
            let mut sections = vec![];
            let generated: chrono::DateTime<chrono::Utc> = std::time::SystemTime::now().into();
            let files = plan
                .sources
                .iter()
                .map(|(source, _)| format!("#{} {}", source.id, source.display_path()))
                .collect::<Vec<_>>();
            sections.push((
                "来源与筛选条件",
                format!(
                    "生成时间：{generated}\n{}\n{}",
                    files.join("\n"),
                    request.conditions.join("\n")
                ),
            ));
            let db = rusqlite::Connection::open("")?;
            clusters::init(&db, &clusters::Settings::Legacy(true))?;
            db.execute_batch("BEGIN")?;
            let mut drain = clusters::Drain::default();
            let mut levels = std::collections::BTreeMap::new();
            let mut times = std::collections::BTreeMap::new();
            let mut examples = vec![];
            let mut errors = 0usize;
            let mut durations = vec![];
            plan.visit(|row| {
                let event: crate::Event = serde_json::from_value(privacy::public_strict(row))?;
                *levels.entry(event.level.clone()).or_insert(0usize) += 1;
                if let Some(time) = event.order {
                    *times
                        .entry(time.div_euclid(3_600_000_000))
                        .or_insert(0usize) += 1;
                }
                if let Some(ms) = event.ms {
                    durations.push(ms)
                }
                if matches!(event.level.as_str(), "ERROR" | "FATAL")
                    || crate::analysis::STACK.is_match(&event.raw)
                {
                    drain.record(
                        &db,
                        event.id as usize,
                        &event,
                        &clusters::Settings::Legacy(true),
                    )?;
                    errors += 1;
                    if examples.len() < 3 {
                        examples.push((event.id, event.line))
                    }
                }
                Ok(true)
            })?;
            durations.sort_unstable_by(f64::total_cmp);
            let hourly = times
                .iter()
                .map(|(hour, count)| {
                    format!(
                        "{} · {count}",
                        chrono::DateTime::from_timestamp(hour * 3600, 0)
                            .map_or_else(|| hour.to_string(), |time| time.to_string())
                    )
                })
                .collect::<Vec<_>>();
            sections.push((
                "关键指标 · 级别与时间分布",
                format!(
                    "共 {} 条 · 异常 {errors} · P95 {} ms\n{}\n{}",
                    plan.total,
                    json!(crate::metrics::percentile(&durations, 95)),
                    json!(levels),
                    hourly.join("\n")
                ),
            ));
            clusters::finish(&db)?;
            let top=db.prepare("SELECT service,label,total FROM groups JOIN patterns ON pattern=patterns.rowid ORDER BY total DESC LIMIT 10")?.query_map([],|row|{
                let total=row.get::<_,usize>(2)?;
                Ok(format!("{} · {} · {total} 次 ({:.1}%)",row.get::<_,String>(0)?,row.get::<_,String>(1)?,100.*total as f64/errors as f64))
            })?.collect::<rusqlite::Result<Vec<_>>>()?;
            sections.push(("Top 10 异常聚类", top.join("\n")));
            let evidence = |id, line| -> String {
                match self.context_radius(id, line, 2) {
                    Ok(rows) => privacy::public_strict(rows)
                        .as_array()
                        .unwrap()
                        .iter()
                        .map(|row| format!("#{}:{} {}", id, row["line"], cell(&row["raw"])))
                        .collect::<Vec<_>>()
                        .join("\n"),
                    Err(_) => format!("#{id}:{line} 记录不可用"),
                }
            };
            sections.push((
                "书签与备注",
                request
                    .bookmarks
                    .iter()
                    .map(|mark| {
                        format!(
                            "#{}:{} · {}\n{}",
                            mark.id,
                            mark.line,
                            mark.note,
                            evidence(mark.id, mark.line)
                        )
                    })
                    .collect::<Vec<_>>()
                    .join("\n\n"),
            ));
            sections.push((
                "代表性错误日志上下文",
                examples
                    .into_iter()
                    .map(|(id, line)| evidence(id, line))
                    .collect::<Vec<_>>()
                    .join("\n\n"),
            ));
            let title = escape(request.title.as_deref().unwrap_or("HappyLog 排障报告"))
                .replace(['\r', '\n'], " ");
            if request.format == "html" {
                writeln!(
                    file,
                    "<!doctype html><html lang=\"zh-CN\"><meta charset=\"utf-8\"><title>{title}</title><style>body{{font:16px/1.7 system-ui;max-width:960px;margin:auto;padding:3vw;color:#163441;background:#f3f7fa}}h2{{font-size:18px;color:#087669}}pre{{padding:20px;background:white;border-radius:10px;white-space:pre-wrap;overflow-wrap:anywhere}}</style><body><h1>{title}</h1>"
                )?;
                for (heading, body) in sections {
                    writeln!(file, "<h2>{heading}</h2><pre>{}</pre>", escape(&body))?
                }
                writeln!(file, "</body></html>")?;
            } else {
                writeln!(file, "# {title}")?;
                for (heading, body) in sections {
                    writeln!(
                        file,
                        "\n## {heading}\n\n    {}",
                        escape(&body).replace('\n', "\n    ")
                    )?
                }
            }
            Ok(json!({"count":plan.total,"errors":errors}))
        })
    }
}
