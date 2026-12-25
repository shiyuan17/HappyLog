use flate2::read::MultiGzDecoder;
use std::{
    fs::File,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::Arc,
};
use tempfile::NamedTempFile;

const ENTRY: u64 = 512 * 1024 * 1024;
const TOTAL: u64 = 2 * 1024 * 1024 * 1024;
const COUNT: usize = 4096;

#[derive(Clone)]
pub(crate) struct Managed {
    pub file: Arc<NamedTempFile>,
    pub name: String,
    pub logical: String,
    pub origin: Option<PathBuf>,
}

pub fn paste(title: Option<String>, content: String) -> io::Result<Managed> {
    let logical = title
        .filter(|title| !title.trim().is_empty())
        .unwrap_or_else(|| "粘贴日志".into());
    let (mut file, quota) = crate::settings::cache_file()?;
    if content.len() as u64 > quota {
        return Err(io::Error::other("粘贴内容超过缓存配额"));
    }
    file.write_all(content.as_bytes())?;
    Ok(Managed {
        file: Arc::new(file),
        name: logical.clone(),
        logical,
        origin: None,
    })
}

struct Bundle<'a> {
    origin: &'a Path,
    name: String,
    remaining: u64,
    files: Vec<Managed>,
    warnings: &'a mut Vec<String>,
}
fn limit() -> io::Error {
    io::Error::other("解压超限：单项 512 MiB，总计 2 GiB，最多 4096 项")
}
impl Bundle<'_> {
    fn entry(&mut self, name: String, size: u64, reader: impl Read) -> io::Result<()> {
        if name.starts_with(['/', '\\'])
            || name.contains([':', '\0'])
            || name.split(['/', '\\']).any(|part| part == "..")
        {
            self.warnings
                .push(format!("{} · 已拒绝不安全路径 {name}", self.name));
            return Ok(());
        }
        let path = Path::new(&name);
        let compression = path.extension().unwrap_or_default().to_ascii_lowercase();
        let nested = compression == "gz" || compression == "zst";
        let logical = if nested {
            path.with_extension("")
        } else {
            path.to_owned()
        };
        if !super::is_log(&logical) {
            return Ok(());
        }
        if size > ENTRY || size > self.remaining {
            return Err(limit());
        }
        let display = format!("{} :: {name}", self.name);
        if nested {
            return self.decompress(
                logical.to_string_lossy().into_owned(),
                display,
                reader,
                compression == "gz",
            );
        }
        self.copy(name, display, reader)
    }
    fn decompress(
        &mut self,
        logical: String,
        name: String,
        reader: impl Read,
        gzip: bool,
    ) -> io::Result<()> {
        if gzip {
            return self.copy(logical, name, MultiGzDecoder::new(reader));
        }
        let mut decoder = zstd::Decoder::new(reader)?;
        decoder.window_log_max(27)?;
        self.copy(logical, name, decoder)
    }
    fn copy(&mut self, logical: String, name: String, reader: impl Read) -> io::Result<()> {
        let (mut file, _) = crate::settings::cache_file()?;
        let bytes = io::copy(&mut reader.take(ENTRY.min(self.remaining) + 1), &mut file)?;
        if bytes > ENTRY || bytes > self.remaining {
            return Err(limit());
        }
        self.remaining -= bytes;
        self.files.push(Managed {
            file: Arc::new(file),
            logical,
            name,
            origin: Some(self.origin.to_owned()),
        });
        Ok(())
    }
    fn tar(&mut self, reader: impl Read) -> io::Result<()> {
        let mut archive = tar::Archive::new(reader.take(TOTAL + 1));
        for (index, entry) in archive.entries()?.enumerate() {
            if index >= COUNT {
                return Err(limit());
            }
            let entry = entry?;
            if entry.raw_file_position().saturating_add(entry.size()) > TOTAL {
                return Err(limit());
            }
            if entry.header().entry_type().is_file() {
                self.entry(
                    entry.path()?.to_string_lossy().into_owned(),
                    entry.size(),
                    entry,
                )?;
            }
        }
        Ok(())
    }
}

pub fn expand(path: &Path, warnings: &mut Vec<String>) -> io::Result<Vec<Managed>> {
    let file = File::open(path)?;
    let name = path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();
    let logical = path
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();
    let mut bundle = Bundle {
        origin: path,
        name: name.clone(),
        remaining: TOTAL
            .min(u64::from(crate::settings::load().unwrap_or_default().cache_quota_mib) << 20),
        files: vec![],
        warnings,
    };
    match super::log_extension(path).as_str() {
        "zip" => {
            let mut zip = zip::ZipArchive::new(file)?;
            if zip.len() > COUNT {
                return Err(limit());
            }
            for index in 0..zip.len() {
                let entry = zip.by_index(index)?;
                if entry.is_file()
                    && entry
                        .unix_mode()
                        .is_none_or(|mode| matches!(mode & 0o170000, 0 | 0o100000))
                {
                    bundle.entry(entry.name().into(), entry.size(), entry)?;
                }
            }
        }
        "tar" => bundle.tar(file)?,
        "tgz" => bundle.tar(MultiGzDecoder::new(file))?,
        "gz" if logical.to_ascii_lowercase().ends_with(".tar") => {
            bundle.tar(MultiGzDecoder::new(file))?
        }
        kind @ ("gz" | "zst") => bundle.decompress(logical, name, file, kind == "gz")?,
        _ => return Err(io::Error::other("不支持此压缩格式")),
    }
    if bundle.files.is_empty() {
        return Err(io::Error::other("归档中没有可读取的日志"));
    }
    Ok(bundle.files)
}
