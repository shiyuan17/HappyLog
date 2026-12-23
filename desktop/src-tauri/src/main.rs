#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use happylog::{Library, Rule};
use serde_json::Value;
use std::{path::PathBuf, sync::Mutex};
use tauri::{AppHandle, DragDropEvent, Manager, State, WindowEvent};

type Store = Mutex<Library>;

#[tauri::command]
async fn choose(state: State<'_, Store>) -> Result<Vec<u32>, String> {
    let Some(files) = rfd::AsyncFileDialog::new()
        .set_title("打开日志")
        .pick_files()
        .await
    else {
        return Ok(vec![]);
    };
    let paths = files.iter().map(|f| f.path().to_owned()).collect();
    Ok(state.lock().unwrap().add(paths))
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
    state.lock().unwrap().preview(id, rule)
}
#[tauri::command]
async fn view(
    state: State<'_, Store>,
    ids: Vec<u32>,
    start: usize,
    chronological: bool,
) -> Result<Value, String> {
    state.lock().unwrap().view(&ids, start, chronological)
}
#[tauri::command]
async fn context(state: State<'_, Store>, id: u32, line: u64) -> Result<Value, String> {
    state.lock().unwrap().context(id, line)
}
#[cfg(feature = "verify")]
#[tauri::command]
fn report(app: AppHandle, result: String, code: i32) {
    println!("{result}");
    app.exit(code);
}

fn main() {
    let mut lib = Library::default();
    lib.add(
        std::env::args_os()
            .skip(1)
            .filter(|s| !s.to_string_lossy().starts_with("-psn_"))
            .map(PathBuf::from)
            .collect(),
    );
    let builder = tauri::Builder::default()
        .manage(Mutex::new(lib))
        .on_window_event(|window, event| {
            if let WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) = event {
                window.state::<Store>().lock().unwrap().add(paths.clone());
            }
        });
    #[cfg(feature = "verify")]
    let builder = builder
        .invoke_handler(tauri::generate_handler![
            choose, sample, status, change, preview, view, context, report
        ])
        .on_page_load(|window, event| {
            if event.event() == tauri::webview::PageLoadEvent::Finished {
                window.eval(include_str!("../../tests/native.js")).unwrap();
            }
        });
    #[cfg(not(feature = "verify"))]
    let builder = builder.invoke_handler(tauri::generate_handler![
        choose, sample, status, change, preview, view, context
    ]);
    builder
        .run(tauri::generate_context!())
        .expect("启动 HappyLog 失败");
}
