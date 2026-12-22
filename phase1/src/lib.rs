use memchr::{memchr_iter, memmem::Finder};
use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering::Relaxed};
use std::thread;
use std::time::Instant;

#[cfg(windows)]
pub mod events;
pub mod pipe;

pub fn ms(start: Instant) -> f64 {
    start.elapsed().as_secs_f64() * 1000.0
}

/// Only read the requested viewport, independently of background indexing.
pub fn preview(path: &Path, end: bool) -> io::Result<Vec<String>> {
    let mut f = File::open(path)?;
    let size = f.metadata()?.len();
    let start = if end {
        size.saturating_sub(128 * 1024)
    } else {
        0
    };
    f.seek(SeekFrom::Start(start))?;
    let mut buf = Vec::new();
    f.take(128 * 1024).read_to_end(&mut buf)?;
    let data = String::from_utf8_lossy(&buf);
    Ok(if end {
        let mut lines: Vec<String> = data.lines().rev().take(48).map(str::to_owned).collect();
        lines.reverse();
        lines
    } else {
        data.lines().take(48).map(str::to_owned).collect()
    })
}

#[derive(Default)]
pub struct Control {
    pub cancel: AtomicBool,
    pub bytes: AtomicU64,
}

#[derive(Clone, Copy)]
pub struct Config {
    pub chunk: usize,
    pub stride: usize, // 0 = count only, 1 = every row, N = every Nth row
    pub workers: usize,
    pub nocache: bool,
}

#[derive(Default)]
pub struct Index {
    pub rows: u64,
    pub hits: u64,
    pub first: Option<u64>,
    pub offsets: Vec<u64>,
    pub bytes: u64,
}

impl Index {
    /// Recover a row's start offset using the nearest checkpoint.
    pub fn locate(&self, path: &Path, stride: usize, row: u64) -> io::Result<u64> {
        if row >= self.rows || stride == 0 {
            return Err(io::Error::other("row outside index"));
        }
        let mut remaining = row % stride as u64;
        let mut pos = self.offsets[(row / stride as u64) as usize];
        let mut f = File::open(path)?;
        f.seek(SeekFrom::Start(pos))?;
        let mut buf = [0; 65536];
        while remaining > 0 {
            let n = f.read(&mut buf)?;
            if n == 0 {
                return Err(io::Error::other("source truncated during lookup"));
            }
            for mark in memchr_iter(b'\n', &buf[..n]) {
                remaining -= 1;
                if remaining == 0 {
                    return Ok(pos + mark as u64 + 1);
                }
            }
            pos += n as u64;
        }
        Ok(pos)
    }
}

fn scan_file(path: &Path, cfg: Config, needle: &[u8], ctl: &Control) -> io::Result<Index> {
    let mut file = File::open(path)?;
    let len = file.metadata()?.len();
    #[cfg(target_os = "macos")]
    if cfg.nocache {
        use std::os::fd::AsRawFd;
        // Only change cache policy for this open descriptor.
        if unsafe { libc::fcntl(file.as_raw_fd(), libc::F_NOCACHE, 1) } == -1 {
            return Err(io::Error::last_os_error());
        }
    }
    #[cfg(not(target_os = "macos"))]
    if cfg.nocache {
        return Err(io::Error::other("nocache requires macOS"));
    }
    let mut index = Index::default();
    if cfg.stride > 0 && len > 0 {
        index.offsets.push(0);
    }
    let finder = Finder::new(needle);
    let mut buf = vec![0u8; cfg.chunk + needle.len()];
    let mut carry = 0;
    let mut unterminated = false;
    while index.bytes < len && !ctl.cancel.load(Relaxed) {
        let next = cfg.chunk.min((len - index.bytes) as usize);
        let n = file.read(&mut buf[carry..carry + next])?;
        if n == 0 {
            return Err(io::Error::other("source truncated during scan"));
        }
        let end = carry + n;
        let mut consumed = 0;
        // Preserve at most needle.len()-1 unmatched bytes across short reads.
        for offset in finder.find_iter(&buf[..end]) {
            index
                .first
                .get_or_insert(index.bytes - carry as u64 + offset as u64);
            index.hits += 1;
            consumed = offset + needle.len();
        }
        let newlines = memchr_iter(b'\n', &buf[carry..end]);
        if cfg.stride == 0 {
            index.rows += newlines.count() as u64;
        } else {
            for offset in newlines {
                index.rows += 1;
                if index.rows.is_multiple_of(cfg.stride as u64) {
                    let pos = index.bytes + offset as u64 + 1;
                    if pos < len {
                        index.offsets.push(pos)
                    }
                }
            }
        }
        unterminated = buf[end - 1] != b'\n';
        carry = (end - consumed).min(needle.len() - 1);
        buf.copy_within(end - carry..end, 0);
        index.bytes += n as u64;
        ctl.bytes.fetch_add(n as u64, Relaxed);
    }
    if unterminated && index.bytes == len {
        index.rows += 1;
    }
    Ok(index)
}

pub fn scan(
    paths: &[PathBuf],
    cfg: Config,
    needle: &[u8],
    ctl: &Control,
) -> io::Result<Vec<Index>> {
    if paths.is_empty() || needle.is_empty() || cfg.chunk == 0 || cfg.workers == 0 {
        return Err(io::Error::other("missing inputs or invalid scan settings"));
    }
    thread::scope(|scope| {
        let mut jobs = Vec::new();
        for group in paths.chunks(paths.len().div_ceil(cfg.workers)) {
            jobs.push(scope.spawn(move || {
                let mut result = Vec::new();
                for path in group {
                    if ctl.cancel.load(Relaxed) {
                        break;
                    }
                    result.push(scan_file(path, cfg, needle, ctl)?);
                }
                Ok::<_, io::Error>(result)
            }));
        }
        let mut result = Vec::new();
        for job in jobs {
            result.extend(job.join().expect("scan worker")?);
        }
        Ok(result)
    })
}

#[cfg(unix)]
pub fn peak_bytes() -> u64 {
    // getrusage reports bytes on Darwin and KiB on Linux.
    unsafe {
        let mut usage: libc::rusage = std::mem::zeroed();
        assert_eq!(libc::getrusage(libc::RUSAGE_SELF, &mut usage), 0);
        usage.ru_maxrss as u64 * if cfg!(target_os = "macos") { 1 } else { 1024 }
    }
}

#[cfg(windows)]
pub fn peak_bytes() -> u64 {
    use windows_sys::Win32::System::{ProcessStatus::*, Threading::GetCurrentProcess};
    unsafe {
        let mut pm: PROCESS_MEMORY_COUNTERS = std::mem::zeroed();
        let size = std::mem::size_of_val(&pm) as u32;
        assert_ne!(GetProcessMemoryInfo(GetCurrentProcess(), &mut pm, size), 0);
        pm.PeakWorkingSetSize as u64
    }
}
