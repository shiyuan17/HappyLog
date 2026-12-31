use std::{cell::Cell, ffi::OsString, os::windows::ffi::OsStringExt, path::PathBuf, rc::Rc};
use windows::Win32::{
    Foundation::{ERROR_CANCELLED, HWND},
    System::Com::{
        CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx,
        CoTaskMemFree, CoUninitialize, IServiceProvider,
    },
    UI::Shell::{
        FDE_OVERWRITE_RESPONSE, FDE_SHAREVIOLATION_RESPONSE, FDEOR_DEFAULT, FDESVR_DEFAULT,
        FOS_ALLOWMULTISELECT, FOS_FILEMUSTEXIST, FOS_FORCEFILESYSTEM, FOS_NOCHANGEDIR, FVM_DETAILS,
        FileOpenDialog, IFileDialog, IFileDialogEvents, IFileDialogEvents_Impl, IFileOpenDialog,
        IFolderView2, IShellBrowser, IShellItem, IShellItemArray, SID_STopLevelBrowser,
        SIGDN_FILESYSPATH,
    },
};
use windows_core::{ComObject, Interface, Ref, Result, implement, w};
use windows_sys::Win32::UI::{
    Shell::{DefSubclassProc, IUnknown_GetWindow, RemoveWindowSubclass, SetWindowSubclass},
    WindowsAndMessaging::{BN_CLICKED, GetDlgItem, IDOK, WM_CLOSE, WM_COMMAND, WM_NCDESTROY},
};

pub async fn pick(window: &tauri::WebviewWindow) -> std::result::Result<Vec<PathBuf>, String> {
    let owner = window.hwnd().map_err(|error| error.to_string())?.0 as usize;
    tauri::async_runtime::spawn_blocking(move || unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
        let result = show(HWND(owner as _));
        CoUninitialize();
        result
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| format!("无法选择日志：{error}"))
}

fn show(owner: HWND) -> Result<Vec<PathBuf>> {
    unsafe {
        let dialog: IFileOpenDialog =
            CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)?;
        dialog.SetOptions(
            dialog.GetOptions()?
                | FOS_ALLOWMULTISELECT
                | FOS_FILEMUSTEXIST
                | FOS_FORCEFILESYSTEM
                | FOS_NOCHANGEDIR,
        )?;
        dialog.SetTitle(w!("打开日志 · 选中文件或文件夹后点“打开”，双击进入文件夹"))?;
        let events = ComObject::new(PickerEvents {
            installed: Cell::new(false),
            selection: Rc::new(Cell::new(None)),
        });
        let cookie = dialog.Advise(&events.to_interface::<IFileDialogEvents>())?;
        let shown = dialog.Show(Some(owner));
        dialog.Unadvise(cookie)?;
        match shown {
            Err(error) if error.code() == ERROR_CANCELLED.to_hresult() => {
                return Ok(events.selection.take().unwrap_or_default());
            }
            Err(error) => return Err(error),
            Ok(()) => {}
        }
        paths_of(&dialog.GetResults()?)
    }
}

fn path_of(item: &IShellItem) -> Result<PathBuf> {
    unsafe {
        let name = item.GetDisplayName(SIGDN_FILESYSPATH)?;
        let path = OsString::from_wide(name.as_wide());
        CoTaskMemFree(Some(name.0.cast()));
        Ok(path.into())
    }
}

fn paths_of(items: &IShellItemArray) -> Result<Vec<PathBuf>> {
    unsafe {
        (0..items.GetCount()?)
            .map(|index| path_of(&items.GetItemAt(index)?))
            .collect()
    }
}

fn folder_view(dialog: &IFileDialog) -> Result<IFolderView2> {
    unsafe {
        let services: IServiceProvider = dialog.cast()?;
        let browser: IShellBrowser = services.QueryService(&SID_STopLevelBrowser)?;
        browser.QueryActiveShellView()?.cast()
    }
}

#[implement(IFileDialogEvents)]
struct PickerEvents {
    installed: Cell<bool>,
    selection: Rc<Cell<Option<Vec<PathBuf>>>>,
}

struct OpenButton {
    dialog: IFileOpenDialog,
    selection: Rc<Cell<Option<Vec<PathBuf>>>>,
}

unsafe extern "system" fn on_command(
    hwnd: windows_sys::Win32::Foundation::HWND,
    message: u32,
    command: usize,
    control: isize,
    id: usize,
    data: usize,
) -> isize {
    unsafe {
        if message == WM_NCDESTROY {
            RemoveWindowSubclass(hwnd, Some(on_command), id);
            drop(Box::from_raw(data as *mut OpenButton));
        } else if message == WM_COMMAND
            && command == (IDOK as usize | ((BN_CLICKED as usize) << 16))
            && control != 0
            && control == GetDlgItem(hwnd, IDOK) as isize
        {
            let button = &*(data as *const OpenButton);
            let dialog = button.dialog.clone();
            let selection = button.selection.clone();
            let items = folder_view(&dialog)
                .and_then(|view| view.GetSelection(false))
                .or_else(|_| dialog.GetSelectedItems());
            if let Ok(paths) = items.and_then(|items| paths_of(&items))
                && paths.iter().any(|path| path.is_dir())
            {
                selection.set(Some(paths));
                return DefSubclassProc(hwnd, WM_CLOSE, 0, 0);
            }
        }
        DefSubclassProc(hwnd, message, command, control)
    }
}

impl IFileDialogEvents_Impl for PickerEvents_Impl {
    fn OnFolderChange(&self, dialog: Ref<IFileDialog>) -> Result<()> {
        let dialog = dialog.ok()?;
        if let Ok(view) = folder_view(dialog) {
            let _ = unsafe { view.SetCurrentViewMode(FVM_DETAILS.0 as u32) };
        }
        if !self.installed.get() {
            let mut hwnd = std::ptr::null_mut();
            unsafe {
                windows::core::HRESULT(IUnknown_GetWindow(dialog.as_raw(), &mut hwnd)).ok()?;
                let button = Box::new(OpenButton {
                    dialog: dialog.cast()?,
                    selection: self.selection.clone(),
                });
                let data = Box::into_raw(button);
                if SetWindowSubclass(hwnd, Some(on_command), 1, data as usize) == 0 {
                    drop(Box::from_raw(data));
                    return Err(windows_core::Error::from_thread());
                }
            }
            self.installed.set(true);
        }
        Ok(())
    }

    fn OnFileOk(&self, _: Ref<IFileDialog>) -> Result<()> {
        Ok(())
    }
    fn OnFolderChanging(&self, _: Ref<IFileDialog>, _: Ref<IShellItem>) -> Result<()> {
        Ok(())
    }
    fn OnSelectionChange(&self, _: Ref<IFileDialog>) -> Result<()> {
        Ok(())
    }
    fn OnShareViolation(
        &self,
        _: Ref<IFileDialog>,
        _: Ref<IShellItem>,
    ) -> Result<FDE_SHAREVIOLATION_RESPONSE> {
        Ok(FDESVR_DEFAULT)
    }
    fn OnTypeChange(&self, _: Ref<IFileDialog>) -> Result<()> {
        Ok(())
    }
    fn OnOverwrite(
        &self,
        _: Ref<IFileDialog>,
        _: Ref<IShellItem>,
    ) -> Result<FDE_OVERWRITE_RESPONSE> {
        Ok(FDEOR_DEFAULT)
    }
}
