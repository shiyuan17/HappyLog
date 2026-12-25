use rfd::{MessageButtons, MessageDialog, MessageDialogResult, MessageLevel};
use std::{ptr::null, thread, time::Duration};
use tauri::{App, Manager, WebviewWindow, WebviewWindowBuilder, window::Color};
use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};

const DOWNLOAD: &str = "https://developer.microsoft.com/microsoft-edge/webview2/#download-section";
const MIN_MAJOR: u32 = 111;
const INSTALL: &str = "前往安装";
const RETRY: &str = "重新检测";

fn supported(version: &str) -> bool {
    version
        .split_once('.')
        .and_then(|(major, _)| major.parse::<u32>().ok())
        .is_some_and(|major| major >= MIN_MAJOR)
}

fn open_download() -> bool {
    let url: Vec<_> = DOWNLOAD.encode_utf16().chain([0]).collect();
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            null(),
            url.as_ptr(),
            null(),
            null(),
            SW_SHOWNORMAL,
        )
    };
    result as isize > 32
}

pub fn ensure_runtime() -> bool {
    let mut browser_failed = false;
    loop {
        let version = tauri::webview_version().ok();
        if version.as_deref().is_some_and(supported) {
            return true;
        }
        let reason = match version.filter(|value| !value.is_empty()) {
            Some(value) => format!("检测到的 WebView2 版本（{value}）不受支持。"),
            None => "未检测到可用的 Microsoft Edge WebView2 运行时。".into(),
        };
        let help = if browser_failed {
            format!("无法打开浏览器，请手动访问：\n{DOWNLOAD}")
        } else {
            "「前往安装」会打开微软官方下载页。离线电脑可使用 Evergreen 独立安装程序。".into()
        };
        let choice = MessageDialog::new()
            .set_title("HappyLog · 需要安装运行环境")
            .set_level(MessageLevel::Warning)
            .set_description(format!(
                "{reason}\n请先安装或更新 WebView2（{MIN_MAJOR} 或更高版本），再点击「重新检测」。\n\n{help}"
            ))
            .set_buttons(MessageButtons::YesNoCancelCustom(
                INSTALL.into(),
                RETRY.into(),
                "退出".into(),
            ))
            .show();
        match choice {
            MessageDialogResult::Custom(label) if label == INSTALL => {
                browser_failed = !open_download();
            }
            MessageDialogResult::Custom(label) if label == RETRY => {}
            _ => return false,
        }
    }
}

pub fn show_error(message: &str) {
    MessageDialog::new()
        .set_title("HappyLog · 启动失败")
        .set_level(MessageLevel::Error)
        .set_description(message)
        .show();
}

pub fn create_window(app: &App) -> tauri::Result<()> {
    let config = &app.config().app.windows[0];
    let window = WebviewWindowBuilder::from_config(app, config)?.build()?;
    let handle = app.handle().clone();
    thread::spawn(move || {
        thread::sleep(Duration::from_secs(15));
        let _ = handle.run_on_main_thread(move || {
            if matches!(window.is_visible(), Ok(false)) {
                show_error("界面加载超时。请重新启动 HappyLog；若问题持续，请检查应用文件和 WebView2 运行环境。");
                window.app_handle().exit(1);
            }
        });
    });
    Ok(())
}

#[tauri::command]
pub fn ui_ready(window: WebviewWindow, dark: bool) -> tauri::Result<()> {
    if window.label() == "main" && !window.is_visible()? {
        if dark {
            let _ = window.set_background_color(Some(Color(16, 20, 28, 255)));
        }
        window.show()?;
        let _ = window.set_focus();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checks_numeric_webview_version_before_creating_a_window() {
        for version in ["", "0.0.0.0", "unknown", "99.0.1.0", "110.0.1587.69"] {
            assert!(!supported(version));
        }
        assert!(supported("111.0.1661.0"));
        assert!(supported("145.0.3770.0 beta"));
    }
}
