use crate::{Event, Library, Mark, PAGE, Result, Source, filter};
use regex::RegexBuilder;
use rusqlite::{Connection, params, types::Value as Key};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering::Relaxed},
    },
};

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Keyword {
    text: String,
    field: String,
    regex: bool,
    sensitive: bool,
}

fn pattern(text: &str, regex: bool, sensitive: bool) -> Result<regex::Regex> {
    let term = if regex { text.to_owned() } else { regex::escape(text) };
    RegexBuilder::new(&term)
        .case_insensitive(!sensitive)
        .build()
        .map_err(|error| error.to_string())
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Query {
    pub analysis: Option<crate::analysis::Settings>,
    pub related: Option<String>,
    pub ids: Vec<u32>,
    pub text: String,
    pub field: String,
    pub regex: bool,
    pub sensitive: bool,
    pub find: bool,
    pub within: Vec<Keyword>,
    pub expression: String,
    pub include: BTreeMap<String, Vec<String>>,
    pub exclude: BTreeMap<String, Vec<String>>,
    pub range: Option<[i64; 2]>,
    pub sort: String,
    pub desc: bool,
    pub second: String,
    pub second_desc: bool,
}

impl Query {
    pub(crate) fn condition(&self) -> Result<impl Fn(&Event) -> bool + use<>> {
        let condition = filter::compile(&self.expression)?;
        let mut keywords = Vec::new();
        for term in &self.within {
            let matcher = pattern(&term.text, term.regex, term.sensitive)?;
            keywords.push((term.field.clone(), matcher));
        }
        Ok(move |event: &Event| {
            condition(event) && keywords.iter().all(|(field, matcher)| {
                filter::any_value(event, field, |value| matcher.is_match(value))
            })
        })
    }

    pub(crate) fn accepts(
        &self,
        event: &Event,
        hit: bool,
        condition: &dyn Fn(&Event) -> bool,
    ) -> bool {
        let selected = |field: &String, values: &Vec<String>| {
            filter::any_value(event, field, |value| {
                values.iter().any(|item| item == value)
            })
        };
        (self.find || self.text.is_empty() || hit)
            && self
                .range
                .is_none_or(|[from, to]| event.order.is_some_and(|time| from <= time && time < to))
            && condition(event)
            && self
                .include
                .iter()
                .all(|(field, values)| selected(field, values))
            && !self
                .exclude
                .iter()
                .any(|(field, values)| selected(field, values))
    }
}
fn key(event: &Event, field: &str) -> Key {
    match field {
        "time" => event.order.into(),
        "duration" => event.ms.into(),
        "level" => ["TRACE", "DEBUG", "INFO", "WARN", "ERROR", "FATAL"]
            .iter()
            .position(|level| *level == event.level)
            .map(|rank| rank as i64)
            .into(),
        "service" | "trace" | "message" => {
            let mut result = Key::Null;
            filter::any_value(event, field, |value| {
                result = Key::Text(value.to_owned());
                true
            });
            result
        }
        _ => Key::Null,
    }
}

#[derive(Default)]
struct Job {
    ids: Vec<u32>,
    cancelled: Arc<AtomicBool>,
    progress: Mutex<Value>,
    result: Mutex<Option<Result<Output>>>,
}
pub(crate) struct Output {
    db: Connection,
    pub(crate) sources: Vec<Arc<Source>>,
    pub(crate) summary: Value,
    pattern: Option<regex::Regex>,
}
#[derive(Default)]
pub(crate) struct Queries {
    pending: Option<(u64, Arc<Job>)>,
    pub(crate) current: Option<(u64, Arc<Mutex<Output>>)>,
}
impl Queries {
    pub fn invalidate_source(&mut self, id: u32) {
        if let Some((_, job)) = &self.pending
            && job.ids.contains(&id)
        {
            job.cancelled.store(true, Relaxed);
            self.pending = None;
        }
        if self.current.as_ref().is_some_and(|(_, output)| {
            output
                .lock()
                .unwrap()
                .sources
                .iter()
                .any(|source| source.id == id)
        }) {
            self.current = None;
        }
    }

    pub fn clear(&mut self) {
        if let Some((_, job)) = self.pending.take() {
            job.cancelled.store(true, Relaxed)
        }
        self.current = None;
    }
}
impl Drop for Queries {
    fn drop(&mut self) {
        self.clear()
    }
}

impl Library {
    pub fn search(&mut self, token: u64, mut query: Query) -> Result<()> {
        let slot = if let Some(trace) = query.related.take() {
            if trace.is_empty() {
                return Err("缺少请求标识".into());
            }
            query = Query {
                ids: self.sources.iter().map(|source| source.id).collect(),
                sort: "time".into(),
                include: BTreeMap::from([("trace".into(), vec![trace])]),
                ..Query::default()
            };
            2
        } else if query.analysis.is_some() {
            1
        } else {
            0
        };
        let sources: Vec<_> = self
            .sources
            .iter()
            .filter(|source| query.ids.contains(&source.id))
            .cloned()
            .collect();
        if sources.is_empty() {
            return Err("未选择来源".into());
        }
        let job = Arc::new(Job {
            ids: query.ids.clone(),
            ..Default::default()
        });
        if let Some((_, old)) = self.queries[slot].pending.replace((token, job.clone())) {
            old.cancelled.store(true, Relaxed)
        }
        if slot == 2
            && let Some((_, analysis)) = &self.queries[1].current
            && let Ok(analysis) = analysis.lock()
            && analysis.sources.len() == sources.len()
            && analysis
                .sources
                .iter()
                .zip(&sources)
                .all(|(left, right)| Arc::ptr_eq(left, right))
            && analysis.summary["errors"] == json!([])
        {
            match analysis.linked(&query.include["trace"][0]) {
                Ok(None) => {}
                Ok(Some(output)) => {
                    *job.result.lock().unwrap() = Some(Ok(output));
                    return Ok(());
                }
                Err(error) => {
                    *job.result.lock().unwrap() = Some(Err(error.to_string()));
                    return Ok(());
                }
            }
        }
        std::thread::spawn(move || {
            let result = job.run(query, sources);
            *job.result.lock().unwrap() = Some(result);
        });
        Ok(())
    }
    pub fn cancel_query(&mut self, token: u64) {
        for queries in &mut self.queries {
            if token == 0
                || queries
                    .current
                    .as_ref()
                    .is_some_and(|(active, _)| *active == token)
            {
                queries.clear()
            } else if let Some((active, job)) = &queries.pending
                && *active == token
            {
                job.cancelled.store(true, Relaxed);
                queries.pending = None;
            }
        }
    }
    pub fn poll_query(&mut self, token: u64) -> Result<Value> {
        let queries = self
            .queries
            .iter_mut()
            .find(|queries| {
                queries
                    .pending
                    .as_ref()
                    .is_some_and(|(active, _)| *active == token)
            })
            .ok_or("查询已停止")?;
        let (_, job) = queries.pending.as_ref().unwrap();
        let result = job.result.lock().unwrap().take();
        let Some(result) = result else {
            return Ok(json!({"progress":*job.progress.lock().unwrap()}));
        };
        queries.pending = None;
        let output = result?;
        let summary = output.summary.clone();
        queries.current = Some((token, Arc::new(Mutex::new(output))));
        Ok(json!({"summary":summary}))
    }
    pub fn query_page(&self, token: u64, start: usize, hit: Option<usize>) -> Result<Value> {
        let (_, output) = self
            .queries
            .iter()
            .filter_map(|queries| queries.current.as_ref())
            .find(|(active, _)| *active == token)
            .ok_or("结果已更新")?;
        let output = output.lock().unwrap();
        let page = output.page(start, hit).map_err(|error| error.to_string())?;
        let mut page = crate::masked(page);
        if let Some(regex) = &output.pattern {
            let marks = |text: &str| {
                regex.find_iter(text)
                    .filter(|part| !part.is_empty())
                    .take(200)
                    .map(|part| [part.start(), part.end()])
                    .collect::<Vec<_>>()
            };
            for row in page["rows"].as_array_mut().unwrap() {
                if row["matched"] != true {
                    continue;
                }
                row["marks"] = json!(marks(row["raw"].as_str().unwrap()));
                if row["message"] != row["raw"] {
                    row["messageMarks"] = json!(marks(row["message"].as_str().unwrap()));
                }
                let mut fields = json!({});
                for (name, value) in row["fields"].as_object().unwrap().iter().take(40) {
                    let ranges = marks(value.as_str().unwrap());
                    if !ranges.is_empty() {
                        fields[name] = json!(ranges);
                    }
                }
                row["fieldMarks"] = fields;
            }
        }
        Ok(page)
    }
}

pub(crate) type Fallible<T> = std::result::Result<T, Box<dyn std::error::Error>>;
impl Job {
    fn run(&self, query: Query, sources: Vec<Arc<Source>>) -> Result<Output> {
        self.execute(query, sources)
            .map_err(|error| error.to_string())
    }
    fn execute(&self, mut query: Query, sources: Vec<Arc<Source>>) -> Fallible<Output> {
        let condition = query.condition()?;
        let pattern = (!query.text.is_empty())
            .then(|| pattern(&query.text, query.regex, query.sensitive))
            .transpose()?;
        let db = Connection::open("")?;
        let cancel = self.cancelled.clone();
        db.progress_handler(2048, Some(move || cancel.load(Relaxed)));
        let cores = std::thread::available_parallelism().map_or(1, usize::from);
        let budget = if cores <= 4 {
            8192
        } else if cores <= 8 {
            32768
        } else {
            65536
        };
        db.pragma_update(None, "cache_size", -budget)?;
        db.execute_batch("PRAGMA temp_store=FILE; PRAGMA journal_mode=OFF; BEGIN;
            CREATE TABLE matches(source, line, offset, stamp, level, service, status, kind, type, hit, first_key, second_key);")?;
        let total: u64 = sources.iter().map(|source| source.size()).sum();
        let mut read = 0;
        let mut count = 0u64;
        let mut hits = 0u64;
        let mut processed = 0u64;
        let mut leaders = Vec::<(f64, u32, u64)>::new();
        let mut errors = vec![];
        let mut insert = db.prepare("INSERT INTO matches VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")?;
        let included = query.include.remove("level");
        let excluded = query.exclude.remove("level");
        let mut levels = BTreeMap::<String, u64>::new();
        let mut level_total = 0u64;
        let (mut service, mut trace, mut duration) = (false, false, false);
        let (mut kind, mut event_type) = (false, false);
        let analysis = query
            .analysis
            .as_ref()
            .map(|settings| crate::analysis::Collector::new(&db, settings))
            .transpose()?;
        for (index, source) in sources.iter().enumerate() {
            let mut failure = None;
            let result=source.walk(source.first(),false,|mark,end,raw,bad|{
                if self.cancelled.load(Relaxed){return false}
                if processed.is_multiple_of(4096){
                    *self.progress.lock().unwrap()=json!({"read":read+mark.offset,"total":total,"count":count,"hits":hits,"file":index+1,"leaders":leaders});
                }
                processed+=1;
                let raw_hit=pattern.as_ref().is_some_and(|regex|query.field.is_empty()&&regex.is_match(raw));
                if analysis.is_none() && !query.find && query.field.is_empty() && pattern.is_some() && !raw_hit{return true}
                let event=source.parse(mark,end,raw,bad);
                let hit=raw_hit||pattern.as_ref().is_some_and(|regex|!query.field.is_empty()&&filter::any_value(&event,&query.field,|value|regex.is_match(value)));
                let eligible=query.accepts(&event,hit,&condition);
                if eligible && analysis.is_none() {
                    level_total+=1;
                    if let Some(total)=levels.get_mut(&event.level) {
                        *total+=1;
                    } else if !event.level.is_empty() && levels.len()<25 {
                        levels.insert(event.level.clone(),1);
                    }
                }
                let selected=|values:&Vec<String>| !event.level.is_empty() && values.contains(&event.level);
                let accepted=eligible && included.as_ref().is_none_or(selected) && !excluded.as_ref().is_some_and(selected);
                if let Some(collector)=&analysis{
                    if let Err(error)=collector.record(&db,index,source,&event,accepted){failure=Some(error);return false}
                    count+=u64::from(accepted);
                    return true
                }
                if !accepted{return true}
                service=service || !event.service.trim().is_empty();
                trace=trace || !event.trace.trim().is_empty();
                duration|=event.ms.is_some();
                kind=kind || event.fields.contains_key("kind");
                event_type=event_type || event.fields.contains_key("type");
                if query.sort=="duration" && query.desc && let Some(ms)=event.ms {
                    let rank=leaders.partition_point(|leader|leader.0>=ms);
                    if rank<3 {
                        leaders.insert(rank,(ms,event.id,event.line));
                        leaders.truncate(3);
                    }
                }
                let secondary=if query.second.is_empty() && !query.sort.is_empty() && query.sort!="time"{"time"}else{&query.second};
                if let Err(error)=insert.execute(params![index,mark.line,mark.offset,event.order,event.level,event.service,event.fields.get("status"),event.fields.get("kind"),event.fields.get("type"),hit,key(&event,&query.sort),key(&event,secondary)]){
                    failure=Some(error);
                    return false
                }
                count+=1;
                hits+=u64::from(hit);
                true
            });
            if self.cancelled.load(Relaxed) {
                return Err("已取消".into());
            }
            if let Some(error) = failure {
                return Err(error.into());
            }
            if let Err(error) = result {
                errors.push(format!("{} · {error}", source.path.display()))
            }
            read += source.size();
        }
        drop(insert);
        if let Some(collector) = analysis {
            *self.progress.lock().unwrap() =
                json!({"read":read,"total":total,"count":count,"sorting":true});
            let mut summary = collector.finish(&db)?;
            summary["events"] = json!(count);
            summary["errors"] = json!(errors);
            return Ok(Output {
                db,
                sources,
                summary,
                pattern: None,
            });
        }
        *self.progress.lock().unwrap() = json!({"read":read,"total":total,"count":count,"hits":hits,"sorting":true,"leaders":leaders});
        let direction = |desc| if desc { "DESC" } else { "ASC" };
        let order = if query.sort.is_empty() {
            String::new()
        } else {
            format!(
                "ORDER BY first_key {} NULLS LAST, second_key {} NULLS LAST, rowid ASC",
                direction(query.desc),
                direction(query.second_desc)
            )
        };
        db.execute_batch(&format!(
            "CREATE TABLE ranked(source,line,offset,hit);
            INSERT INTO ranked SELECT source,line,offset,hit FROM matches {order};"
        ))?;
        if query.find && hits > 0 {
            db.execute_batch("CREATE TABLE found(position);INSERT INTO found SELECT rowid FROM ranked WHERE hit=1 ORDER BY rowid;")?;
        }
        let mut facets = BTreeMap::new();
        for field in ["level", "service", "status", "kind", "type"] {
            if (field == "kind" && !kind) || (field == "type" && !event_type) {
                continue;
            }
            let mut stmt=db.prepare(&format!("SELECT {field},count(*) FROM matches WHERE {field}<>'' GROUP BY {field} ORDER BY count(*) DESC,{field} LIMIT 25"))?;
            let values = stmt
                .query_map([], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, u64>(1)?))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            facets.insert(field, values);
        }
        let (first, last, missing): (Option<i64>, Option<i64>, u64) = db.query_row(
            "SELECT min(stamp),max(stamp),count(*)-count(stamp) FROM matches",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )?;
        let mut bins = vec![];
        let mut origin = 0;
        let mut width = 1;
        if let (Some(min), Some(max)) = (first, last) {
            while (max - min) / width >= 80 {
                width *= 10
            }
            origin = min.div_euclid(width) * width;
            bins.resize_with(((max - origin) / width + 1) as usize, BTreeMap::new);
            let mut stmt=db.prepare("SELECT (stamp-?1)/?2,level,count(*) FROM matches WHERE stamp IS NOT NULL GROUP BY 1,2")?;
            let mut rows = stmt.query(params![origin, width])?;
            while let Some(row) = rows.next()? {
                bins[row.get::<_, usize>(0)?]
                    .insert(row.get::<_, String>(1)?, row.get::<_, u64>(2)?);
            }
        }
        db.execute_batch("DROP TABLE matches; COMMIT;")?;
        let summary = json!({"count":count,"hits":hits,"facets":facets,"origin":origin,"width":width,"bins":bins,"missing":missing,"errors":errors,
            "levels":levels,"levelTotal":level_total,"columns":{"service":service,"trace":trace,"duration":duration}});
        Ok(Output {
            db,
            sources,
            summary,
            pattern,
        })
    }
}
impl Output {
    fn linked(&self, trace: &str) -> Fallible<Option<Self>> {
        for source in &self.sources {
            source.check()?
        }
        let mut select=self.db.prepare("SELECT source,line,offset FROM links WHERE trace=? ORDER BY stamp NULLS LAST,source,line LIMIT 1001")?;
        let mut matches = select.query([trace])?;
        let db = Connection::open_in_memory()?;
        db.execute_batch("CREATE TABLE ranked(source,line,offset,hit);")?;
        let mut count = 0;
        while let Some(row) = matches.next()? {
            if count == 1000 {
                return Ok(None);
            }
            db.prepare_cached("INSERT INTO ranked VALUES(?,?,?,0)")?
                .execute(params![
                    row.get::<_, usize>(0)?,
                    row.get::<_, u64>(1)?,
                    row.get::<_, u64>(2)?
                ])?;
            count += 1
        }
        Ok(Some(Self {
            db,
            sources: self.sources.clone(),
            summary: json!({"count":count,"errors":[],"indexed":true}),
            pattern: None,
        }))
    }
    pub(crate) fn disk_bytes(&self) -> u64 {
        self.db
            .query_row(
                "SELECT page_size*page_count FROM pragma_page_size,pragma_page_count",
                [],
                |row| row.get(0),
            )
            .unwrap_or_default()
    }
    pub(crate) fn page(&self, mut start: usize, hit: Option<usize>) -> Fallible<Value> {
        let mut focus = None;
        if let Some(number) = hit {
            let position: usize = self.db.query_row(
                "SELECT position FROM found WHERE rowid=?",
                [number + 1],
                |row| row.get(0),
            )?;
            start = (position - 1) / PAGE * PAGE;
            focus = Some(position - 1 - start);
        }
        let mut stmt = self.db.prepare(
            "SELECT source,line,offset,hit FROM ranked WHERE rowid>? ORDER BY rowid LIMIT ?",
        )?;
        let positions = stmt
            .query_map(params![start, PAGE], |row| {
                Ok((
                    row.get::<_, usize>(0)?,
                    Mark {
                        line: row.get(1)?,
                        offset: row.get(2)?,
                    },
                    row.get::<_, bool>(3)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut rows = Vec::with_capacity(positions.len());
        while let Some(&(index, mark, _)) = positions.get(rows.len()) {
            let source = &self.sources[index];
            let before = rows.len();
            source.walk(mark, false, |pos, end, raw, bad| {
                let Some(&(next, expected, matched)) = positions.get(rows.len()) else {
                    return false;
                };
                if index != next || expected.offset != pos.offset || expected.line != pos.line {
                    return false;
                }
                let event = source.parse(pos, end, raw, bad);
                let mut data = json!(event);
                data["matched"] = json!(matched);
                rows.push(data);
                positions
                    .get(rows.len())
                    .is_some_and(|(next, expected, _)| *next == index && expected.line == end + 1)
            })?;
            if rows.len() == before {
                return Err("记录位置失效，请重新查询".into());
            }
        }
        if self.summary.get("stats").is_some() {
            crate::analysis::decorate(&self.db, &self.sources, start, &mut rows)?;
        }
        Ok(json!({"rows":rows,"start":start,"focus":focus}))
    }
}
