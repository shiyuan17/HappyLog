use super::*;
use rusqlite::{Connection, params};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct EvidenceRequest {
    scope: String,
    ids: Vec<u32>,
    token: Option<u64>,
    selected: Option<[u64; 2]>,
    ranges: Vec<[usize; 2]>,
    chronological: bool,
    radius: usize,
    boundaries: BTreeMap<u32, [u64; 2]>,
    interval: Option<[i64; 2]>,
    aliases: BTreeMap<u32, String>,
    bookmarks: Vec<Bookmark>,
    zone: String,
    fault: Option<i64>,
}
pub struct Evidence {
    db: Connection,
    _file: tempfile::NamedTempFile,
    generation: u64,
    manifest: Value,
    bookmarks: Value,
    pub preview: Value,
}
fn safe_value(value: Value) -> Value {
    static LOCAL_PATH: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r#"(?i)(?:[a-z]:[\\/]+|\\\\[^\\\s]+\\|/(?:home|users|private|var|tmp|mnt|opt|srv|etc|root|volumes)/)[^\s"'<>\r\n,;]*"#).unwrap()
    });
    fn visit(value: &mut Value) {
        match value {
            Value::String(text) => {
                if let std::borrow::Cow::Owned(clean) = LOCAL_PATH.replace_all(text, "[本地路径]")
                {
                    *text = clean;
                }
            }
            Value::Array(items) => items.iter_mut().for_each(visit),
            Value::Object(fields) => fields.values_mut().for_each(visit),
            _ => {}
        }
    }
    let mut value = privacy::public_strict(value);
    visit(&mut value);
    value
}

fn check(status: &ExportStatus, generation: u64) -> Fallible<()> {
    if status.cancel.load(Relaxed) {
        return Err("已取消".into());
    }
    if privacy::generation() != generation {
        return Err("脱敏规则已变更，请重新预览".into());
    }
    Ok(())
}
impl Library {
    pub fn evidence_job(
        &self,
        mut request: EvidenceRequest,
    ) -> Result<impl FnOnce(&ExportStatus) -> Result<Evidence> + Send + use<>> {
        let trace = request.scope == "trace";
        let scope = request.scope.as_str();
        if !matches!(
            scope,
            "trace" | "hits" | "bookmarks" | "selection" | "time" | "list" | "markers"
        ) || ![0, 3, 10, 20, 50, 100].contains(&request.radius)
        {
            return Err("证据范围无效".into());
        }
        if scope == "time" && !request.interval.is_some_and(|[start, end]| start < end) {
            return Err("请选择故障时段".into());
        }
        if scope == "selection" && request.selected.is_none() && request.ranges.is_empty() {
            return Err("未选择记录".into());
        }
        if trace {
            let (_, output) = self.queries[2]
                .current
                .as_ref()
                .filter(|(token, _)| Some(*token) == request.token)
                .ok_or("关联结果已失效")?;
            request.ids = output
                .lock()
                .unwrap()
                .sources
                .iter()
                .map(|source| source.id)
                .collect();
        }
        if scope == "bookmarks" {
            request.ids = self
                .sources
                .iter()
                .filter(|source| request.bookmarks.iter().any(|mark| mark.id == source.id))
                .map(|source| source.id)
                .collect();
        }
        if scope == "markers" {
            if request.boundaries.is_empty() {
                return Err("缺少复现标记".into());
            }
            request.ids = request.boundaries.keys().copied().collect();
            for (id, [start, end]) in &request.boundaries {
                let rows = self
                    .sources
                    .iter()
                    .find(|source| source.id == *id)
                    .and_then(|source| source.snapshot.as_ref())
                    .ok_or("实时来源已关闭")?;
                if start > end
                    || start != end
                        && (rows.first().is_none_or(|row| row.line > *start)
                            || rows.last().is_none_or(|row| row.end + 1 < *end))
                {
                    return Err("复现区间已淘汰或尚未显示完整，请检查来源".into());
                }
            }
        }
        let token = if matches!(scope, "bookmarks" | "time" | "markers") {
            None
        } else {
            request.token
        };
        let mut plan = self.plan_for(
            ExportRequest {
                token,
                filtered: trace || scope == "hits",
                ids: request.ids.clone(),
                selected: if scope == "selection" {
                    request.selected
                } else {
                    None
                },
                partial: false,
            },
            if trace { 2 } else { 0 },
        )?;
        if scope == "selection" && !request.ranges.is_empty() {
            plan = plan.select_ranges(request.ranges.clone(), request.chronological)?;
        }
        let generation = privacy::generation();
        Ok(move |status: &ExportStatus| {
            Evidence::prepare(plan, request, generation, status).map_err(|error| error.to_string())
        })
    }
}
impl Evidence {
    fn prepare(
        plan: ExportPlan,
        request: EvidenceRequest,
        generation: u64,
        status: &ExportStatus,
    ) -> Fallible<Self> {
        let (file, quota) = crate::settings::cache_file()?;
        let db = Connection::open(file.path())?;
        let page_size: u64 = db.pragma_query_value(None, "page_size", |row| row.get(0))?;
        db.pragma_update(None, "max_page_count", quota / page_size)?;
        db.execute_batch("BEGIN; CREATE TABLE records(id INTEGER,line INTEGER,stamp INTEGER,matched INTEGER,body TEXT,PRIMARY KEY(id,line));")?;
        let notes = request
            .bookmarks
            .iter()
            .map(|item| ((item.id, item.line), &item.note))
            .collect::<BTreeMap<_, _>>();
        let mut books = vec![];
        let mut booked = BTreeSet::new();
        let mut names = BTreeMap::new();
        let mut services = BTreeSet::new();
        let mut examples = Vec::new();
        let mut counts = crate::incident::Counts::default();
        let mut slow_sql = 0;
        let mut samples = vec![];
        let mut matches = 0usize;
        let mut visited = 0usize;
        plan.visit(|row|{
    check(status,generation)?;
    status.written.fetch_add(1,Relaxed);
    visited+=1;
    let id=row["id"].as_u64().ok_or("缺少来源")? as u32;
    let line=row["line"].as_u64().ok_or("缺少行号")?;
    let hit=match request.scope.as_str(){
      "time"=>row["stamp"].as_i64().is_some_and(|stamp|request.interval.is_some_and(|[first,last]|first<=stamp&&stamp<last)),
      "markers"=>request.boundaries.get(&id).is_some_and(|[first,last]|*first<=line&&line<*last),
      "hits"=>row["matched"]==true,
      "bookmarks"=>notes.contains_key(&(id,line)),
      _=>true
    };
    if !hit{return Ok(true)}
    let source=&plan.sources.iter().find(|(source,_)|source.id==id).ok_or("来源无效")?.0;
    let name=names.entry(id).or_insert_with(||request.aliases.get(&id).filter(|name|!name.is_empty()&&!name.contains(['/', '\\',':'])).map(|name|privacy::clean_strict(name)).unwrap_or_else(||format!("来源 #{id}"))).clone();
    let event:crate::Event=serde_json::from_value(row.clone())?;
    let fault=counts.add(&event);
    let slow=(event.fields.get("kind").is_some_and(|kind|kind=="sql")||event.fields.contains_key("sql"))&&event.ms.is_some_and(|ms|ms>=500.);
    slow_sql+=usize::from(slow);
    if !event.service.is_empty(){services.insert(privacy::display_strict("service",&event.service));}
    matches+=1;
    let nearby=if request.radius==0{vec![row]}else{source.nearby(line,request.radius,None)?.as_array_mut().ok_or("读取上下文失败")?.drain(..).collect()};
    for mut record in nearby{
      let number=record["line"].as_u64().ok_or("缺少行号")?;
      let primary=number==line;
      record["source"]=json!(name);
      record["matched"]=json!(primary);
      let safe=safe_value(record);
      if primary&&samples.len()<5{samples.push(json!({"source":name,"line":line,"text":safe["raw"].as_str().unwrap_or("").chars().take(500).collect::<String>()}))}
      if primary&&(fault||slow)&&examples.len()<30{examples.push(format!("{}:{} · {}",name,line,safe["raw"].as_str().unwrap_or("").chars().take(1500).collect::<String>()))}
      let changed=db.prepare_cached("INSERT INTO records VALUES(?,?,?,?,?) ON CONFLICT(id,line) DO UPDATE SET matched=1,body=excluded.body WHERE excluded.matched=1 AND records.matched=0")?
        .execute(params![id,number,safe["stamp"].as_i64(),primary,serde_json::to_string(&safe)?])?;
      if changed>0&&let Some(note)=notes.get(&(id,number))&&booked.insert((id,number)){books.push(json!({"source":name,"id":id,"line":number,"note":privacy::clean_strict(note)}));}
    }
    Ok(true)
  })?;
        for (source, _) in &plan.sources {
            source.check()?;
        }
        if visited != plan.total || matches == 0 {
            return Err("范围已失效或没有命中记录".into());
        }
        if request.scope == "bookmarks" && matches != notes.len() {
            return Err("部分书签已失效，请核对来源".into());
        }
        db.execute_batch("COMMIT; CREATE INDEX chronological ON records(stamp,id,line)")?;
        let total: usize = db.query_row("SELECT count(*) FROM records", [], |row| row.get(0))?;
        let trace = if request.scope == "trace" {
            plan.output.as_ref().map(|output| {
                let output = output.lock().unwrap();
                let mut trace = output.summary["trace_analysis"].clone();
                trace["tree"] = output.summary["tree"].clone();
                trace["truncated"] = output.summary["tree_truncated"].clone();
                trace
            })
        } else {
            None
        };
        let fault = request
            .fault
            .and_then(chrono::DateTime::from_timestamp_micros)
            .map(|time| time.to_rfc3339());
        let manifest = safe_value(
            json!({"fault_utc":fault,"scope":request.scope,"sources":names,"zone":request.zone,"interval_us":request.interval,"line_intervals":request.boundaries,"fault_us":request.fault,"matched":matches,"context":total-matches,"total":total,"radius":request.radius,"trace":trace,"services":services,"errors":counts.errors,"http":counts.http(),"slow_sql":slow_sql,"examples":examples,"basis":"仅统计命中记录，非上下文；错误事件为 ERROR/FATAL 或 4xx/5xx，HTTP 失败为超时、5xx 或显式失败；慢 SQL ≥500 ms；时间为 Unix 微秒。"}),
        );
        let preview =
            json!({"total":total,"matched":matches,"context":total-matches,"samples":samples});
        check(status, generation)?;
        Ok(Self {
            db,
            _file: file,
            generation,
            manifest,
            preview,
            bookmarks: safe_value(json!(books)),
        })
    }
    pub fn save(&self, path: &Path, status: &ExportStatus) -> Result<usize> {
        atomic(path, |file| {
            let mut writer = zip::ZipWriter::new(file);
            let options = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated)
                .large_file(true);
            for (name, value) in [
                ("manifest.json", &self.manifest),
                ("bookmarks.json", &self.bookmarks),
            ] {
                writer.start_file(name, options)?;
                serde_json::to_writer_pretty(&mut writer, value)?;
            }
            writer.start_file("report.html", options)?;
            write!(
                writer,
                "<!doctype html><html lang=zh-CN><meta charset=utf-8><title>HappyLog 排障报告</title><style>body{{max-width:960px;margin:3em auto;font:16px/1.6 system-ui}}pre{{white-space:pre-wrap;overflow-wrap:anywhere;background:#eef4f7;padding:1em}}</style><h1>HappyLog 排障报告</h1>"
            )?;
            for (label, key) in [
                ("时区", "zone"),
                ("故障时间（UTC）", "fault_utc"),
                ("来源", "sources"),
                ("涉及服务", "services"),
                ("命中", "matched"),
                ("上下文", "context"),
                ("错误事件", "errors"),
                ("HTTP 请求", "http"),
                ("慢 SQL", "slow_sql"),
                ("异常与慢 SQL 样本", "examples"),
                ("统计依据", "basis"),
            ] {
                let value = &self.manifest[key];
                if !value.is_null() {
                    write!(
                        writer,
                        "<h3>{label}</h3><pre>{}</pre>",
                        escape(&serde_json::to_string_pretty(value)?)
                    )?;
                }
            }
            if let Some(nodes) = self.manifest["trace"]["tree"].as_array() {
                let trace = &self.manifest["trace"];
                let duration = |value: &Value| {
                    value
                        .as_f64()
                        .map_or_else(|| "—".into(), |ms| format!("{ms} ms"))
                };
                write!(
                    writer,
                    "<h3>请求链路</h3><p>请求耗时 {} · 时间覆盖 {} · 无可信根调用时不推算请求耗时。</p><table><thead><tr><th>来源:行</th><th>服务 / 调用</th><th>耗时</th><th>自身耗时</th></tr></thead><tbody>",
                    duration(&trace["request_ms"]),
                    duration(&trace["elapsed_ms"])
                )?;
                for node in nodes {
                    check(status, self.generation)?;
                    let id = node["id"].to_string();
                    let name = self.manifest["sources"][id.as_str()]
                        .as_str()
                        .unwrap_or("—");
                    let depth = node["depth"].as_u64().unwrap_or(0).min(12);
                    write!(
                        writer,
                        "<tr><td>{}:{}</td><td style='padding-left:{depth}em'>{} · {}</td><td>{}</td><td>{}</td></tr>",
                        escape(name),
                        node["line"],
                        escape(node["service"].as_str().unwrap_or("")),
                        escape(node["message"].as_str().unwrap_or("")),
                        duration(&node["ms"]),
                        duration(&node["self_ms"])
                    )?;
                }
                write!(
                    writer,
                    "</tbody></table><p>完整记录及溢出节点见 events.jsonl，分服务累计与覆盖见 manifest.json。</p>"
                )?;
            }
            write!(
                writer,
                "<h3>书签与备注</h3><pre>{}</pre><p>按时间排序的完整记录见 events.jsonl。</p></html>",
                escape(&serde_json::to_string_pretty(&self.bookmarks)?)
            )?;
            writer.start_file("events.jsonl", options)?;
            let mut statement = self
                .db
                .prepare("SELECT body FROM records ORDER BY stamp NULLS LAST,id,line")?;
            let mut written = 0;
            for row in statement.query_map([], |item| item.get::<_, String>(0))? {
                check(status, self.generation)?;
                writeln!(writer, "{}", row?)?;
                written += 1;
                status.written.store(written, Relaxed);
            }
            writer.finish()?;
            check(status, self.generation)?;
            if self.preview["total"] != written {
                return Err("数量已变化".into());
            }
            Ok(written)
        })
    }
}
