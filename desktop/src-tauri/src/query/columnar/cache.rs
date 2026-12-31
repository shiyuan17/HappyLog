use super::*;
use std::{
    fs::{self, File},
    hash::{DefaultHasher, Hash, Hasher},
    io::{self, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    time::SystemTime,
};
const MAGIC: &[u8; 8] = b"HLIDX003";
const MAX_FRAME: usize = 16 << 20;
static WRITER: Mutex<()> = Mutex::new(());

fn directory() -> (PathBuf, u64) {
    let settings = crate::settings::load().unwrap_or_default();
    let path = if !settings.cache_dir.is_empty() {
        PathBuf::from(settings.cache_dir).join("index-cache")
    } else if let Some(path) = std::env::var_os("HAPPYLOG_CONFIG_DIR") {
        PathBuf::from(path).join("index-cache")
    } else {
        dirs::cache_dir().map_or_else(
            || std::env::temp_dir().join("happylog-index-cache"),
            |path| path.join("happylog/index-cache"),
        )
    };
    (path, u64::from(settings.cache_quota_mib) << 20)
}
fn files(dir: &Path) -> Vec<(SystemTime, PathBuf, u64)> {
    fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            let name = path
                .file_name()?
                .to_str()?
                .strip_prefix("hl-")?
                .strip_suffix(".hlidx")?;
            if name.len() != 16
                || !name.bytes().all(|byte| byte.is_ascii_hexdigit())
                || !entry.file_type().ok()?.is_file()
            {
                return None;
            }
            let meta = entry.metadata().ok()?;
            Some((
                meta.accessed().or_else(|_| meta.modified()).ok()?,
                path,
                meta.len(),
            ))
        })
        .collect()
}
pub(crate) fn bytes() -> u64 {
    files(&directory().0)
        .into_iter()
        .map(|(_, _, size)| size)
        .sum()
}
fn evict(dir: &Path, quota: u64) {
    let mut entries = files(dir);
    let mut total = entries.iter().map(|entry| entry.2).sum::<u64>();
    entries.sort_unstable();
    for (_, path, size) in entries {
        if total <= quota {
            break;
        }
        if fs::remove_file(path).is_ok() {
            total -= size
        }
    }
}
fn checksum(value: impl Hash) -> u64 {
    let mut hash = DefaultHasher::new();
    value.hash(&mut hash);
    hash.finish()
}

#[cfg(windows)]
fn change(file: &File) -> io::Result<i64> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_BASIC_INFO, FileBasicInfo, GetFileInformationByHandleEx,
    };
    let mut info = FILE_BASIC_INFO::default();
    if unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle(),
            FileBasicInfo,
            (&raw mut info).cast(),
            size_of::<FILE_BASIC_INFO>() as u32,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok(info.ChangeTime)
}
#[cfg(unix)]
fn change(file: &File) -> io::Result<(u64, u64, i64, i64)> {
    use std::os::unix::fs::MetadataExt;
    let meta = file.metadata()?;
    Ok((meta.dev(), meta.ino(), meta.ctime(), meta.ctime_nsec()))
}
pub(crate) struct Identity {
    key: u64,
    fingerprint: [u64; 2],
}
impl Identity {
    fn path(&self, dir: &Path) -> PathBuf {
        dir.join(format!("hl-{:016x}.hlidx", self.key))
    }
}
pub(crate) fn identify(source: &Source) -> Option<Identity> {
    if source.managed.is_some() || source.snapshot.is_some() || source.structured() {
        return None;
    }
    let path = source.path.canonicalize().ok()?;
    if path
        .extension()
        .is_some_and(|suffix| suffix.eq_ignore_ascii_case("hlidx"))
    {
        return None;
    }
    let mut input = File::open(&path).ok()?;
    let meta = input.metadata().ok()?;
    let size = meta.len();
    let token = change(&input).ok()?;
    let mut sample = vec![0; size.min(4096) as usize * 3];
    for (index, offset) in [0, size.saturating_sub(4096) / 2, size.saturating_sub(4096)]
        .into_iter()
        .enumerate()
    {
        input.seek(SeekFrom::Start(offset)).ok()?;
        let len = sample.len() / 3;
        input
            .read_exact(&mut sample[index * len..(index + 1) * len])
            .ok()?;
    }
    if change(&input).ok()? != token || source.check_exact().is_err() {
        return None;
    }
    let rule = serde_json::to_vec(&source.parser.rule).ok()?;
    let identity = (
        MAGIC,
        &path,
        size,
        meta.modified().ok()?,
        meta.created().ok(),
        token,
        source.encoding.name(),
        source.parser.effective_zone(),
        rule,
        sample,
    );
    Some(Identity {
        key: checksum(&path),
        fingerprint: [checksum(&identity), checksum((1, &identity))],
    })
}
pub(crate) fn clear(source: &Source) {
    if let Some(identity) = &source.identity {
        let _guard = WRITER.lock().unwrap();
        let _ = fs::remove_file(identity.path(&directory().0));
    }
}
fn put(bytes: &mut Vec<u8>, value: usize) {
    bytes.extend_from_slice(&(value as u64).to_le_bytes())
}
fn take<'a>(input: &mut &'a [u8], size: usize) -> Option<&'a [u8]> {
    let (head, rest) = input.split_at_checked(size)?;
    *input = rest;
    Some(head)
}
fn word(input: &mut &[u8]) -> Option<usize> {
    u64::from_le_bytes(take(input, 8)?.try_into().ok()?)
        .try_into()
        .ok()
}

macro_rules! vector {
    ($bytes:expr,$values:expr) => {{
        let values = &$values;
        put($bytes, values.len());
        for value in values {
            $bytes.extend_from_slice(&value.to_le_bytes());
        }
    }};
}
macro_rules! read_vector {
    ($input:expr,$kind:ty) => {{
        let len = word($input)?;
        if len > SEGMENT_ROWS {
            return None;
        }
        take($input, len * size_of::<$kind>())?
            .chunks_exact(size_of::<$kind>())
            .map(|chunk| <$kind>::from_le_bytes(chunk.try_into().unwrap()))
            .collect::<Vec<_>>()
    }};
}
impl Codes {
    fn write(&self, out: &mut Vec<u8>) {
        vector!(out, self.small);
        vector!(out, self.wide);
        put(out, self.sparse.len());
        for &(row, id) in &self.sparse {
            out.extend(row.to_le_bytes());
            out.extend(id.to_le_bytes());
        }
    }
    fn read(bytes: &mut &[u8], rows: usize) -> Option<Self> {
        let codes = Self {
            small: read_vector!(bytes, u8),
            wide: read_vector!(bytes, u16),
            sparse: {
                let count = word(bytes)?;
                if count > rows {
                    return None;
                }
                take(bytes, count * 4)?
                    .chunks_exact(4)
                    .map(|bytes| {
                        (
                            u16::from_le_bytes([bytes[0], bytes[1]]),
                            u16::from_le_bytes([bytes[2], bytes[3]]),
                        )
                    })
                    .collect()
            },
        };
        if ![0, rows].contains(&(codes.small.len() + codes.wide.len()))
            || !codes.small.is_empty() && !codes.wide.is_empty()
        {
            return None;
        }
        Some(codes)
    }
}

impl Segment {
    fn pack(&self) -> io::Result<Vec<u8>> {
        let mut data = Vec::new();
        let out = &mut data;
        put(out, self.rows);
        vector!(out, self.offsets);
        vector!(out, self.wide);
        put(out, self.truncated.len());
        for &(row, size) in &self.truncated {
            put(out, row);
            out.extend(size.to_le_bytes());
        }
        put(out, self.lines.len());
        for (start, end) in &self.lines {
            out.extend(start.to_le_bytes());
            out.extend(end.to_le_bytes())
        }
        vector!(out, self.stamp);
        vector!(out, self.stamp_minimum);
        out.extend(self.stamp_base.to_le_bytes());
        vector!(out, self.deltas);
        vector!(out, self.ticks);
        vector!(out, self.ms);
        vector!(out, self.faults);
        vector!(out, self.outcome);
        vector!(out, self.status);
        vector!(out, self.bloom);
        for column in &self.columns {
            column.codes.write(out);
            vector!(out, column.first);
        }
        self.schema.write(out);
        let mut first = vec![u16::MAX; self.schemas.len()];
        for row in 0..self.rows {
            let id = self.schema.get(row);
            first[id] = first[id].min(row as u16)
        }
        vector!(out, first);
        zstd::bulk::compress(out, 1)
    }
    fn unpack(source: &Source, start: Mark, frame: &[u8]) -> Option<Arc<Self>> {
        let data = zstd::bulk::decompress(frame, MAX_FRAME).ok()?;
        let bytes = &mut data.as_slice();
        let rows = word(bytes)?;
        if !(1..=SEGMENT_ROWS).contains(&rows) {
            return None;
        }
        let mut segment = Segment {
            rows,
            start,
            offsets: read_vector!(bytes, u32),
            wide: read_vector!(bytes, u64),
            ..Default::default()
        };
        let truncated = word(bytes)?;
        if truncated > rows {
            return None;
        }
        for _ in 0..truncated {
            let row = word(bytes)?;
            let size = u64::from_le_bytes(take(bytes, 8)?.try_into().ok()?);
            if row >= rows
                || size == 0
                || size > source.size()
                || segment
                    .truncated
                    .last()
                    .is_some_and(|&(last, _)| last >= row)
            {
                return None;
            }
            segment.truncated.push((row, size));
        }
        let lines = word(bytes)?;
        if ![0, rows].contains(&lines) {
            return None;
        }
        for _ in 0..lines {
            let pair = take(bytes, 8)?;
            segment.lines.push((
                u32::from_le_bytes(pair[..4].try_into().ok()?),
                u32::from_le_bytes(pair[4..].try_into().ok()?),
            ))
        }
        segment.stamp = read_vector!(bytes, i64);
        segment.stamp_minimum = read_vector!(bytes, u64);
        segment.stamp_base = i64::from_le_bytes(take(bytes, 8)?.try_into().ok()?);
        segment.deltas = read_vector!(bytes, u32);
        segment.ticks = read_vector!(bytes, u16);
        segment.ms = read_vector!(bytes, f64);
        segment.faults = read_vector!(bytes, u64);
        segment.outcome = read_vector!(bytes, u8);
        segment.status = read_vector!(bytes, u16);
        segment.bloom = read_vector!(bytes, u64);
        if segment.offsets.len() + segment.wide.len() != rows
            || !segment.offsets.is_empty() && !segment.wide.is_empty()
            || segment.outcome.len() != rows
            || [
                segment.ms.len() + segment.ticks.len(),
                segment.stamp.len() + segment.deltas.len(),
                segment.status.len(),
            ]
            .iter()
            .any(|&len| len != 0 && len != rows)
        {
            return None;
        }
        let mut representatives = std::collections::BTreeSet::new();
        for col in &mut segment.columns {
            col.codes = Codes::read(bytes, rows)?;
            col.first = read_vector!(bytes, u16);
            col.labels.resize(col.first.len(), None);
            representatives.extend(col.first.iter().copied());
        }
        segment.schema = Codes::read(bytes, rows)?;
        let first = read_vector!(bytes, u16);
        segment.schemas.resize(first.len(), Vec::new());
        representatives.extend(first.iter().copied());
        if !bytes.is_empty()
            || representatives
                .last()
                .is_none_or(|&row| row as usize >= rows)
        {
            return None;
        }
        for row in 0..rows {
            if segment.schema.get(row) >= first.len()
                || segment
                    .columns
                    .iter()
                    .any(|col| col.codes.get(row) >= col.labels.len())
            {
                return None;
            }
        }
        for row in 0..rows {
            let Some(value) = segment.duration(row) else {
                continue;
            };
            segment.ms_count += 1;
            segment.ms_min = Some(segment.ms_min.map_or(value, |old| old.min(value)));
            segment.ms_max = Some(segment.ms_max.map_or(value, |old| old.max(value)));
        }
        let mut file = io::BufReader::with_capacity(8192, File::open(&source.path).ok()?);
        let mut scratch = String::new();
        let mut line = Vec::new();
        let mut cursor = 0;
        for local in representatives {
            let row = local as usize;
            let mark = segment.mark(row);
            let until = if row + 1 < rows {
                segment.mark(row + 1).offset
            } else {
                source.size()
            };

            let mut visit = |mark, end, raw: &str, bad| {
                projection::read(&mut scratch, source, mark, end, raw, bad, |item, names| {
                    for (index, col) in segment.columns.iter_mut().enumerate() {
                        let id = col.codes.get(row);
                        if col.first[id] == local {
                            let label = if index < 6 {
                                item.values[index]
                            } else {
                                item.operation
                                    .as_ref()
                                    .filter(|(name, _)| {
                                        *name == if index == HTTP { "http" } else { "sql" }
                                    })
                                    .map(|(_, label)| label.as_ref())
                            };
                            col.labels[id] = label.map(str::to_owned);
                        }
                    }
                    let schema = segment.schema.get(row);
                    if first[schema] == local {
                        segment.schemas[schema] =
                            names.iter().map(|name| name.to_string()).collect();
                        segment.arrays |= names.iter().any(|name| {
                            ["status[", "kind[", "type["]
                                .iter()
                                .any(|prefix| name.starts_with(prefix))
                        });
                    }
                });
            };
            let mut found = false;
            if source.byte_lines() {
                if cursor != mark.offset {
                    file.seek(SeekFrom::Start(mark.offset)).ok()?;
                }
                line.clear();
                use std::io::BufRead;
                let size = (&mut file)
                    .take((crate::LIMIT + 1).min(source.size().checked_sub(mark.offset)?))
                    .read_until(b'\n', &mut line)
                    .ok()?;
                if size == 0 || size as u64 > crate::LIMIT {
                    return None;
                }
                cursor = mark.offset + size as u64;
                let raw = String::from_utf8_lossy(&line);
                let raw = raw
                    .strip_suffix("\r\n")
                    .or_else(|| raw.strip_suffix('\n'))
                    .unwrap_or(&raw);
                visit(mark, mark.line, raw, false);
                found = true;
            } else {
                file.seek(SeekFrom::Start(mark.offset)).ok()?;
                source
                    .read_text(
                        (&mut file).take(until.checked_sub(mark.offset)?),
                        mark,
                        false,
                        until,
                        |mark, end, raw, bad, _| {
                            visit(mark, end, raw, bad);
                            found = true;
                            false
                        },
                    )
                    .ok()?;
            }
            if !found {
                return None;
            }
        }
        if segment.columns[0].labels.iter().any(Option::is_none) {
            return None;
        }
        segment.summary = segment.summarize(0..rows);
        Some(Arc::new(segment))
    }
}

pub(super) fn save(
    source: &Source,
    index: &FileIndex,
    marks: &[Mark],
    cancel: &AtomicBool,
) -> io::Result<()> {
    let Some(identity) = &source.identity else {
        return Ok(());
    };
    let (dir, quota) = directory();
    fs::create_dir_all(&dir)?;
    if quota < 40 {
        return Ok(());
    }
    let mut data = MAGIC.to_vec();
    for id in identity.fingerprint {
        data.extend(id.to_le_bytes())
    }
    put(&mut data, marks.len());
    for mark in marks {
        data.extend(mark.line.to_le_bytes());
        data.extend(mark.offset.to_le_bytes())
    }
    for group in index.segments.chunks(32) {
        if cancel.load(Relaxed) {
            return Ok(());
        }
        for frame in group
            .par_iter()
            .map(|segment| segment.pack())
            .collect::<io::Result<Vec<_>>>()?
        {
            put(&mut data, frame.len());
            data.extend(frame);
            if data.len() as u64 + 8 > quota {
                return Ok(());
            }
        }
    }
    data.extend(checksum(&data).to_le_bytes());
    let mut temp = tempfile::NamedTempFile::new_in(&dir)?;
    temp.write_all(&data)?;
    temp.as_file().sync_all()?;
    let _guard = WRITER.lock().unwrap();
    if !cancel.load(Relaxed)
        && identify(source).is_some_and(|now| now.fingerprint == identity.fingerprint)
    {
        temp.persist(identity.path(&dir))?;
        evict(&dir, quota);
    }
    Ok(())
}
fn decode(source: &Source, identity: &Identity, data: &[u8]) -> Option<crate::Progress> {
    let (body, footer) = data.split_at_checked(data.len().checked_sub(8)?)?;
    if checksum(body).to_le_bytes() != footer {
        return None;
    }
    let mut input = body;
    if take(&mut input, 8)? != MAGIC {
        return None;
    }
    for id in identity.fingerprint {
        if take(&mut input, 8)? != id.to_le_bytes() {
            return None;
        }
    }
    let len = word(&mut input)?;
    if len > input.len() / 16 {
        return None;
    }
    let mut marks = Vec::with_capacity(len);
    for _ in 0..len {
        let line = u64::from_le_bytes(take(&mut input, 8)?.try_into().ok()?);
        let offset = u64::from_le_bytes(take(&mut input, 8)?.try_into().ok()?);
        if line == 0
            || offset >= source.size()
            || marks
                .last()
                .is_some_and(|last: &Mark| last.offset >= offset || last.line >= line)
        {
            return None;
        }
        marks.push(Mark { line, offset })
    }
    let mut frames = Vec::new();
    for chunk in marks.chunks(SEGMENT_ROWS / crate::STEP) {
        let size = word(&mut input)?;
        frames.push((chunk[0], take(&mut input, size)?))
    }
    if !input.is_empty() {
        return None;
    }
    let segments = frames
        .into_par_iter()
        .map(|(start, frame)| Segment::unpack(source, start, frame))
        .collect::<Option<Vec<_>>>()?;
    let count = segments.iter().map(|segment| segment.rows).sum::<usize>();
    if segments.iter().enumerate().any(|(index, part)| {
        index + 1 < segments.len() && part.rows != SEGMENT_ROWS
            || (0..part.rows).step_by(crate::STEP).any(|row| {
                let actual = part.mark(row);
                marks
                    .get((index * SEGMENT_ROWS + row) / crate::STEP)
                    .is_none_or(|mark| actual.line != mark.line || actual.offset != mark.offset)
            })
    }) {
        return None;
    }
    if count.div_ceil(crate::STEP) != len || identify(source)?.fingerprint != identity.fingerprint {
        return None;
    }
    let bytes = segments
        .iter()
        .map(|segment| segment.bytes())
        .sum::<usize>()
        + size_of::<FileIndex>();
    Some(crate::Progress {
        count,
        marks,
        done: true,
        columns: Some(Arc::new(FileIndex { segments, bytes })),
        ..Default::default()
    })
}
pub(crate) fn load(source: &Source) -> Option<crate::Progress> {
    let identity = source.identity.as_ref()?;
    let (dir, quota) = directory();
    let path = identity.path(&dir);
    let meta = path.symlink_metadata().ok()?;
    if !meta.is_file() {
        return None;
    }
    let result = if meta.len() <= quota {
        decode(source, identity, &fs::read(&path).ok()?)
    } else {
        None
    };
    if result.is_none() {
        let _ = fs::remove_file(path);
    }
    result
}
#[test]
fn quota_only_removes_owned_files() {
    let temp = tempfile::tempdir().unwrap();
    for index in 0..4 {
        fs::write(temp.path().join(format!("hl-{index:016x}.hlidx")), [0; 100]).unwrap();
    }
    let other = temp.path().join("other.hlidx");
    fs::write(&other, [0; 200]).unwrap();
    evict(temp.path(), 250);
    assert_eq!(files(temp.path()).len(), 2);
    assert!(other.exists());
}
