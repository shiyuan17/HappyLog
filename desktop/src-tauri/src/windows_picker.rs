use std::{cell::Cell, ffi::OsString, os::windows::ffi::OsStringExt, path::PathBuf};
use windows::Win32::{
    Foundation::{ERROR_CANCELLED, HWND, S_OK},
    System::Com::{
        CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx,
        CoTaskMemFree, CoUninitialize, IServiceProvider,
    },
    UI::Shell::{
        CDCS_ENABLEDVISIBLE, CDCS_VISIBLE, FDE_OVERWRITE_RESPONSE, FDE_SHAREVIOLATION_RESPONSE,
        FDEOR_DEFAULT, FDESVR_DEFAULT, FOS_ALLOWMULTISELECT, FOS_FILEMUSTEXIST,
        FOS_FORCEFILESYSTEM, FOS_NOCHANGEDIR, FVM_DETAILS, FileOpenDialog, IFileDialog,
        IFileDialogControlEvents, IFileDialogControlEvents_Impl, IFileDialogCustomize,
        IFileDialogEvents, IFileDialogEvents_Impl, IFileOpenDialog, IFolderView, IShellBrowser,
        IShellItem, SID_STopLevelBrowser, SIGDN_FILESYSPATH,
    },
};
use windows_core::{BOOL, ComObject, Interface, Ref, Result, implement, w};

const IMPORT_FOLDER: u32 = 1;

pub async fn pick(
    window: &tauri::WebviewWindow,
    folder: bool,
) -> std::result::Result<Vec<PathBuf>, String> {
    let owner = window.hwnd().map_err(|error| error.to_string())?.0 as usize;
    tauri::async_runtime::spawn_blocking(move || unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
        let result = show(HWND(owner as _), folder);
        CoUninitialize();
        result
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| format!("无法选择日志：{error}"))
}

fn show(owner: HWND, folder: bool) -> Result<Vec<PathBuf>> {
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
        dialog.SetTitle(if folder {
            w!("打开日志 · 进入目标文件夹后导入，也可选择文件")
        } else {
            w!("打开日志 · 可多选文件或导入当前文件夹")
        })?;
        let controls: IFileDialogCustomize = dialog.cast()?;
        controls.AddPushButton(IMPORT_FOLDER, w!("导入当前文件夹（含子文件夹）"))?;
        controls.MakeProminent(IMPORT_FOLDER)?;
        let events = ComObject::new(PickerEvents {
            folder: Cell::new(None),
        });
        let cookie = dialog.Advise(&events.to_interface::<IFileDialogEvents>())?;
        let shown = dialog.Show(Some(owner));
        dialog.Unadvise(cookie)?;
        match shown {
            Err(error) if error.code() == ERROR_CANCELLED.to_hresult() => return Ok(vec![]),
            Err(error) => return Err(error),
            Ok(()) => {}
        }
        if let Some(path) = events.folder.take() {
            return Ok(vec![path]);
        }
        let files = dialog.GetResults()?;
        (0..files.GetCount()?)
            .map(|index| path_of(&files.GetItemAt(index)?))
            .collect()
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

fn current_folder(dialog: &IFileDialog) -> Result<PathBuf> {
    path_of(&unsafe { dialog.GetFolder()? })
}

fn show_details(dialog: &IFileDialog) -> Result<()> {
    unsafe {
        let services: IServiceProvider = dialog.cast()?;
        let browser: IShellBrowser = services.QueryService(&SID_STopLevelBrowser)?;
        let view: IFolderView = browser.QueryActiveShellView()?.cast()?;
        view.SetCurrentViewMode(FVM_DETAILS.0 as u32)
    }
}

#[implement(IFileDialogEvents, IFileDialogControlEvents)]
struct PickerEvents {
    folder: Cell<Option<PathBuf>>,
}

impl IFileDialogControlEvents_Impl for PickerEvents_Impl {
    fn OnButtonClicked(&self, controls: Ref<IFileDialogCustomize>, id: u32) -> Result<()> {
        if id == IMPORT_FOLDER {
            let dialog: IFileDialog = controls.ok()?.cast()?;
            let path = current_folder(&dialog)?;
            unsafe { dialog.Close(S_OK)? };
            self.folder.set(Some(path));
        }
        Ok(())
    }

    fn OnItemSelected(&self, _: Ref<IFileDialogCustomize>, _: u32, _: u32) -> Result<()> {
        Ok(())
    }
    fn OnCheckButtonToggled(&self, _: Ref<IFileDialogCustomize>, _: u32, _: BOOL) -> Result<()> {
        Ok(())
    }
    fn OnControlActivating(&self, _: Ref<IFileDialogCustomize>, _: u32) -> Result<()> {
        Ok(())
    }
}

impl IFileDialogEvents_Impl for PickerEvents_Impl {
    fn OnFolderChange(&self, dialog: Ref<IFileDialog>) -> Result<()> {
        let dialog = dialog.ok()?;
        let _ = show_details(dialog);
        let controls: IFileDialogCustomize = dialog.cast()?;
        let state = if current_folder(dialog).is_ok() {
            CDCS_ENABLEDVISIBLE
        } else {
            CDCS_VISIBLE
        };
        unsafe { controls.SetControlState(IMPORT_FOLDER, state) }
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
