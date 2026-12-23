use crate::{Event, Library, Result, masked};
use regex::Regex;
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use std::sync::LazyLock;

pub fn init(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch(
        "CREATE TABLE patterns(service TEXT,label TEXT,UNIQUE(service,label));
    CREATE TABLE members(pattern,source,line,offset,stamp,trace);",
    )
}

pub fn record(
    db: &Connection,
    index: usize,
    event: &Event,
    normalize: bool,
) -> rusqlite::Result<()> {
    static DYNAMIC: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)\b(?:[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}|(?:\d{1,3}\.){3}\d{1,3})\b|(?:trace|request)[_-]?id[\s=:]+[\w.-]+").unwrap()
    });
    let mut label = if normalize {
        DYNAMIC.replace_all(&event.message, "<*>")
    } else {
        event.message.as_str().into()
    };
    for keys in [
        &[
            "exception.type",
            "exceptionType",
            "exception_type",
            "error.type",
        ][..],
        &["error.code", "errorCode", "error_code", "code"][..],
        &["status", "statusCode", "status_code", "http.status_code"][..],
    ] {
        if let Some((name, value)) = keys
            .iter()
            .find_map(|name| event.fields.get(*name).map(|value| (name, value)))
        {
            label.to_mut().push_str(&format!(" · {name}={value}"));
        }
    }
    db.prepare_cached("INSERT OR IGNORE INTO patterns VALUES(?,?)")?
        .execute(params![event.service, label])?;
    db.prepare_cached("INSERT INTO members SELECT rowid,?,?,?,?,nullif(?,'') FROM patterns WHERE service=? AND label=?")?
        .execute(params![index,event.line,event.offset,event.order,event.trace,event.service,label])?;
    Ok(())
}
pub fn finish(db: &Connection) -> rusqlite::Result<usize> {
    db.execute_batch("CREATE INDEX by_pattern ON members(pattern,stamp DESC);
    CREATE TABLE groups AS SELECT pattern,count(*) AS total,min(stamp) AS first,max(stamp) AS last,count(DISTINCT trace) AS traces
    FROM members GROUP BY pattern ORDER BY total DESC,pattern;
    CREATE UNIQUE INDEX group_number ON groups(pattern);
    CREATE TABLE ranked(source,line,offset,hit,pattern);
    INSERT INTO ranked SELECT source,line,offset,0,members.pattern FROM members JOIN groups ON groups.pattern=members.pattern
    ORDER BY groups.rowid,stamp DESC,source,line;
    CREATE INDEX group_records ON ranked(pattern);COMMIT;")?;
    db.query_row("SELECT count(*) FROM groups", [], |row| row.get(0))
}
impl Library {
    pub fn cluster_page(&self, token: u64, start: usize, group: Option<usize>) -> Result<Value> {
        let (_, active) = self.queries[1]
            .current
            .as_ref()
            .filter(|(current, _)| *current == token)
            .ok_or("聚类已更新")?;
        let result = active.lock().unwrap();
        let db = &result.db;
        let page = (|| -> rusqlite::Result<Value> {
            if let Some(group) = group {
                let (first, last): (Option<i64>, Option<i64>) = db.query_row(
                    "SELECT first,last FROM groups WHERE pattern=?",
                    [group],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )?;
                let mut bins = [0usize; 40];
                let width = (last
                    .unwrap_or_default()
                    .saturating_sub(first.unwrap_or_default())
                    / 40)
                    + 1;
                let mut statement=db.prepare("SELECT (stamp-?)/?,count(*) FROM members WHERE pattern=? AND stamp IS NOT NULL GROUP BY 1")?;
                let mut rows = statement.query(params![first, width, group])?;
                while let Some(row) = rows.next()? {
                    bins[row.get::<_, usize>(0)?.min(39)] = row.get(1)?
                }
                return Ok(json!(bins.as_slice()));
            }
            let mut statement=db.prepare("SELECT pattern,service,label,total,first,last,traces,(SELECT min(rowid)-1 FROM ranked WHERE ranked.pattern=groups.pattern)
                FROM groups JOIN patterns ON patterns.rowid=pattern WHERE groups.rowid>? ORDER BY groups.rowid LIMIT 32")?;
            let rows=statement.query_map([start],|row|Ok(json!({"id":row.get::<_,usize>(0)?,"service":row.get::<_,String>(1)?,"message":row.get::<_,String>(2)?,"total":row.get::<_,usize>(3)?,"first":row.get::<_,Option<i64>>(4)?,"last":row.get::<_,Option<i64>>(5)?,"traces":row.get::<_,usize>(6)?,"start":row.get::<_,usize>(7)?})))?.collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(json!(rows))
        })();
        page.map(masked).map_err(|error| error.to_string())
    }
}
