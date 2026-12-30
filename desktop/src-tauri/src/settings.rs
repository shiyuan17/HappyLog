use crate::Result;
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
    time::SystemTime,
};

#[derive(Serialize, Deserialize, Clone)]
#[serde(default)]
pub struct AiSettings {
    pub enabled: bool,
    pub provider: String,
    pub endpoint: String,
    pub model: String,
    pub api_key: String,
    pub timeout_secs: u64,
}
impl Default for AiSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            provider: "ollama".into(),
            endpoint: "http://127.0.0.1:11434".into(),
            model: "qwen2.5-coder:7b".into(),
            api_key: String::new(),
            timeout_secs: 30,
        }
    }
}
#[derive(Serialize, Deserialize, Clone)]
#[serde(default)]
pub struct AppSettings {
    pub windows_font_mode: bool,
    pub font_family: String,
    pub font_size: u8,
    pub timezone: String,
    pub default_parse_zone: String,
    pub cache_dir: String,
    pub cache_quota_mib: u32,
    pub live_max_rows: usize,
    pub live_max_bytes: usize,
    pub language: String,
    pub ai: AiSettings,
    #[serde(default)]
    pub privacy: crate::PrivacyConfig,
}
impl Default for AppSettings {
    fn default() -> Self {
        Self {
            windows_font_mode: false,
            font_family: String::new(),
            font_size: 13,
            timezone: "local".into(),
            default_parse_zone: "local".into(),
            cache_dir: String::new(),
            cache_quota_mib: 2048,
            live_max_rows: 50000,
            live_max_bytes: 16 << 20,
            language: "zh-CN".into(),
            ai: Default::default(),
            privacy: Default::default(),
        }
    }
}
impl AppSettings {
    pub fn validate(&self) -> Result<()> {
        if !matches!(self.timezone.as_str(), "local" | "UTC") && utc_hours(&self.timezone).is_none()
        {
            return Err("时区无效".into());
        }
        if parse_zone(&self.default_parse_zone).is_none() {
            return Err("日志解析时区无效".into());
        }
        if !(11..=18).contains(&self.font_size)
            || !matches!(self.language.as_str(), "zh-CN" | "en-US")
        {
            return Err("字号或语言无效".into());
        }
        if !self.cache_dir.is_empty() && !Path::new(&self.cache_dir).is_dir() {
            return Err("缓存目录不存在".into());
        }
        if !(256..=65536).contains(&self.cache_quota_mib)
            || !(50000..=500000).contains(&self.live_max_rows)
            || !(16 << 20..=256 << 20).contains(&self.live_max_bytes)
        {
            return Err("缓存配额或实时缓冲上限无效".into());
        }
        if !matches!(self.ai.provider.as_str(), "ollama" | "openai_compat")
            || !(1..=300).contains(&self.ai.timeout_secs)
            || self.ai.model.trim().is_empty()
            || self.ai.api_key.contains(char::is_control)
            || (!self.ai.api_key.is_empty()
                && (self.ai.model.contains(&self.ai.api_key)
                    || self.ai.endpoint.contains(&self.ai.api_key)))
        {
            return Err("AI 配置无效".into());
        }
        crate::ai::endpoint(&self.ai)?;
        self.privacy.validate()?;
        Ok(())
    }
    pub fn public(&self) -> Value {
        let mut value = json!(self);
        value["ai"].as_object_mut().unwrap().remove("api_key");
        value["ai"]["has_api_key"] = (!self.ai.api_key.is_empty()).into();
        value
    }
}

fn utc_hours(setting: &str) -> Option<i16> {
    setting
        .strip_prefix("UTC")
        .filter(|v| v.starts_with(['+', '-']))
        .and_then(|v| v.parse().ok())
        .filter(|n| (-12..=14).contains(n))
}

fn parse_zone(setting: &str) -> Option<String> {
    match setting {
        "local" => Some(chrono::Local::now().offset().to_string()),
        "UTC" => Some("+00:00".into()),
        _ if matches!(setting.as_bytes(), [b'+' | b'-', _, _, b':', _, _]) => {
            setting.parse::<chrono::FixedOffset>().ok()?;
            Some(setting.to_owned())
        }
        _ => utc_hours(setting).map(|hours| format!("{hours:+03}:00")),
    }
}

pub fn resolve_parse_zone(setting: &str) -> String {
    parse_zone(setting).unwrap_or_else(|| "+00:00".into())
}

fn directory() -> Result<PathBuf> {
    std::env::var_os("HAPPYLOG_CONFIG_DIR")
        .map(PathBuf::from)
        .or_else(|| dirs::config_dir().map(|p| p.join("happylog")))
        .ok_or_else(|| "无法定位配置目录".into())
}
fn read<T: DeserializeOwned + Default>(name: &str) -> Result<T> {
    match fs::File::open(directory()?.join(name)) {
        Ok(file) => serde_json::from_reader(file).map_err(|_| format!("{name} 格式错误")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(T::default()),
        Err(e) => Err(e.to_string()),
    }
}
fn write(name: &str, value: &impl Serialize) -> Result<()> {
    let dir = directory()?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let mut tmp = tempfile::NamedTempFile::new_in(&dir).map_err(|e| e.to_string())?;
    serde_json::to_writer_pretty(&mut tmp, value).map_err(|_| "无法保存配置")?;
    tmp.as_file().sync_all().map_err(|e| e.to_string())?;
    tmp.persist(dir.join(name)).map_err(|e| e.to_string())?;
    Ok(())
}
pub fn load() -> Result<AppSettings> {
    read("settings.json")
}
pub fn get_settings() -> Result<Value> {
    Ok(load()?.public())
}
static SETTINGS: Mutex<()> = Mutex::new(());
pub fn save_settings(patch: Value) -> Result<Value> {
    let _guard = SETTINGS.lock().unwrap();
    let mut value = json!(load()?);
    for (key, item) in patch.as_object().ok_or("设置必须是对象")? {
        if key == "ai" {
            for (field, val) in item.as_object().ok_or("AI 设置无效")? {
                if field != "api_key" || !val.is_null() {
                    value[key][field] = val.clone()
                }
            }
        } else {
            value[key] = item.clone()
        }
    }
    let config: AppSettings = serde_json::from_value(value).map_err(|_| "设置值无效")?;
    config.validate()?;
    write("settings.json", &config)?;
    Ok(config.public())
}
pub fn reset_settings() -> Result<Value> {
    let _guard = SETTINGS.lock().unwrap();
    let config = AppSettings::default();
    write("settings.json", &config)?;
    Ok(config.public())
}
pub(crate) fn cache_file() -> std::io::Result<(tempfile::NamedTempFile, u64)> {
    let config = load().unwrap_or_default();
    let file = if config.cache_dir.is_empty() {
        tempfile::NamedTempFile::new()?
    } else {
        tempfile::NamedTempFile::new_in(config.cache_dir)?
    };
    Ok((file, u64::from(config.cache_quota_mib) << 20))
}

#[derive(Serialize, Deserialize)]
pub struct RecentItem {
    pub path: PathBuf,
    pub name: String,
    pub kind: String,
    pub opened_at: u64,
}
static RECENT: Mutex<()> = Mutex::new(());
pub fn recent_items() -> Result<Vec<RecentItem>> {
    read("recent.json")
}
pub fn remember(paths: &[PathBuf], kind: &str) -> Result<()> {
    if paths.is_empty() {
        return Ok(());
    }
    let _guard = RECENT.lock().unwrap();
    let mut items = recent_items()?;
    for path in paths {
        let path = std::path::absolute(path).map_err(|e| e.to_string())?;
        items.retain(|item| item.path != path);
        let name = path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        let opened_at = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        items.insert(
            0,
            RecentItem {
                path,
                name,
                kind: kind.into(),
                opened_at,
            },
        );
        items.truncate(20);
    }
    write("recent.json", &items)
}
pub fn remove_recent(path: &Path) -> Result<()> {
    let _guard = RECENT.lock().unwrap();
    let mut items = recent_items()?;
    items.retain(|item| item.path != path);
    write("recent.json", &items)
}
pub fn clear_recent() -> Result<()> {
    let _guard = RECENT.lock().unwrap();
    write("recent.json", &Vec::<RecentItem>::new())
}
