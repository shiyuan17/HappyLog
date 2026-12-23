use crate::{
    Library, Result, Source, masked,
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
        let queries: u64 = self
            .queries
            .iter()
            .filter_map(|slot| slot.current.as_ref())
            .map(|(_, output)| output.lock().unwrap().disk_bytes())
            .sum();
        let estimated = self
            .sources
            .iter()
            .map(|source| source.size() / 4)
            .sum::<u64>();
        json!({"documents":documents,"indexes":indexes,"queries":queries,"estimated":estimated})
    }
    pub fn export_plan(&self, request: ExportRequest) -> Result<ExportPlan> {
        if request.filtered && request.token.is_none() {
            return Err("当前筛选尚无有效结果，请重新查询".into());
        }
        let output = if let Some(token) = request.token {
            let (_, output) = self.queries[0]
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
            total,
        })
    }
}

impl ExportPlan {
    fn visit(&self, mut emit: impl FnMut(Value) -> Fallible<bool>) -> Fallible<()> {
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
        if original { row } else { masked(row) }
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
        let save = || -> Fallible<usize> {
            if path.exists() {
                return Err("文件已存在，请更换名称".into());
            }
            let mut temp = tempfile::NamedTempFile::new_in(path.parent().ok_or("保存位置无效")?)?;
            let mut writer = BufWriter::new(temp.as_file_mut());
            self.visit(|row| {
                if status.cancel.load(Relaxed) {
                    return Err("已取消导出".into());
                }
                let data = self.record(row, original);
                if jsonl {
                    serde_json::to_writer(&mut writer, &data)?;
                    writeln!(writer)?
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
