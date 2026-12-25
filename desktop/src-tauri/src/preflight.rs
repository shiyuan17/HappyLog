use crate::{LogPaths, archive, compressed, settings};
use serde_json::{Value, json};
use std::{
    collections::BTreeSet,
    path::{Path, PathBuf},
};

#[cfg(windows)]
fn available(path: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    let dir: Vec<_> = path.as_os_str().encode_wide().chain([0]).collect();
    let mut free = 0;
    let ok = unsafe {
        windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW(
            dir.as_ptr(),
            &mut free,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    (ok != 0).then_some(free)
}
#[cfg(unix)]
fn available(path: &Path) -> Option<u64> {
    use std::os::unix::ffi::OsStrExt;
    let name = std::ffi::CString::new(path.as_os_str().as_bytes()).ok()?;
    let mut stat = std::mem::MaybeUninit::uninit();
    if unsafe { libc::statvfs(name.as_ptr(), stat.as_mut_ptr()) } != 0 {
        return None;
    }
    let stat = unsafe { stat.assume_init() };
    Some((stat.f_bavail as u64).saturating_mul(stat.f_frsize as u64))
}

pub struct ImportReview {
    paths: LogPaths,
    entries: Vec<(usize, Option<String>)>,
    pub preview: Value,
}
impl ImportReview {
    pub fn required(paths: &[PathBuf]) -> bool {
        paths.len() > 1
            || paths.iter().any(|path| {
                path.is_dir()
                    || compressed(path)
                    || path.metadata().is_ok_and(|file| file.len() >= 100 << 20)
            })
    }
    pub fn scan(paths: Vec<PathBuf>) -> Self {
        let mut paths = LogPaths::scan(paths);
        let config = settings::load().unwrap_or_default();
        let quota = u64::from(config.cache_quota_mib) << 20;
        let dir = if config.cache_dir.is_empty() {
            std::env::temp_dir()
        } else {
            PathBuf::from(config.cache_dir)
        };
        let mut entries = Vec::new();
        let mut files = vec![];
        for (index, path) in paths.files.iter().enumerate() {
            let members = match archive::inspect(path, &mut paths.warnings) {
                Ok(members) => members,
                Err(error) => {
                    paths.warnings.push(format!("{} · {error}", path.display()));
                    continue;
                }
            };
            let archive = compressed(path);
            if members.is_empty() {
                let size = match path.metadata() {
                    Ok(file) => file.len(),
                    Err(error) => {
                        paths.warnings.push(format!("{} · {error}", path.display()));
                        continue;
                    }
                };
                entries.push((index, None));
                files.push(json!({"path":path,"name":path.file_name().unwrap_or_default().to_string_lossy(),"size":size,"compressed":archive}));
            } else {
                for (name, size) in members {
                    entries.push((index, Some(name.clone())));
                    files.push(json!({"path":path,"name":name,"size":size,"member":true,"blocked":size>quota.min(512<<20)}));
                }
            }
        }
        let preview = json!({"files":files,"warnings":std::mem::take(&mut paths.warnings),"quota":quota,"free":available(&dir)});
        Self {
            paths,
            entries,
            preview,
        }
    }
    pub fn select(mut self, indices: BTreeSet<usize>) -> LogPaths {
        let mut keep = BTreeSet::new();
        for (position, (index, name)) in self.entries.into_iter().enumerate() {
            if !indices.contains(&position) || self.preview["files"][position]["blocked"] == true {
                continue;
            }
            let path = self.paths.files[index].clone();
            keep.insert(path.clone());
            if let Some(member) = name {
                self.paths.members.entry(path).or_default().insert(member);
            }
        }
        self.paths.files.retain(|path| keep.contains(path));
        self.paths
    }
}
