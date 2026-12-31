use crate::{
    Library, Result,
    settings::{self, AppSettings},
};
use serde_json::{Value, json};
use std::{
    ops::{Deref, DerefMut},
    path::{Path, PathBuf},
    sync::atomic::Ordering::Relaxed,
};

#[derive(Default)]
pub struct StartupArgs {
    pub paths: Vec<PathBuf>,
    pub stdin: bool,
    pub follow: bool,
}

pub fn parse_startup(args: impl IntoIterator<Item = impl Into<std::ffi::OsString>>) -> StartupArgs {
    let mut result = StartupArgs::default();
    let mut literal = false;
    for arg in args {
        let arg = arg.into();
        match arg.to_str() {
            _ if literal => result.paths.push(arg.into()),
            Some("--") => literal = true,
            Some("--stdin" | "-") => result.stdin = true,
            Some("--follow" | "-f") => result.follow = true,
            Some(value) if value.starts_with("-psn_") => {}
            _ => result.paths.push(arg.into()),
        }
    }
    result
}

pub struct Session {
    pub id: u64,
    pub title: String,
    pub library: Library,
}
impl Drop for Session {
    fn drop(&mut self) {
        for source in &self.library.sources {
            source.ctl.cancel.store(true, Relaxed)
        }
        for query in &mut self.library.queries {
            query.clear()
        }
    }
}
pub struct SessionManager {
    sessions: Vec<Session>,
    active_id: u64,
    serial: u64,
    limits: (usize, usize),
    default_parse_zone: String,
}
impl Default for SessionManager {
    fn default() -> Self {
        let config = settings::load().unwrap_or_default();
        if crate::privacy::privacy_config(Some(config.privacy.clone())).is_err() {
            crate::privacy::privacy_config(Some(Default::default())).unwrap();
        }
        let mut manager = Self {
            sessions: vec![],
            active_id: 0,
            serial: 0,
            limits: (config.live_max_rows, config.live_max_bytes),
            default_parse_zone: settings::resolve_parse_zone(&config.default_parse_zone),
        };
        manager.create_session(None).unwrap();
        manager
    }
}
impl SessionManager {
    pub fn open_cli(&mut self, paths: Vec<PathBuf>, follow: bool) {
        if !follow {
            self.add(paths);
            return;
        }
        let direct: std::collections::HashSet<_> = paths
            .iter()
            .filter(|path| path.is_file())
            .filter_map(|path| path.canonicalize().ok())
            .collect();
        self.add(paths);
        let targets: Vec<_> = self
            .sources
            .iter()
            .filter(|source| {
                source.managed.is_none()
                    && source.snapshot.is_none()
                    && !source.structured()
                    && direct.contains(&source.path)
            })
            .map(|source| source.id)
            .collect();
        for id in targets {
            if let Err(error) = self.follow(id, true) {
                self.warnings.push(format!("跟随来源 {id} 失败 · {error}"));
            }
        }
    }

    pub fn import(
        store: &std::sync::Mutex<Self>,
        paths: Vec<std::path::PathBuf>,
        first_ready: impl FnOnce(),
    ) -> Vec<u32> {
        let (instance, zone) = {
            let manager = store.lock().unwrap();
            let library = manager.active();
            (library.instance.clone(), library.default_parse_zone.clone())
        };
        let scanned = crate::LogPaths::scan(paths);
        let mut warnings = scanned.warnings;
        let rules = crate::presets::list_rule_templates().unwrap_or_else(|error| {
            warnings.push(error);
            vec![]
        });
        let mut pending = scanned.files.into_iter();
        let mut first = Some(first_ready);
        let mut added = Vec::new();
        loop {
            let limit = if first.is_some() { 16 } else { 96 };
            let mut batch = crate::LogPaths {
                files: pending.by_ref().take(limit).collect(),
                warnings: std::mem::take(&mut warnings),
                ..Default::default()
            };
            batch.prepare(&rules, zone.as_deref());
            {
                let mut manager = store.lock().unwrap();
                let Some(session) = manager
                    .sessions
                    .iter_mut()
                    .find(|session| std::sync::Arc::ptr_eq(&session.library.instance, &instance))
                else {
                    break;
                };
                added.extend(session.library.add_batch(batch, &rules));
            }
            if pending.len() == 0 {
                break;
            }
            if let Some(notify) = first.take() {
                notify();
            }
        }
        added
    }

    pub fn shutdown(&mut self) {
        self.sessions.clear()
    }
    fn index(&self, id: u64) -> Result<usize> {
        self.sessions
            .iter()
            .position(|s| s.id == id)
            .ok_or_else(|| "标签页已关闭".into())
    }
    pub fn active(&self) -> &Library {
        &self.sessions[self.index(self.active_id).unwrap()].library
    }
    pub fn active_mut(&mut self) -> &mut Library {
        let index = self.index(self.active_id).unwrap();
        &mut self.sessions[index].library
    }
    pub fn list_sessions(&self) -> Value {
        json!({"active":self.active_id,"sessions":self.sessions.iter().map(|s|json!({"id":s.id,"title":s.title,"count":s.library.sources.len(),"liveCount":s.library.streams.len()})).collect::<Vec<_>>()})
    }
    pub fn status(&mut self) -> Value {
        for session in &mut self.sessions {
            session.library.accept_discovered();
        }
        self.active_mut().status()
    }
    pub fn start_monitor(&mut self, ids: Vec<u32>, mode: &str, discover: bool) -> Result<Value> {
        let sources = self.active().selected_sources(&ids);
        if sources.len() != ids.len()
            || sources.is_empty()
            || sources.iter().any(|source| {
                source.snapshot.is_some() || source.managed.is_some() || source.structured()
            })
        {
            return Err("请选择可跟随的本地日志文件".into());
        }
        let mut library = Library {
            serial: self.active().serial,
            default_parse_zone: self.active().default_parse_zone.clone(),
            ..Default::default()
        };
        library.set_live_limits(self.limits.0, self.limits.1)?;
        library.monitor_files(&sources, mode, discover)?;
        self.serial += 1;
        self.active_id = self.serial;
        self.sessions.push(Session {
            id: self.serial,
            title: "实时日志".into(),
            library,
        });
        Ok(self.list_sessions())
    }
    pub fn create_session(&mut self, title: Option<String>) -> Result<Value> {
        let mut library = Library {
            track_recent: true,
            default_parse_zone: Some(self.default_parse_zone.clone()),
            ..Default::default()
        };
        library.set_live_limits(self.limits.0, self.limits.1)?;
        self.serial += 1;
        self.active_id = self.serial;
        let title = title
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| format!("标签页 {}", self.serial));
        self.sessions.push(Session {
            id: self.serial,
            title,
            library,
        });
        Ok(self.list_sessions())
    }
    pub fn fork_session(&mut self, title: String, ids: Vec<u32>) -> Result<Value> {
        let mut next = Vec::new();
        for source in &self.active().sources {
            if !ids.contains(&source.id) {
                continue;
            }
            let snapshot = if let Some(rows) = &source.snapshot {
                crate::Source::snapshot(
                    source.id,
                    source.path.clone(),
                    source.parser.clone(),
                    rows.clone(),
                )
            } else {
                source.check()?;
                crate::Source::read(
                    source.id,
                    source.path.clone(),
                    source.parser.rule.clone(),
                    source.managed.clone(),
                    self.active().default_parse_zone.as_deref(),
                )?
            };
            next.push(std::sync::Arc::new(snapshot));
        }
        if next.len() != ids.len() || next.is_empty() {
            return Err("来源已变更，请重新选择".into());
        }
        self.create_session(Some(title))?;
        let target = self.active_mut();
        target.serial = ids.into_iter().max().unwrap();
        target.sources = next;
        for (index, source) in target.sources.iter().enumerate() {
            if source.snapshot.is_none() {
                target.launch(index)
            }
        }
        Ok(self.list_sessions())
    }
    pub fn switch_session(&mut self, id: u64) -> Result<Value> {
        self.index(id)?;
        self.active_id = id;
        Ok(self.list_sessions())
    }
    pub fn rename_session(&mut self, id: u64, title: String) -> Result<Value> {
        if title.trim().is_empty() {
            return Err("请输入标签名".into());
        }
        let index = self.index(id)?;
        self.sessions[index].title = title.trim().into();
        Ok(self.list_sessions())
    }
    pub fn close_session(&mut self, id: u64) -> Result<Value> {
        let index = self.index(id)?;
        self.sessions.remove(index);
        if self.sessions.is_empty() {
            return self.create_session(None);
        }
        if self.active_id == id {
            self.active_id = self.sessions[index.min(self.sessions.len() - 1)].id
        }
        Ok(self.list_sessions())
    }
    pub fn apply_settings(&mut self, config: &AppSettings) -> Result<()> {
        crate::privacy::privacy_config(Some(config.privacy.clone()))?;
        self.limits = (config.live_max_rows, config.live_max_bytes);
        self.default_parse_zone = settings::resolve_parse_zone(&config.default_parse_zone);
        for session in &mut self.sessions {
            session
                .library
                .set_default_parse_zone(Some(self.default_parse_zone.clone()));
            session
                .library
                .set_live_limits(self.limits.0, self.limits.1)?;
        }
        Ok(())
    }
    pub fn open_recent(&mut self, path: &Path, kind: &str) -> Result<Value> {
        if !path.is_file() {
            return Err("文件不存在或已移动，可从最近打开中移除".into());
        }
        match kind {
            "workspace" => {
                let mut value = self.open_workspace(path)?;
                value["name"] = path
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .as_ref()
                    .into();
                Ok(value)
            }
            "file" => {
                let ids = self.add(vec![path.to_owned()]);
                if ids.is_empty() {
                    return Err("无法打开日志文件".into());
                }
                Ok(json!(ids))
            }
            _ => Err("无效的来源类型".into()),
        }
    }
}
impl Deref for SessionManager {
    type Target = Library;
    fn deref(&self) -> &Library {
        self.active()
    }
}
impl DerefMut for SessionManager {
    fn deref_mut(&mut self) -> &mut Library {
        self.active_mut()
    }
}
