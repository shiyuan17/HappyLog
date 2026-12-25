use crate::{Library, Result, Rule, Source};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::Arc,
};

#[derive(Deserialize, Serialize)]
struct Workspace {
    version: u32,
    files: Vec<Origin>,
    view: Value,
}
#[derive(Deserialize, Serialize)]
struct Origin {
    id: u32,
    path: PathBuf,
    rule: Rule,
    identity: Value,
}

fn identity(info: &fs::Metadata) -> Value {
    #[cfg(unix)]
    let key = {
        use std::os::unix::fs::MetadataExt;
        json!([info.dev(), info.ino()])
    };
    #[cfg(not(unix))]
    let key = json!(info.created().ok());
    json!([key, info.len(), info.modified().ok()])
}

fn valid_position(key: &str) -> bool {
    key.split_once('-')
        .is_some_and(|(source, line)| source.parse::<u32>().is_ok() && line.parse::<u64>().is_ok())
}

fn validate_query(value: &Value) -> Result<()> {
    let query =
        serde_json::from_value::<crate::Query>(value.clone()).map_err(|error| error.to_string())?;
    if query.cluster.is_some() || query.analysis.is_some() || query.related.is_some() || query.find
    {
        return Err("无效的工作区列表查询".into());
    }
    if let Some(term) = value.get("locate").filter(|term| !term.is_null()) {
        serde_json::from_value::<crate::query::Keyword>(term.clone())
            .map_err(|error| error.to_string())?;
    }
    let _condition = query.condition()?;
    Ok(())
}

fn validate_reading(reading: &Value) -> Result<()> {
    if !reading.is_object()
        || reading.get("preset").is_some_and(|value| {
            !matches!(value.as_str(), Some("auto" | "general" | "http" | "json"))
        })
        || reading
            .get("chartOpen")
            .is_some_and(|value| !value.is_boolean())
        || reading.get("detailTab").is_some_and(|value| {
            !value.is_null()
                && !matches!(value.as_str(), Some("fields" | "raw" | "context" | "trace"))
        })
        || [("detailWidth", 320..=800), ("detailHeight", 160..=1600)]
            .iter()
            .any(|(key, range)| {
                reading.get(key).is_some_and(|value| {
                    !value.is_null() && value.as_u64().is_none_or(|size| !range.contains(&size))
                })
            })
    {
        return Err("工作区阅读设置无效".into());
    }
    if let Some(layouts) = reading.get("layouts") {
        for (name, layout) in layouts.as_object().ok_or("工作区布局无效")? {
            if !matches!(name.as_str(), "general" | "http" | "json") || !layout.is_object() {
                return Err("工作区表格预设无效".into());
            }
            validate_layout(layout)?;
        }
    }
    Ok(())
}

fn validate_layout(layout: &Value) -> Result<()> {
    if !["order", "hidden"].iter().all(|key| {
        layout[*key]
            .as_array()
            .is_some_and(|entries| entries.iter().all(Value::is_string))
    }) || layout["widths"].as_object().is_none_or(|widths| {
        widths
            .values()
            .any(|width| !(width.is_number() || width.is_string()))
    }) {
        return Err("工作区列设置无效".into());
    }
    if let Some(pinned) = layout.get("pinned")
        && (!pinned.is_array()
            || pinned
                .as_array()
                .unwrap()
                .iter()
                .any(|item| !item.is_string()))
    {
        return Err("固定列设置无效".into());
    }
    Ok(())
}

fn validate_view(version: u32, view: &Value) -> Result<()> {
    if !matches!(version, 1 | 2) || !view.is_object() {
        return Err("无法识别工作区版本或布局".into());
    }
    if view
        .get("mode")
        .is_some_and(|mode| mode.as_u64().is_none_or(|number| number > 3))
        || view.get("start").is_some_and(|start| {
            start
                .as_u64()
                .is_none_or(|number| version == 1 && number % crate::PAGE as u64 != 0)
        })
        || view.get("selected").is_some_and(|key| {
            key.as_str()
                .is_none_or(|key| !key.is_empty() && !valid_position(key))
        })
        || view.get("marks").is_some_and(|marks| {
            marks.as_object().is_none_or(|entries| {
                entries
                    .iter()
                    .any(|(key, note)| !valid_position(key) || !note.is_string())
            })
        })
    {
        return Err("工作区书签或阅读位置无效".into());
    }
    if version == 2
        && view.get("facetFields").is_some_and(|items| {
            items
                .as_array()
                .is_none_or(|fields| !fields.iter().all(Value::is_string))
        })
    {
        return Err("自定义分面无效".into());
    }
    if let Some(highlights) = view.get("highlights") {
        let entries = highlights.as_array().ok_or("高亮规则无效")?;
        if entries.iter().any(|entry| {
            !entry["text"].is_string()
                || !entry["color"].is_string()
                || entry["enabled"].as_bool().is_none()
                || entry["regex"].as_bool().is_none()
                || entry["sensitive"].as_bool().is_none()
        }) {
            return Err("高亮规则无效".into());
        }
    }
    if let Some(layout) = view.get("layout") {
        validate_layout(layout)?;
    }
    if let Some(reading) = view.get("reading") {
        validate_reading(reading)?;
    }
    if view.get("wrap").is_some_and(|wrap| !wrap.is_boolean()) {
        return Err("换行设置无效".into());
    }
    if let Some(current) = view.get("query") {
        validate_query(current)?;
    }
    if let Some(saved) = view.get("saved") {
        for entry in saved.as_array().ok_or("查询列表无效")? {
            entry["name"].as_str().ok_or("查询名无效")?;
            validate_query(&entry["query"])?;
        }
    }

    Ok(())
}

impl Library {
    pub fn workspace_path(&self) -> Option<PathBuf> {
        self.workspace.clone()
    }

    pub fn save_workspace(&mut self, path: &Path, view: Value) -> Result<()> {
        if path
            .extension()
            .is_none_or(|ext| !ext.eq_ignore_ascii_case("happylog"))
        {
            return Err("请使用 .happylog 扩展名".into());
        }
        let mut files = Vec::new();
        let target = path.canonicalize().unwrap_or_else(|_| path.to_owned());
        for source in &self.sources {
            if source.managed.is_some() {
                continue;
            }
            if source.path == target {
                return Err("不可覆盖日志来源".into());
            }
            let Some(meta) = source.meta.as_ref() else {
                continue;
            };
            source.check_exact()?;
            files.push(Origin {
                id: source.id,
                path: source.path.clone(),
                rule: source.parser.rule.clone(),
                identity: identity(meta),
            });
        }
        if files.is_empty() {
            return Err("没有可保存的静态文件".into());
        }
        validate_view(2, &view)?;
        let data = Workspace {
            version: 2,
            files,
            view,
        };
        let mut temp = tempfile::NamedTempFile::new_in(path.parent().unwrap_or(Path::new(".")))
            .map_err(|error| error.to_string())?;
        serde_json::to_writer(&mut temp, &data).map_err(|error| error.to_string())?;
        temp.flush()
            .and_then(|_| temp.as_file().sync_all())
            .map_err(|error| error.to_string())?;
        temp.persist(path).map_err(|error| error.to_string())?;
        self.workspace = Some(path.to_owned());
        self.record_workspace(path);
        Ok(())
    }
    fn record_workspace(&mut self, path: &Path) {
        if self.track_recent
            && let Err(error) = crate::settings::remember(&[path.to_owned()], "workspace")
        {
            self.warnings.push(error)
        }
    }
    pub fn open_workspace(&mut self, path: &Path) -> Result<Value> {
        if self.sources.iter().any(|source| source.snapshot.is_some()) {
            return Err("请先停止录制并移除实时来源".into());
        }
        let data: Workspace =
            serde_json::from_reader(fs::File::open(path).map_err(|error| error.to_string())?)
                .map_err(|error| error.to_string())?;
        validate_view(data.version, &data.view)?;
        let mut next = Self {
            workspace: Some(path.to_owned()),
            track_recent: self.track_recent,
            default_parse_zone: self.default_parse_zone.clone(),
            limits: self.limits,
            ..Self::default()
        };
        for entry in data.files {
            if entry.id == u32::MAX {
                return Err("无效的来源编号".into());
            }
            next.serial = next.serial.max(entry.id);
            let origin = entry.path.clone();
            let loaded = (|| -> Result<Source> {
                if entry.id == 0 || next.find(entry.id).is_ok() {
                    return Err("无效的来源编号".into());
                }
                let meta = fs::metadata(&origin).map_err(|error| error.to_string())?;
                if !meta.is_file() || entry.identity != identity(&meta) {
                    return Err("文件已替换或内容已变化，跳过旧定位".into());
                }
                let source = Source::read(
                    entry.id,
                    entry.path,
                    entry.rule,
                    None,
                    next.default_parse_zone.as_deref(),
                )?;
                if source.meta.as_ref().map(identity) != Some(entry.identity) {
                    return Err("来源在打开期间发生变化".into());
                }
                Ok(source)
            })();
            match loaded {
                Ok(source) => {
                    next.sources.push(Arc::new(source));
                }
                Err(error) => next
                    .warnings
                    .push(format!("{} · {error}", origin.display())),
            }
        }
        if next.sources.is_empty() {
            return Err(format!("无可用文件。{}", next.warnings.join("\n")));
        }
        for source in &self.sources {
            source
                .ctl
                .cancel
                .store(true, std::sync::atomic::Ordering::Relaxed)
        }
        for index in 0..next.sources.len() {
            next.launch(index)
        }
        *self = next;
        self.record_workspace(path);
        Ok(json!({"view":data.view,"status":self.status()}))
    }
}
