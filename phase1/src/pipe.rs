//! Bounded replay of raw physical records, independent of pipe read boundaries.
use std::{
    collections::VecDeque,
    io::{self, Read},
};

pub struct Window {
    pub rows: VecDeque<Vec<u8>>,
    pub seen: u64,
    pub bytes: usize,
    pub oversized: u64,
    limit: usize,
}

impl Window {
    pub fn new(limit: usize) -> Self {
        Self {
            rows: VecDeque::new(),
            seen: 0,
            bytes: 0,
            oversized: 0,
            limit,
        }
    }

    pub fn ingest(&mut self, input: impl Read) -> io::Result<()> {
        self.observe(input, |_| {})
    }

    pub fn observe(
        &mut self,
        mut input: impl Read,
        mut update: impl FnMut(&Self),
    ) -> io::Result<()> {
        let mut buf = [0u8; 65536];
        let mut pending = Vec::new();
        let mut oversized = false;
        loop {
            let n = input.read(&mut buf)?;
            if n == 0 {
                break;
            }
            for part in buf[..n].split_inclusive(|&c| c == b'\n') {
                oversized |= pending.len() + part.len() > self.limit;
                if !oversized {
                    pending.extend_from_slice(part);
                }
                if part.ends_with(b"\n") {
                    self.finish(&mut pending, oversized);
                    oversized = false;
                }
            }
            update(self);
        }
        if oversized || !pending.is_empty() {
            self.finish(&mut pending, oversized);
        }
        update(self);
        Ok(())
    }

    fn finish(&mut self, pending: &mut Vec<u8>, oversized: bool) {
        self.seen += 1;
        if oversized {
            self.oversized += 1;
            self.rows.clear();
            self.bytes = 0;
        } else {
            while self.bytes + pending.len() > self.limit || self.rows.len() >= 100_000 {
                self.bytes -= self.rows.pop_front().unwrap().len();
            }
            self.bytes += pending.len();
            self.rows.push_back(pending.clone());
        }
        pending.clear();
    }
}
