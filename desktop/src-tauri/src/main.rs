#![cfg_attr(
    not(any(debug_assertions, feature = "verify")),
    windows_subsystem = "windows"
)]

use happylog::session::{StartupArgs, parse_startup};
use happylog::{
    ExportPlan, ExportRequest, ExportStatus, Query, Rule, SessionManager, ai, masked, providers,
    settings,
};
use serde_json::Value;
use std::{
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering::Relaxed},
    },
};
use tauri::{AppHandle, DragDropEvent, Emitter, Manager, State, WindowEvent};

#[cfg(windows)]
mod windows_picker;
#[cfg(windows)]
mod windows_startup;

type Store = Mutex<SessionManager>;

#[tauri::command]
fn list_sessions(state: State<Store>) -> Value {
    state.lock().unwrap().list_sessions()
}
#[tauri::command]
fn create_session(state: State<Store>, title: Option<String>) -> Result<Value, String> {
    state.lock().unwrap().create_session(title)
}
#[tauri::command]
fn switch_session(state: State<Store>, id: u64) -> Result<Value, String> {
    state.lock().unwrap().switch_session(id)
}
#[tauri::command]
fn close_session(state: State<Store>, id: u64) -> Result<Value, String> {
    state.lock().unwrap().close_session(id)
}
#[tauri::command]
fn rename_session(state: State<Store>, id: u64, title: String) -> Result<Value, String> {
    state.lock().unwrap().rename_session(id, title)
}
#[tauri::command]
fn get_settings() -> Result<Value, String> {
    settings::get_settings()
}
#[tauri::command]
fn save_settings(state: State<Store>, patch: Value) -> Result<Value, String> {
    let mut manager = state.lock().unwrap();
    let result = settings::save_settings(patch)?;
    manager.apply_settings(&settings::load()?)?;
    Ok(result)
}
#[tauri::command]
fn reset_settings(state: State<Store>) -> Result<Value, String> {
    let mut manager = state.lock().unwrap();
    let result = settings::reset_settings()?;
    manager.apply_settings(&settings::AppSettings::default())?;
    Ok(result)
}
#[tauri::command]
fn recent_items() -> Result<Vec<settings::RecentItem>, String> {
    settings::recent_items()
}
#[tauri::command]
fn clear_recent() -> Result<(), String> {
    settings::clear_recent()
}
#[tauri::command]
fn remove_recent(path: PathBuf) -> Result<(), String> {
    settings::remove_recent(&path)
}
#[tauri::command]
async fn open_recent(
    state: State<'_, Store>,
    path: PathBuf,
    kind: String,
) -> Result<Value, String> {
    state.lock().unwrap().open_recent(&path, &kind)
}
#[tauri::command]
fn list_providers() -> Value {
    providers::list_providers()
}
#[tauri::command]
async fn discover_provider(provider: String, options: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || providers::discover_provider(&provider, options))
        .await
        .map_err(|_| "发现任务失败")?
}
#[tauri::command]
async fn attach_provider(
    state: State<'_, Store>,
    provider: String,
    target: Value,
) -> Result<u32, String> {
    providers::attach_provider(&mut state.lock().unwrap(), &provider, target)
}
#[tauri::command]
async fn ai_prepare(request: ai::AiPrepareRequest) -> Result<Value, String> {
    ai::ai_prepare(request)
}
#[tauri::command]
async fn ai_execute(request: ai::AiExecuteRequest) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || ai::ai_execute(request))
        .await
        .map_err(|_| "模型调用失败")?
}

#[derive(Default)]
struct OpenFiles(Mutex<Vec<StartupArgs>>);
fn enqueue(app: &AppHandle, request: StartupArgs) {
    if let Some(window) = app.get_webview_window("main")
        && window.is_visible().unwrap_or(false)
    {
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
    if !request.paths.is_empty() {
        app.state::<OpenFiles>().0.lock().unwrap().push(request);
        let _ = app.emit("happylog://open-files", ());
    }
}
#[tauri::command]
async fn receive_files(
    state: State<'_, Store>,
    queue: State<'_, OpenFiles>,
) -> Result<Value, String> {
    let pending = std::mem::take(&mut *queue.0.lock().unwrap());
    if pending.is_empty() {
        return Ok(Value::Null);
    }
    let mut manager = state.lock().unwrap();
    let mut views = serde_json::Map::new();
    let mut errors = Vec::new();
    for StartupArgs { paths, follow, .. } in pending {
        let (workspaces, logs): (Vec<_>, Vec<_>) = paths.into_iter().partition(|path| {
            path.extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("happylog"))
        });
        for path in workspaces {
            let id = manager.create_session(None)?["active"].as_u64().unwrap();
            match manager.open_recent(&path, "workspace") {
                Ok(view) => {
                    views.insert(id.to_string(), view);
                }
                Err(error) => {
                    manager.close_session(id)?;
                    errors.push(error)
                }
            }
        }
        if !logs.is_empty() {
            manager.create_session(None)?;
            manager.open_cli(logs, follow);
        }
    }
    Ok(serde_json::json!({"tabs":manager.list_sessions(),"views":views,"errors":errors}))
}

#[tauri::command]
fn mask_timeline(entries: Vec<[String; 3]>) -> Vec<[String; 3]> {
    entries
        .into_iter()
        .map(|entry| {
            entry.map(|text| happylog::privacy::clean_strict(&happylog::strip_ansi(&text)))
        })
        .collect()
}
#[tauri::command]
fn validate_expression(expression: String) -> Value {
    match happylog::filter::validate(&expression) {
        Ok(pipeline) => serde_json::json!({"ok":true,"has_pipeline":pipeline}),
        Err(error) => {
            serde_json::json!({"ok":false,"start":error.start,"end":error.end,"message":error.message})
        }
    }
}
#[tauri::command]
async fn facet_values(
    state: State<'_, Store>,
    token: u64,
    field: String,
    prefix: String,
    limit: Option<usize>,
) -> Result<Value, String> {
    let read = state.lock().unwrap().prepare_facets(token)?;
    tauri::async_runtime::spawn_blocking(move || read(&field, &prefix, limit.unwrap_or(50)))
        .await
        .map_err(|error| error.to_string())?
}
#[derive(Default)]
struct MetricTasks(Mutex<std::collections::HashMap<u64, Arc<AtomicBool>>>);

#[tauri::command]
fn cancel_metrics(tasks: State<MetricTasks>, task_id: u64) {
    if let Some(flag) = tasks.0.lock().unwrap().get(&task_id) {
        flag.store(true, Relaxed);
    }
}

#[tauri::command]
async fn query_metrics(
    state: State<'_, Store>,
    tasks: State<'_, MetricTasks>,
    task_id: Option<u64>,
    token: u64,
    field: Option<String>,
    group_by: Option<String>,
    top_n: Option<usize>,
) -> Result<Value, String> {
    let plan = state.lock().unwrap().prepare_metrics(token)?;
    let cancelled = Arc::new(AtomicBool::new(false));
    if let Some(id) = task_id {
        tasks.0.lock().unwrap().insert(id, cancelled.clone());
    }
    let response = tauri::async_runtime::spawn_blocking(move || {
        plan.run(
            field.as_deref().unwrap_or("duration"),
            group_by.as_deref(),
            top_n.unwrap_or(10),
            &cancelled,
        )
    })
    .await;
    if let Some(id) = task_id {
        tasks.0.lock().unwrap().remove(&id);
    }
    response.map_err(|error| error.to_string())?
}
#[tauri::command]
fn fork_session(state: State<Store>, title: String, ids: Vec<u32>) -> Result<Value, String> {
    state.lock().unwrap().fork_session(title, ids)
}
#[tauri::command]
async fn trace_content(state: State<'_, Store>, token: u64, copy: bool) -> Result<Value, String> {
    let read = state.lock().unwrap().prepare_trace_content(token)?;
    tauri::async_runtime::spawn_blocking(move || read(copy))
        .await
        .map_err(|error| error.to_string())?
}
#[derive(Default)]
struct Comparisons(Mutex<std::collections::HashMap<u64, Arc<ExportStatus>>>);
#[tauri::command]
fn stop_compare(tasks: State<Comparisons>, job: u64, inspect: Option<bool>) -> usize {
    let tasks = tasks.0.lock().unwrap();
    if let Some(status) = tasks.get(&job) {
        if inspect != Some(true) {
            status.cancel.store(true, Relaxed)
        }
        return status.written.load(Relaxed);
    }
    0
}
#[tauri::command]
async fn compare_logs(
    state: State<'_, Store>,
    request: happylog::CompareRequest,
    tasks: State<'_, Comparisons>,
    job: Option<u64>,
) -> Result<Value, String> {
    let compare = state.lock().unwrap().comparison(request);
    let status = Arc::new(ExportStatus::default());
    if let Some(key) = job {
        tasks.0.lock().unwrap().insert(key, status.clone());
    }
    let result =
        tauri::async_runtime::spawn_blocking(move || compare(&status.cancel, &status.written))
            .await;
    if let Some(key) = job {
        tasks.0.lock().unwrap().remove(&key);
    }
    result.map_err(|error| error.to_string())?
}
#[tauri::command]
fn live_config(
    state: State<Store>,
    max_rows: Option<usize>,
    max_bytes: Option<usize>,
) -> Result<Value, String> {
    state.lock().unwrap().live_config(max_rows, max_bytes)
}
#[tauri::command]
async fn refresh_live_query(state: State<'_, Store>, token: u64) -> Result<Value, String> {
    state.lock().unwrap().refresh_live_query(token)
}
#[tauri::command]
async fn export_analysis(
    state: State<'_, Store>,
    token: u64,
    format: String,
) -> Result<Option<usize>, String> {
    let Some(file) = rfd::AsyncFileDialog::new()
        .set_file_name(format!("HappyLog-analysis.{format}"))
        .save_file()
        .await
    else {
        return Ok(None);
    };
    state
        .lock()
        .unwrap()
        .export_analysis(token, file.path(), &format)
        .map(Some)
}
#[tauri::command]
async fn export_report(
    state: State<'_, Store>,
    request: happylog::ReportRequest,
) -> Result<Option<Value>, String> {
    let Some(file) = rfd::AsyncFileDialog::new()
        .set_file_name(format!("HappyLog-report.{}", request.format))
        .save_file()
        .await
    else {
        return Ok(None);
    };
    state
        .lock()
        .unwrap()
        .export_report(request, file.path())
        .map(Some)
}
#[derive(Default)]
struct Packs(Mutex<std::collections::HashMap<u64, PackTask>>);
type PackTask = (Arc<ExportStatus>, Option<happylog::Evidence>);
#[tauri::command]
async fn prepare_pack(
    state: State<'_, Store>,
    packs: State<'_, Packs>,
    job: u64,
    request: happylog::EvidenceRequest,
) -> Result<Value, String> {
    let prepare = state.lock().unwrap().evidence_job(request)?;
    let status = Arc::new(ExportStatus::default());
    packs.0.lock().unwrap().insert(job, (status.clone(), None));
    let result = tauri::async_runtime::spawn_blocking(move || prepare(&status))
        .await
        .map_err(|error| error.to_string())
        .and_then(|value| value);
    let pack = match result {
        Ok(pack) => pack,
        Err(error) => {
            packs.0.lock().unwrap().remove(&job);
            return Err(error);
        }
    };
    let mut slots = packs.0.lock().unwrap();
    let slot = slots.get_mut(&job).ok_or("任务已取消")?;
    let preview = pack.preview.clone();
    slot.1 = Some(pack);
    Ok(preview)
}
#[tauri::command]
fn pack_status(packs: State<Packs>, job: u64, cancel: bool) -> usize {
    let mut slots = packs.0.lock().unwrap();
    if cancel {
        if let Some((status, _)) = slots.remove(&job) {
            status.cancel.store(true, Relaxed)
        }
        return 0;
    }
    slots
        .get(&job)
        .map_or(0, |(status, _)| status.written.load(Relaxed))
}
#[tauri::command]
async fn write_pack(
    packs: State<'_, Packs>,
    job: u64,
    date: String,
) -> Result<Option<usize>, String> {
    let stamp = date
        .chars()
        .filter(|item| item.is_ascii_digit() || *item == '-')
        .take(15)
        .collect::<String>();
    let Some(file) = rfd::AsyncFileDialog::new()
        .set_file_name(format!("HappyLog-故障排查-{stamp}.zip"))
        .save_file()
        .await
    else {
        return Ok(None);
    };
    let (status, pack) = {
        let mut slots = packs.0.lock().unwrap();
        let (status, slot) = slots.get_mut(&job).ok_or("快照已失效")?;
        status.written.store(0, Relaxed);
        (status.clone(), slot.take().ok_or("请重新预览")?)
    };
    let result =
        tauri::async_runtime::spawn_blocking(move || pack.save(file.path(), &status)).await;
    packs.0.lock().unwrap().remove(&job);
    result.map_err(|error| error.to_string())?.map(Some)
}

#[derive(Default)]
struct Transfer {
    plan: Mutex<(u64, Option<ExportPlan>)>,
    status: Mutex<Arc<ExportStatus>>,
}

#[tauri::command]
async fn prepare_export(
    state: State<'_, Store>,
    transfer: State<'_, Transfer>,
    request: ExportRequest,
    ranges: Option<Vec<[usize; 2]>>,
    chronological: Option<bool>,
) -> Result<Value, String> {
    let version = {
        let mut slot = transfer.plan.lock().unwrap();
        slot.0 += 1;
        slot.1 = None;
        slot.0
    };
    let mut plan = state.lock().unwrap().export_plan(request)?;
    if let Some(ranges) = ranges {
        plan = plan.select_ranges(ranges, chronological.unwrap_or(false))?;
    }
    let mut preview = plan.preview()?;
    let mut slot = transfer.plan.lock().unwrap();
    if slot.0 != version {
        return Err("导出范围已变化，请重新预览".into());
    }
    preview["version"] = version.into();
    slot.1 = Some(plan);
    Ok(preview)
}
#[tauri::command]
fn export_progress(transfer: State<Transfer>, cancel: bool) -> usize {
    let status = transfer.status.lock().unwrap().clone();
    if cancel {
        status.cancel.store(true, Relaxed);
        let mut slot = transfer.plan.lock().unwrap();
        slot.0 += 1;
        slot.1 = None;
    }
    status.written.load(Relaxed)
}
#[tauri::command]
fn storage(state: State<Store>) -> Value {
    state.lock().unwrap().storage()
}

#[tauri::command]
async fn write_export(
    transfer: State<'_, Transfer>,
    version: u64,
    jsonl: bool,
    format: Option<String>,
    columns: Option<Vec<String>>,
    original: bool,
) -> Result<Option<usize>, String> {
    let status = Arc::new(ExportStatus::default());
    *transfer.status.lock().unwrap() = status.clone();
    let extension = match format.as_deref() {
        Some("raw") => "log",
        Some(other) => other,
        None if jsonl => "jsonl",
        None => "txt",
    };
    let Some(file) = rfd::AsyncFileDialog::new()
        .set_title("导出到新文件")
        .set_file_name(format!("HappyLog.{extension}"))
        .save_file()
        .await
    else {
        return Ok(None);
    };
    let plan = {
        let mut slot = transfer.plan.lock().unwrap();
        if slot.0 != version {
            return Err("导出范围已变化，请重新预览".into());
        }
        slot.1.take().ok_or("请重新预览导出范围")?
    };
    let (plan, result) = tauri::async_runtime::spawn_blocking(move || {
        let result = plan.save_format(
            file.path(),
            format
                .as_deref()
                .unwrap_or(if jsonl { "jsonl" } else { "txt" }),
            columns,
            original,
            &status,
        );
        (plan, result)
    })
    .await
    .map_err(|error| error.to_string())?;
    if result.is_err() {
        let mut slot = transfer.plan.lock().unwrap();
        if slot.0 == version {
            slot.1 = Some(plan);
        }
    }
    result.map(Some)
}

#[tauri::command]
async fn pending_matches(state: State<'_, Store>, query: Query) -> Result<Value, String> {
    state.lock().unwrap().pending_matches(query)
}

#[tauri::command]
async fn stream(
    state: State<'_, Store>,
    id: u32,
    action: String,
    channel: Option<String>,
) -> Result<(), String> {
    match action.as_str() {
        "history" | "new" => state.lock().unwrap().follow(id, action == "history"),
        "windows" | "windows_history" => {
            #[cfg(windows)]
            {
                state
                    .lock()
                    .unwrap()
                    .subscribe(channel.unwrap_or_default(), action == "windows_history")
                    .map(|_| ())
            }
            #[cfg(not(windows))]
            {
                let _ = channel;
                Err("本机通道订阅仅适用于 Windows，可直接打开导出的 EVTX".into())
            }
        }
        "record" => {
            let xml = channel.as_deref() == Some("xml");
            let Some(file) = rfd::AsyncFileDialog::new()
                .set_title("选择新文件 · 录制内容包含原始日志")
                .set_file_name(if xml { "events.xml" } else { "happylog.log" })
                .save_file()
                .await
            else {
                return Ok(());
            };
            state
                .lock()
                .unwrap()
                .stream_action(id, &action, Some(file.path().to_owned()))
        }
        _ => state.lock().unwrap().stream_action(id, &action, None),
    }
}

#[tauri::command]
fn search(app: AppHandle, state: State<Store>, token: u64, query: Query) -> Result<(), String> {
    state
        .lock()
        .unwrap()
        .search_with_notify(token, query, move || {
            let _ = app.emit("happylog://query-ready", token);
        })
}
#[tauri::command]
fn poll_query(state: State<Store>, token: u64) -> Result<Value, String> {
    state.lock().unwrap().poll_query(token).map(masked)
}
#[tauri::command]
fn cancel_query(state: State<Store>, token: u64) {
    state.lock().unwrap().cancel_query(token)
}
#[tauri::command]
async fn query_page(
    state: State<'_, Store>,
    token: u64,
    start: usize,
    hit: Option<usize>,
) -> Result<Value, String> {
    query_window(state, token, start, 64, hit, None, None, None).await
}
#[tauri::command]
#[expect(clippy::too_many_arguments, reason = "Tauri window arguments")]
async fn query_window(
    state: State<'_, Store>,
    token: u64,
    start: usize,
    limit: usize,
    hit: Option<usize>,
    columns: Option<Vec<String>>,
    reuse_epoch: Option<(u64, u64)>,
    kv: Option<bool>,
) -> Result<Value, String> {
    let request = state.lock().unwrap().reader_query(token)?;
    let table = columns.is_some();
    let (request, page) = tauri::async_runtime::spawn_blocking(move || {
        let page = request.read(
            start,
            limit,
            hit,
            columns.as_deref(),
            reuse_epoch,
            kv == Some(true),
        );
        (request, page)
    })
    .await
    .map_err(|err| err.to_string())?;
    if !state.lock().unwrap().current_reader_query(&request) {
        return Err("读取窗口已更新".into());
    }
    let mut page = page?;
    if table && page["reuse"] != true {
        for row in page["rows"].as_array_mut().unwrap() {
            if row["message"].as_str().is_some_and(|text| text.len() >= 32) {
                if row["fields"]["message"] == row["message"] {
                    row["fields"].as_object_mut().unwrap().remove("message");
                    row["sameField"] = Value::Bool(true);
                }
                if row["message"] == row["raw"] {
                    row.as_object_mut().unwrap().remove("message");
                    row["sameRaw"] = Value::Bool(true);
                }
            }
        }
    }
    Ok(page)
}

use happylog::{
    PrivacyConfig,
    presets::{self, RuleTemplate},
};

#[tauri::command]
fn privacy_config(
    state: State<Store>,
    config: Option<PrivacyConfig>,
) -> Result<PrivacyConfig, String> {
    let _guard = state.lock().unwrap();
    let previous = happylog::privacy_config(None)?;
    let Some(config) = config else {
        return Ok(previous);
    };
    let saved = happylog::privacy_config(Some(config))?;
    if let Err(error) = settings::save_settings(serde_json::json!({"privacy": saved})) {
        happylog::privacy_config(Some(previous))?;
        return Err(format!("无法保存脱敏设置：{error}"));
    }
    Ok(saved)
}
#[tauri::command]
fn reveal_event(state: State<Store>, id: u32, line: u64) -> Result<Value, String> {
    state.lock().unwrap().reveal_event(id, line)
}
#[tauri::command]
fn paste_log(state: State<Store>, title: Option<String>, content: String) -> Result<u32, String> {
    state.lock().unwrap().add_paste(title, content)
}
#[tauri::command]
fn list_presets() -> Vec<&'static str> {
    presets::list_presets()
}
#[tauri::command]
fn list_rule_templates() -> Result<Vec<RuleTemplate>, String> {
    presets::list_rule_templates()
}
#[tauri::command]
fn save_rule_template(template: RuleTemplate) -> Result<(), String> {
    presets::save_rule_template(template)
}
#[tauri::command]
fn delete_rule_template(name: String) -> Result<(), String> {
    presets::delete_rule_template(&name)
}

fn import_paths(app: &AppHandle, paths: Vec<PathBuf>) -> Vec<u32> {
    SessionManager::import(&app.state::<Store>(), paths, || {
        let _ = app.emit("happylog://first-batch", ());
    })
}

#[tauri::command]
async fn choose_folder(window: tauri::WebviewWindow) -> Result<Vec<u32>, String> {
    choose_logs(window, true).await
}

#[tauri::command]
async fn choose(window: tauri::WebviewWindow) -> Result<Vec<u32>, String> {
    choose_logs(window, false).await
}

async fn choose_logs(window: tauri::WebviewWindow, folder: bool) -> Result<Vec<u32>, String> {
    #[cfg(windows)]
    let paths = windows_picker::pick(&window, folder).await?;
    #[cfg(not(windows))]
    let paths = {
        let picker = rfd::AsyncFileDialog::new().set_parent(&window);
        let files = if folder {
            picker
                .set_title("打开日志文件夹（含子文件夹）")
                .pick_folder()
                .await
                .map(|file| vec![file])
        } else {
            picker.set_title("打开日志").pick_files().await
        };
        files
            .into_iter()
            .flatten()
            .map(|file| file.path().to_owned())
            .collect::<Vec<_>>()
    };
    if paths.is_empty() {
        return Ok(vec![]);
    }
    tauri::async_runtime::spawn_blocking(move || import_paths(window.app_handle(), paths))
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn workspace(
    state: State<'_, Store>,
    action: String,
    view: Option<Value>,
) -> Result<Option<Value>, String> {
    let picker = rfd::AsyncFileDialog::new().add_filter("HappyLog 工作区", &["happylog"]);
    if action == "open" {
        let Some(file) = picker.pick_file().await else {
            return Ok(None);
        };
        let mut result = state.lock().unwrap().open_workspace(file.path())?;
        result["name"] = file.file_name().into();
        return Ok(Some(result));
    }
    let current = state.lock().unwrap().workspace_path();
    let path = match current {
        Some(path) if action == "save" => path,
        _ => {
            let Some(file) = picker.set_file_name("排障.happylog").save_file().await else {
                return Ok(None);
            };
            file.path().to_owned()
        }
    };
    state
        .lock()
        .unwrap()
        .save_workspace(&path, view.ok_or("缺少布局")?)?;
    Ok(Some(
        serde_json::json!({"name": path.file_name().unwrap_or_default().to_string_lossy()}),
    ))
}
#[tauri::command]
fn sample(app: AppHandle, state: State<Store>) -> Result<Vec<u32>, String> {
    let dir = app
        .path()
        .resource_dir()
        .map_err(|e| e.to_string())?
        .join("examples");
    let paths = ["gateway.jsonl", "database.log"].map(|name| dir.join(name));
    Ok(state.lock().unwrap().add(paths.into()))
}
#[tauri::command]
fn status(state: State<Store>) -> Value {
    state.lock().unwrap().status()
}
#[tauri::command]
async fn open_source_directory(state: State<'_, Store>, id: u32) -> Result<(), String> {
    let directory = state.lock().unwrap().source_directory(id)?;
    if !directory.is_dir() {
        return Err("来源目录不存在或不可访问".into());
    }
    #[cfg(windows)]
    let program = "explorer.exe";
    #[cfg(target_os = "macos")]
    let program = "open";
    #[cfg(not(any(windows, target_os = "macos")))]
    let program = "xdg-open";
    std::process::Command::new(program)
        .arg(dunce::simplified(&directory))
        .spawn()
        .map_err(|error| error.to_string())?;
    Ok(())
}
#[tauri::command]
async fn change(
    state: State<'_, Store>,
    id: u32,
    action: String,
    rule: Option<Rule>,
) -> Result<(), String> {
    state.lock().unwrap().update(id, &action, rule)
}
#[tauri::command]
async fn preview(state: State<'_, Store>, id: u32, rule: Rule) -> Result<Value, String> {
    state.lock().unwrap().preview(id, rule).map(masked)
}
#[tauri::command]
async fn view(
    state: State<'_, Store>,
    ids: Vec<u32>,
    start: usize,
    chronological: bool,
) -> Result<Value, String> {
    state
        .lock()
        .unwrap()
        .view(&ids, start, chronological)
        .map(happylog::privacy::reading)
}
#[tauri::command]
async fn page(
    state: State<'_, Store>,
    ids: Vec<u32>,
    start: usize,
    chronological: bool,
) -> Result<Value, String> {
    state
        .lock()
        .unwrap()
        .page(&ids, start, chronological)
        .map(happylog::privacy::reading)
}
#[tauri::command]
#[expect(
    clippy::too_many_arguments,
    reason = "Keep the existing Tauri view_window IPC parameters"
)]
async fn view_window(
    state: State<'_, Store>,
    ids: Vec<u32>,
    start: usize,
    limit: usize,
    chronological: bool,
    raw_list: Option<bool>,
    kv: Option<bool>,
    buffered: Option<bool>,
    reuse_epoch: Option<(u64, u64)>,
) -> Result<Value, String> {
    if raw_list == Some(true) && !chronological {
        let window = state.lock().unwrap().raw_window(&ids, start, limit);
        if let Some(window) = window {
            let (window, rows) = tauri::async_runtime::spawn_blocking(move || {
                let rows = if buffered == Some(true) {
                    window.buffered(reuse_epoch)
                } else {
                    window.read()
                };
                (window, rows)
            })
            .await
            .map_err(|error| error.to_string())?;
            if !state.lock().unwrap().current_raw_window(&window) {
                return Err("读取窗口已更新".into());
            }
            return rows;
        }
    }
    let view = state.lock().unwrap().reader_view(&ids);
    let (view, rows) = tauri::async_runtime::spawn_blocking(move || {
        let rows = view.read(
            start,
            limit,
            chronological,
            buffered == Some(true),
            reuse_epoch,
            kv == Some(true),
        );
        (view, rows)
    })
    .await
    .map_err(|err| err.to_string())?;
    if !state.lock().unwrap().current_reader_view(&view) {
        return Err("读取窗口已更新".into());
    }
    rows
}
#[tauri::command]
async fn tail_preview(state: State<'_, Store>, id: u32, limit: usize) -> Result<Value, String> {
    state
        .lock()
        .unwrap()
        .tail_rows(id, limit)
        .map(happylog::privacy::reading)
}
#[tauri::command]
async fn read_raw_slice(
    state: State<'_, Store>,
    id: u32,
    offset: u64,
    byte_start: u64,
    byte_len: usize,
    reveal: bool,
) -> Result<Value, String> {
    let state = state.lock().unwrap();
    let mask = happylog::privacy_config(None)?.mask_reading;
    state.read_raw_slice(id, offset, byte_start, byte_len, reveal || !mask)
}
#[tauri::command]
fn cluster_page(
    state: State<Store>,
    token: u64,
    start: usize,
    group: Option<usize>,
) -> Result<Value, String> {
    state.lock().unwrap().cluster_page(token, start, group)
}
#[tauri::command]
fn locate(state: State<Store>, token: u64, target: Value) -> Result<usize, String> {
    state.lock().unwrap().locate(token, target)
}
#[tauri::command]
async fn context(
    state: State<'_, Store>,
    id: u32,
    line: u64,
    radius: Option<usize>,
    query: Option<Query>,
) -> Result<Value, String> {
    state
        .lock()
        .unwrap()
        .filtered_context(id, line, radius.unwrap_or(3), query.as_ref())
        .map(happylog::privacy::reading)
}
#[cfg(feature = "verify")]
#[tauri::command]
fn report(app: AppHandle, result: String, code: i32) {
    println!("{result}");
    app.exit(code);
}

fn main() {
    #[cfg(windows)]
    if !windows_startup::ensure_runtime() {
        return;
    }

    let builder = tauri::Builder::default()
        .manage(Mutex::new(SessionManager::default()))
        .manage(OpenFiles::default())
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            let root = PathBuf::from(cwd);
            let mut request = parse_startup(args.into_iter().skip(1));
            for path in &mut request.paths {
                *path = root.join(&*path);
            }
            enqueue(app, request);
        }))
        .setup(|app| {
            #[cfg(windows)]
            if let Err(error) = windows_startup::create_window(app) {
                windows_startup::show_error(&format!(
                    "无法创建主窗口。请检查 WebView2 运行时、用户目录权限和系统策略。\n\n{error}"
                ));
                app.handle().exit(1);
                return Ok(());
            }
            let request = parse_startup(std::env::args_os().skip(1));
            let state = app.state::<Store>();
            let mut manager = state.lock().unwrap();
            if request.stdin {
                manager.pipe(std::io::stdin())?;
            }
            if request.paths.iter().any(|path| {
                path.extension()
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("happylog"))
            }) {
                app.state::<OpenFiles>().0.lock().unwrap().push(request);
            } else {
                manager.open_cli(request.paths, request.follow);
            }
            Ok(())
        })
        .manage(Transfer::default())
        .manage(MetricTasks::default())
        .manage(Comparisons::default())
        .manage(Packs::default())
        .on_window_event(|window, event| {
            if let WindowEvent::DragDrop(drag) = event {
                let state = match drag {
                    DragDropEvent::Enter { .. } => "enter",
                    DragDropEvent::Over { .. } => "over",
                    DragDropEvent::Leave => "leave",
                    DragDropEvent::Drop { .. } => "drop",
                    _ => return,
                };
                let _ = window.emit("happylog://drag", serde_json::json!({"state":state}));
                if let DragDropEvent::Drop { paths, .. } = drag {
                    let app = window.app_handle().clone();
                    let paths = paths.clone();
                    tauri::async_runtime::spawn_blocking(move || {
                        import_paths(&app, paths);
                        let _ = app.emit("happylog://drag", serde_json::json!({"state":"done"}));
                    });
                }
            }
        });
    #[cfg(feature = "verify")]
    let builder = builder
        .invoke_handler(tauri::generate_handler![
            #[cfg(windows)]
            windows_startup::ui_ready,
            list_sessions,
            create_session,
            switch_session,
            close_session,
            rename_session,
            receive_files,
            get_settings,
            save_settings,
            reset_settings,
            recent_items,
            clear_recent,
            remove_recent,
            open_recent,
            list_providers,
            discover_provider,
            attach_provider,
            ai_prepare,
            ai_execute,
            validate_expression,
            mask_timeline,
            facet_values,
            query_metrics,
            cancel_metrics,
            compare_logs,
            fork_session,
            trace_content,
            stop_compare,
            prepare_pack,
            pack_status,
            write_pack,
            live_config,
            refresh_live_query,
            export_analysis,
            export_report,
            privacy_config,
            reveal_event,
            paste_log,
            list_presets,
            list_rule_templates,
            save_rule_template,
            delete_rule_template,
            choose,
            choose_folder,
            sample,
            status,
            open_source_directory,
            change,
            preview,
            view,
            page,
            context,
            locate,
            workspace,
            cluster_page,
            report,
            prepare_export,
            export_progress,
            write_export,
            storage,
            pending_matches,
            stream,
            search,
            poll_query,
            cancel_query,
            query_page,
            query_window,
            view_window,
            tail_preview,
            read_raw_slice
        ])
        .on_page_load(|window, event| {
            if event.event() == tauri::webview::PageLoadEvent::Finished {
                window.eval(include_str!("../../tests/native.js")).unwrap();
            }
        });
    #[cfg(not(feature = "verify"))]
    let builder = builder.invoke_handler(tauri::generate_handler![
        #[cfg(windows)]
        windows_startup::ui_ready,
        list_sessions,
        create_session,
        switch_session,
        close_session,
        rename_session,
        receive_files,
        get_settings,
        save_settings,
        reset_settings,
        recent_items,
        clear_recent,
        remove_recent,
        open_recent,
        list_providers,
        discover_provider,
        attach_provider,
        ai_prepare,
        ai_execute,
        validate_expression,
        mask_timeline,
        facet_values,
        query_metrics,
        cancel_metrics,
        compare_logs,
        fork_session,
        trace_content,
        stop_compare,
        prepare_pack,
        pack_status,
        write_pack,
        live_config,
        refresh_live_query,
        export_analysis,
        export_report,
        privacy_config,
        reveal_event,
        paste_log,
        list_presets,
        list_rule_templates,
        save_rule_template,
        delete_rule_template,
        choose,
        choose_folder,
        sample,
        status,
        open_source_directory,
        change,
        preview,
        view,
        page,
        context,
        locate,
        workspace,
        cluster_page,
        prepare_export,
        export_progress,
        write_export,
        storage,
        pending_matches,
        stream,
        search,
        poll_query,
        cancel_query,
        query_page,
        query_window,
        view_window,
        tail_preview,
        read_raw_slice
    ]);
    builder
        .build(tauri::generate_context!())
        .expect("启动 HappyLog 失败")
        .run(|app, event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = &event {
                enqueue(
                    app,
                    StartupArgs {
                        paths: urls
                            .iter()
                            .filter_map(|url| url.to_file_path().ok())
                            .collect(),
                        ..Default::default()
                    },
                );
            }
            if matches!(event, tauri::RunEvent::Exit) {
                app.state::<Store>().lock().unwrap().shutdown()
            }
        });
}
