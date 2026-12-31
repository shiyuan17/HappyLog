use std::path::PathBuf;

pub async fn pick(window: &tauri::WebviewWindow) -> Result<Vec<PathBuf>, String> {
    let parent = window.clone();
    let (sender, mut receiver) = tauri::async_runtime::channel(1);
    window
        .run_on_main_thread(move || {
            let _ = sender.try_send(show(&parent));
        })
        .map_err(|error| error.to_string())?;
    receiver.recv().await.ok_or("无法选择日志")?
}

#[cfg(target_os = "macos")]
fn show(_: &tauri::WebviewWindow) -> Result<Vec<PathBuf>, String> {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSModalResponseOK, NSOpenPanel};
    use objc2_foundation::NSString;

    let panel = NSOpenPanel::openPanel(MainThreadMarker::new().ok_or("无法打开日志选择窗口")?);
    panel.setTitle(Some(&NSString::from_str("打开日志")));
    panel.setCanChooseFiles(true);
    panel.setCanChooseDirectories(true);
    panel.setAllowsMultipleSelection(true);
    if panel.runModal() != NSModalResponseOK {
        return Ok(vec![]);
    }
    panel
        .URLs()
        .iter()
        .map(|url| url.to_file_path().ok_or_else(|| "无法读取本地路径".into()))
        .collect()
}

#[cfg(target_os = "linux")]
fn show(window: &tauri::WebviewWindow) -> Result<Vec<PathBuf>, String> {
    use gtk::{FileChooserAction, FileChooserDialog, ResponseType, prelude::*};

    let parent = window.gtk_window().map_err(|error| error.to_string())?;
    let open = ResponseType::Other(1);
    let dialog = FileChooserDialog::with_buttons(
        Some("打开日志 · 选择文件或文件夹"),
        Some(&parent),
        FileChooserAction::Open,
        &[("取消", ResponseType::Cancel), ("打开", open)],
    );
    dialog.set_select_multiple(true);
    dialog.set_local_only(true);
    dialog.connect_file_activated(move |picker| picker.response(open));
    let paths = if dialog.run() == open {
        dialog.filenames()
    } else {
        vec![]
    };
    dialog.close();
    Ok(paths)
}
