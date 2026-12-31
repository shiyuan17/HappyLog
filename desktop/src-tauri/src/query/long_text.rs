use crate::{Result, Source};
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    sync::atomic::{AtomicBool, Ordering},
};

pub(super) fn contains(
    source: &Source,
    offset: u64,
    mut size: u64,
    pattern: &regex::Regex,
    needle_bytes: usize,
    cancel: &AtomicBool,
) -> Result<bool> {
    let mut file = File::open(&source.path).map_err(|error| error.to_string())?;
    file.seek(SeekFrom::Start(offset))
        .map_err(|error| error.to_string())?;
    let mut decoder = source.encoding.new_decoder_without_bom_handling();
    let mut buffer = vec![0; 65536];
    let mut window = String::new();
    while size > 0 {
        if cancel.load(Ordering::Relaxed) {
            return Err("已取消".into());
        }
        let length = size.min(buffer.len() as u64) as usize;
        file.read_exact(&mut buffer[..length])
            .map_err(|error| error.to_string())?;
        size -= length as u64;
        window.reserve(decoder.max_utf8_buffer_length(length).unwrap());
        let (status, _, _) = decoder.decode_to_string(&buffer[..length], &mut window, size == 0);
        debug_assert_eq!(status, encoding_rs::CoderResult::InputEmpty);
        if pattern.is_match(&window) {
            return Ok(true);
        }
        let mut start = window.len().saturating_sub(needle_bytes.saturating_mul(4));
        while !window.is_char_boundary(start) {
            start -= 1;
        }
        window.drain(..start);
    }
    Ok(false)
}
