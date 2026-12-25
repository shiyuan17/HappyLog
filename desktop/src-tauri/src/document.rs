use crate::{LIMIT, Mark, Result, Source};
use quick_xml::{Reader, Writer, events::Event};
use serde::de::{DeserializeSeed, Deserializer, SeqAccess, Visitor};
use std::{
    collections::BTreeMap,
    io::{BufReader, BufWriter, Read, Seek, SeekFrom, Write},
    sync::atomic::Ordering::Relaxed,
};
use tempfile::NamedTempFile;

pub(crate) struct Document {
    file: NamedTempFile,
    problem: Option<String>,
    count: u64,
}
type Failure = Box<dyn std::error::Error>;

struct Array<'writer>(&'writer mut dyn FnMut(&str) -> std::io::Result<()>);
impl<'data> DeserializeSeed<'data> for Array<'_> {
    type Value = ();
    fn deserialize<D: Deserializer<'data>>(self, decoder: D) -> std::result::Result<(), D::Error> {
        decoder.deserialize_seq(self)
    }
}
impl<'data> Visitor<'data> for Array<'_> {
    type Value = ();
    fn expecting(&self, formatter: &mut std::fmt::Formatter) -> std::fmt::Result {
        formatter.write_str("JSON 数组")
    }
    fn visit_seq<Items: SeqAccess<'data>>(
        self,
        mut items: Items,
    ) -> std::result::Result<(), Items::Error> {
        while let Some(item) = items.next_element::<Box<serde_json::value::RawValue>>()? {
            self.0(item.get()).map_err(serde::de::Error::custom)?
        }
        Ok(())
    }
}

fn xml(
    input: impl std::io::BufRead,
    emit: &mut dyn FnMut(&str) -> std::io::Result<()>,
) -> std::result::Result<(), Failure> {
    let mut reader = Reader::from_reader(input);
    let mut buffer = Vec::new();
    let mut writer = Writer::new(Vec::new());
    let mut depth = 0usize;
    let mut roots = 0;
    let mut capture = None;
    loop {
        let event = reader.read_event_into(&mut buffer)?;
        match &event {
            Event::Eof => break,
            Event::DocType(_) => return Err("不支持 XML DTD".into()),
            Event::Start(tag) | Event::Empty(tag) => {
                if depth == 0 {
                    roots += 1
                }
                if capture.is_none()
                    && (depth == 1 || tag.local_name().as_ref().eq_ignore_ascii_case(b"event"))
                {
                    capture = Some(depth)
                }
                if matches!(event, Event::Start(_)) {
                    depth += 1
                }
            }
            Event::End(_) => depth = depth.checked_sub(1).ok_or("XML 结束标签异常")?,
            _ => {}
        }
        if let Some(start) = capture {
            writer.write_event(event)?;
            if writer.get_ref().len() as u64 > LIMIT {
                return Err("XML 事件超过 1 MiB".into());
            }
            if depth == start {
                emit(std::str::from_utf8(writer.get_ref())?)?;
                writer.get_mut().clear();
                capture = None;
            }
        }
        buffer.clear()
    }
    if depth != 0 || roots != 1 {
        return Err("XML 文档不完整或根节点异常".into());
    }
    Ok(())
}

// EVTX derives the chunk count by seeking to EOF. Keep that EOF fixed too.
struct SnapshotFile {
    input: std::io::Take<std::fs::File>,
    size: u64,
}
impl Read for SnapshotFile {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        self.input.read(buf)
    }
}
impl Seek for SnapshotFile {
    fn seek(&mut self, pos: SeekFrom) -> std::io::Result<u64> {
        let pos = match pos {
            SeekFrom::End(delta) => SeekFrom::Start(
                self.size
                    .checked_add_signed(delta)
                    .ok_or(std::io::ErrorKind::InvalidInput)?,
            ),
            other => other,
        };
        let offset = self.input.get_mut().seek(pos)?;
        self.input.set_limit(self.size.saturating_sub(offset));
        Ok(offset)
    }
}

impl Document {
    pub fn disk_bytes(&self) -> u64 {
        self.file
            .as_file()
            .metadata()
            .map(|meta| meta.len())
            .unwrap_or_default()
    }
    pub fn build(source: &Source) -> Result<Self> {
        let mut file = NamedTempFile::new().map_err(|error| error.to_string())?;
        let mut count = 0;
        let mut writer = BufWriter::new(file.as_file_mut());
        let mut emit = |raw: &str| -> std::io::Result<()> {
            if source.ctl.cancel.load(Relaxed) {
                return Err(std::io::Error::other("已取消"));
            }
            if raw.len() as u64 > LIMIT {
                return Err(std::io::Error::other("单条记录超过 1 MiB"));
            }
            writer.write_all(&(raw.len() as u32).to_le_bytes())?;
            writer.write_all(raw.as_bytes())?;
            count += 1;
            Ok(())
        };
        let mut decode = || -> std::result::Result<(), Failure> {
            let mut input = SnapshotFile {
                input: std::fs::File::open(&source.path)?.take(source.size()),
                size: source.size(),
            };
            input.seek(SeekFrom::Start(source.bom))?;
            match source.parser.rule.format.as_str() {
                "evtx" => {
                    let mut parser = evtx::EvtxParser::from_read_seek(input)?;
                    for item in parser.records() {
                        match item {
                            Ok(record) => emit(&record.data)?,
                            Err(error) => emit(&format!("EVTX 记录解析失败 · {error}"))?,
                        }
                    }
                }
                "array" => {
                    let mut decoder = serde_json::Deserializer::from_reader(BufReader::new(input));
                    Array(&mut emit).deserialize(&mut decoder)?;
                    decoder.end()?;
                }
                _ => xml(BufReader::new(input), &mut emit)?,
            }
            Ok(())
        };
        let problem = decode().err().map(|error| error.to_string());
        writer.flush().map_err(|error| error.to_string())?;
        drop(writer);
        Ok(Self {
            file,
            problem,
            count,
        })
    }
    pub fn walk(
        &self,
        source: &Source,
        start: Mark,
        background: bool,
        mut accept: impl FnMut(Mark, u64, &str, bool) -> bool,
    ) -> Result<()> {
        let mut input = BufReader::new(self.file.reopen().map_err(|error| error.to_string())?);
        input
            .seek(SeekFrom::Start(start.offset))
            .map_err(|error| error.to_string())?;
        let mut mark = start;
        let mut bytes = vec![];
        while mark.line <= self.count {
            if background && source.ctl.cancel.load(Relaxed) {
                return Ok(());
            }
            let mut length = [0u8; 4];
            input
                .read_exact(&mut length)
                .map_err(|error| error.to_string())?;
            bytes.resize(u32::from_le_bytes(length) as usize, 0);
            input
                .read_exact(&mut bytes)
                .map_err(|error| error.to_string())?;
            let raw = std::str::from_utf8(&bytes).map_err(|error| error.to_string())?;
            if !accept(mark, mark.line, raw, false) {
                return Ok(());
            }
            mark.offset += 4 + bytes.len() as u64;
            mark.line += 1;
        }
        if let Some(problem) = &self.problem
            && (background || self.count == 0)
        {
            return Err(format!("第 {} 条后停止解析 · {problem}", self.count));
        }
        source.check()
    }
}

pub fn fields(raw: &str, fields: &mut BTreeMap<String, String>) -> Result<()> {
    if raw.starts_with("EVTX 记录解析失败") {
        return Err(raw.into());
    }
    let mut reader = Reader::from_str(raw);
    reader.config_mut().expand_empty_elements = true;
    let mut stack = Vec::new();
    loop {
        match reader.read_event().map_err(|error| error.to_string())? {
            Event::Start(tag) | Event::Empty(tag) => {
                let name = String::from_utf8_lossy(tag.local_name().as_ref()).into_owned();
                let mut key = name.clone();
                for attribute in tag.attributes() {
                    let attribute = attribute.map_err(|error| error.to_string())?;
                    let attr =
                        String::from_utf8_lossy(attribute.key.local_name().as_ref()).into_owned();
                    let value = attribute
                        .unescape_value()
                        .map_err(|error| error.to_string())?
                        .into_owned();
                    match (name.as_str(), attr.as_str()) {
                        ("Provider", "Name") => {
                            fields.insert("provider".into(), value.clone());
                        }
                        ("TimeCreated", "SystemTime") => {
                            fields.insert("timestamp".into(), value.clone());
                        }
                        ("Data", "Name") => key = format!("EventData.{value}"),
                        ("Correlation", "ActivityID") => {
                            fields.insert("trace".into(), value.clone());
                        }
                        _ => {}
                    }
                    fields.insert(format!("{name}.{attr}"), value);
                }
                stack.push(key);
                if tag.as_ref().is_empty() {
                    return Err("XML 节点无名称".into());
                }
            }
            Event::End(tag) => {
                let name = String::from_utf8_lossy(tag.local_name().as_ref()).into_owned();
                while let Some(part) = stack.pop() {
                    if part == name || name == "Data" && part.starts_with("EventData.") {
                        break;
                    }
                }
            }
            Event::Text(text) => {
                let text = text.decode().map_err(|error| error.to_string())?;
                if !text.trim().is_empty()
                    && let Some(key) = stack.last()
                {
                    fields.entry(key.clone()).or_default().push_str(&text)
                }
            }
            Event::CData(text) => {
                if let Some(key) = stack.last() {
                    fields
                        .entry(key.clone())
                        .or_default()
                        .push_str(&text.decode().map_err(|error| error.to_string())?)
                }
            }
            Event::GeneralRef(reference) => {
                if let Some(key) = stack.last() {
                    let entity = format!("&{};", String::from_utf8_lossy(reference.as_ref()));
                    fields.entry(key.clone()).or_default().push_str(
                        &quick_xml::escape::unescape(&entity).map_err(|error| error.to_string())?,
                    )
                }
            }
            Event::Eof => break,
            Event::DocType(_) => return Err("不支持 XML DTD".into()),
            _ => {}
        }
    }
    for (key, alias) in [
        ("EventID", "event_id"),
        ("EventRecordID", "record_id"),
        ("Computer", "computer"),
        ("Channel", "channel"),
    ] {
        if let Some(value) = fields.get(key).cloned() {
            fields.insert(alias.into(), value);
        }
    }
    if let Some(level) = fields.get("Level") {
        let severity = match level.as_str() {
            "1" => "FATAL",
            "2" => "ERROR",
            "3" => "WARN",
            "4" => "INFO",
            "5" => "DEBUG",
            other => other,
        };
        fields.insert("level".into(), severity.to_owned());
    }
    if fields.contains_key("EventID") && !fields.contains_key("Message") {
        fields.insert("message".into(), "事件描述不可用".into());
    }
    Ok(())
}
