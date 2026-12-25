use crate::{Library, Result, Rule};
use serde_json::{Value, json};
use std::{
    path::PathBuf,
    process::{Command, Stdio},
};

pub trait StreamProvider: Sync {
    fn id(&self) -> &'static str;
    fn name(&self) -> &'static str;
    fn description(&self) -> &'static str;
    fn available(&self) -> bool;
    fn discover(&self, options: &Value) -> Result<Value>;
    fn build_command(&self, target: &Value) -> Result<Command>;
}
#[derive(Clone, Copy)]
enum Builtin {
    Docker,
    Kubernetes,
    System,
    Ssh,
}
use Builtin::*;
const ALL: [Builtin; 4] = [Docker, Kubernetes, System, Ssh];
impl Builtin {
    fn cli(self) -> &'static str {
        match self {
            Docker => "docker",
            Kubernetes => "kubectl",
            Ssh => "ssh",
            System if cfg!(target_os = "macos") => "log",
            System if cfg!(target_os = "linux") => "journalctl",
            System => "",
        }
    }
    fn executable(self) -> Option<PathBuf> {
        let name = self.cli();
        if name.is_empty() {
            return None;
        }
        let path = std::env::var_os("PATH")?;
        std::env::split_paths(&path)
            .filter(|dir| dir.is_absolute())
            .map(|dir| dir.join(format!("{name}{}", std::env::consts::EXE_SUFFIX)))
            .find(|file| file.is_file())
    }
    fn command(self) -> Command {
        let mut command = Command::new(self.executable().unwrap_or_else(|| self.cli().into()));
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        command.stdin(Stdio::null());
        command
    }
}
fn field<'a>(value: &'a Value, name: &str) -> &'a str {
    value[name].as_str().unwrap_or("").trim_matches(' ')
}
fn identifier<'a>(value: &'a str, extra: &str) -> Result<&'a str> {
    if value.is_empty()
        || value.starts_with('-')
        || !value
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ".-".contains(ch) || extra.contains(ch))
    {
        return Err("目标名称无效".into());
    }
    Ok(value)
}
fn namespace(command: &mut Command, value: &Value) -> Result<()> {
    let ns = field(value, "namespace");
    if !ns.is_empty() {
        command.args(["-n", identifier(ns, "")?]);
    }
    Ok(())
}
pub fn quote_remote(path: &str) -> Result<String> {
    if path.trim().is_empty()
        || path.starts_with('-')
        || path.contains(char::is_control)
        || path.contains([';', '|'])
    {
        return Err("远程路径无效".into());
    }
    Ok(format!("'{}'", path.replace('\'', "'\\''")))
}
pub fn ssh_hosts() -> Result<Vec<String>> {
    let path = std::env::var_os("HAPPYLOG_SSH_CONFIG")
        .map(PathBuf::from)
        .or_else(|| dirs::home_dir().map(|dir| dir.join(".ssh/config")))
        .ok_or("找不到 SSH 配置目录")?;
    let config = match std::fs::read_to_string(path) {
        Ok(value) => value,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
        Err(_) => return Err("无法读取 SSH 配置".into()),
    };
    let mut hosts = Vec::new();
    for line in config.lines() {
        let mut parts = line
            .split('#')
            .next()
            .unwrap_or("")
            .split([' ', '\t', '='])
            .filter(|part| !part.is_empty());
        if parts
            .next()
            .is_some_and(|key| key.eq_ignore_ascii_case("Host"))
        {
            for alias in parts {
                let alias = alias.trim_matches('"');
                if identifier(alias, "_@").is_ok() && !hosts.iter().any(|item| item == alias) {
                    hosts.push(alias.to_owned())
                }
            }
        }
    }
    Ok(hosts)
}
fn ssh(command: &mut Command, options: &Value) -> Result<()> {
    if options.get("password").is_some() {
        return Err("仅支持本机 SSH 密钥".into());
    }
    let host = identifier(options["host"].as_str().unwrap_or_default(), "_@:")?;
    if let Some((user, address)) = host.split_once('@') {
        identifier(user, "_")?;
        identifier(address, "_:")?;
    }
    command.args([
        "-o",
        "BatchMode=yes",
        "-o",
        "PreferredAuthentications=publickey",
        "-o",
        "ConnectTimeout=8",
    ]);
    let port = match &options["port"] {
        Value::Null => None,
        Value::String(text) if text.is_empty() => None,
        Value::String(text) if text.bytes().all(|byte| byte.is_ascii_digit()) => {
            Some(text.parse::<u16>().map_err(|_| "端口无效")?)
        }
        value => Some(
            value
                .as_u64()
                .and_then(|number| u16::try_from(number).ok())
                .ok_or("端口无效")?,
        ),
    };
    if let Some(port) = port {
        if port == 0 {
            return Err("端口无效".into());
        }
        command.arg("-p").arg(port.to_string());
    }
    command.args(["--", host]);
    Ok(())
}
fn output(command: &mut Command) -> Result<String> {
    let data = command
        .output()
        .map_err(|_| "无法启动 CLI，请检查安装与 PATH")?;
    if !data.status.success() {
        return Err("发现失败，请检查 CLI 配置、目标与访问权限".into());
    }
    Ok(String::from_utf8_lossy(&data.stdout).into_owned())
}
impl StreamProvider for Builtin {
    fn id(&self) -> &'static str {
        match self {
            Docker => "docker",
            Kubernetes => "kubernetes",
            System => "system",
            Ssh => "ssh",
        }
    }
    fn name(&self) -> &'static str {
        match self {
            Docker => "Docker 容器",
            Kubernetes => "Kubernetes Pod",
            System => "系统日志",
            Ssh => "SSH 远程",
        }
    }
    fn description(&self) -> &'static str {
        match self {
            Docker => "需要 Docker CLI 和运行中的引擎",
            Kubernetes => "需要 kubectl 和当前集群配置",
            System if cfg!(windows) => "Windows 请使用内置本机事件通道订阅（EVTX/Channels）",
            System => "需要 journalctl (Linux) 或 log (macOS)",
            Ssh => "需要 OpenSSH 和本机密钥",
        }
    }
    fn available(&self) -> bool {
        self.executable().is_some()
    }
    fn discover(&self, options: &Value) -> Result<Value> {
        let mut command = self.command();
        let mut items = vec![];
        match self {
            Docker => {
                let data = output(command.args([
                    "ps",
                    "--format",
                    "{{.ID}}\t{{.Names}}\t{{.Image}}\t{{.Status}}",
                ]))?;
                for line in data.lines() {
                    let parts: Vec<_> = line.split('\t').collect();
                    if let [id, name, image, status] = parts[..] {
                        items.push(json!({"id":id,"name":name,"image":image,"status":status}))
                    }
                }
            }
            Kubernetes => {
                command.args(["get", "pods", "-o", "json"]);
                namespace(&mut command, options)?;
                let data: Value = serde_json::from_str(&output(&mut command)?)
                    .map_err(|_| "无法解析 Pod 列表")?;
                for pod in data["items"].as_array().ok_or("缺少 Pod 列表")? {
                    let containers: Vec<_> = pod["spec"]["containers"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(|item| item["name"].as_str())
                        .collect();
                    items.push(json!({"name":pod["metadata"]["name"],"containers":containers}))
                }
            }
            System => {
                if !self.available() {
                    return Err(self.description().into());
                }
                items.push(json!({"name":self.cli()}))
            }
            Ssh if options.get("password").is_some() => return Err("仅支持本机 SSH 密钥".into()),
            Ssh if options.get("host").is_none() || options["host"] == "" => {
                return Ok(json!(ssh_hosts()?));
            }
            Ssh => {
                ssh(&mut command, options)?;
                let dir = quote_remote(field(options, "dir"))?;
                let data = output(command.args(["ls", "-1Ap", &dir]))?;
                items.extend(data.lines().map(|name| json!(name)));
            }
        }
        Ok(json!(items))
    }
    fn build_command(&self, target: &Value) -> Result<Command> {
        let mut command = self.command();
        let count = target
            .get("tail")
            .map_or(Some(200), Value::as_u64)
            .filter(|count| *count <= 500000)
            .ok_or("尾部行数无效")?
            .to_string();
        let container = field(target, "container");
        match self {
            Docker => {
                command.args(["logs", "-f", "--tail", &count, identifier(container, "_")?]);
            }
            Kubernetes => {
                command.args(["logs", "-f", "--tail", &count]);
                namespace(&mut command, target)?;
                command.arg(identifier(field(target, "pod"), "")?);
                if !container.is_empty() {
                    command.args(["-c", identifier(container, "")?]);
                }
            }
            System if cfg!(target_os = "linux") => {
                command.args(["-f", "-n", &count]);
                let unit = field(target, "unit");
                if !unit.is_empty() {
                    command.args(["-u", identifier(unit, "_@:")?]);
                }
            }
            System if cfg!(target_os = "macos") => {
                command.arg("stream");
                let predicate = field(target, "predicate");
                if predicate.contains(char::is_control) {
                    return Err("无效的谓词".into());
                }
                if !predicate.is_empty() {
                    command.args(["--predicate", predicate]);
                }
            }
            System => return Err(self.description().into()),
            Ssh => {
                ssh(&mut command, target)?;
                command.args([
                    "tail",
                    "-n",
                    &count,
                    "-F",
                    &quote_remote(field(target, "path"))?,
                ]);
            }
        }
        Ok(command)
    }
}
pub fn provider(id: &str) -> Result<&'static dyn StreamProvider> {
    ALL.iter()
        .find(|item| item.id() == id)
        .map(|item| item as &dyn StreamProvider)
        .ok_or_else(|| "未知日志源".into())
}
pub fn list_providers() -> Value {
    json!(ALL.iter().map(|item|json!({"id":item.id(),"name":item.name(),"description":item.description(),"available":item.available()})).collect::<Vec<_>>())
}
pub fn discover_provider(id: &str, options: Option<Value>) -> Result<Value> {
    let item = provider(id)?;
    if !item.available()
        && !(id == "ssh"
            && options
                .as_ref()
                .is_none_or(|value| field(value, "host").is_empty()))
    {
        return Err(item.description().into());
    }
    item.discover(&options.unwrap_or_default())
}
pub fn attach_provider(library: &mut Library, id: &str, target: Value) -> Result<u32> {
    let item = provider(id)?;
    if !item.available() {
        return Err(item.description().into());
    }
    let mut command = item.build_command(&target)?;
    let child = command
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|_| "启动日志源失败")?;
    let label = ["pod", "container", "host", "unit"]
        .iter()
        .map(|key| field(&target, key))
        .find(|value| !value.is_empty())
        .unwrap_or("live");
    library.pipe_child(format!("{} · {label}", item.name()), Rule::default(), child)
}
