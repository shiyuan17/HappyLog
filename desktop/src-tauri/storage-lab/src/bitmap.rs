use crate::{distribution, ms};
use serde_json::{Value, json};
use std::{hint::black_box, time::Instant};

fn materialize(words: impl ExactSizeIterator<Item = u64>) -> (Vec<u64>, Vec<u32>) {
    let mut output = Vec::with_capacity(words.len());
    let mut prefix = Vec::with_capacity(words.len());
    let mut count = 0;
    for bits in words {
        count += bits.count_ones();
        output.push(bits);
        prefix.push(count);
    }
    (output, prefix)
}

pub fn run(rows: usize) -> Value {
    let membership = (1..=rows)
        .map(|line| (line % 128 / 64) as u8 * 2 + u8::from(line.is_multiple_of(100)))
        .collect::<Vec<_>>();
    let start = Instant::now();
    let masks = membership
        .chunks(64)
        .map(|block| {
            let mut error = 0u64;
            let mut service = 0u64;
            for (bit, &group) in block.iter().enumerate() {
                error |= u64::from(group & 1) << bit;
                service |= u64::from(group >> 1) << bit;
            }
            (error, service)
        })
        .collect::<Vec<_>>();
    let mut report = json!({"rows":rows, "precompute_ms": ms(start),
        "mask_bytes":std::mem::size_of_val(masks.as_slice())});
    let mut selected = [0u64; 256];
    selected[3] = 1;
    let scan = || {
        let table = black_box(&selected);
        materialize(black_box(&membership).chunks(64).map(|block| {
            let mut bits = 0;
            for (bit, &group) in block.iter().enumerate() {
                bits |= table[group as usize] << bit;
            }
            bits
        }))
    };
    let intersect = || {
        materialize(
            black_box(&masks)
                .iter()
                .map(|&(error, service)| error & service),
        )
    };
    let mut scan_times = Vec::new();
    let mut and_times = Vec::new();
    let mut measure = |fast: bool| {
        let start = Instant::now();
        if fast {
            let result = intersect();
            and_times.push(ms(start));
            result
        } else {
            let result = scan();
            scan_times.push(ms(start));
            result
        }
    };
    for round in 0..5 {
        let first = measure(round % 2 == 0);
        let second = measure(round % 2 != 0);
        assert!(first == second);
        report["matches"] = json!(first.1.last());
    }
    report["scan_ms"] = distribution(scan_times);
    report["and_ms"] = distribution(and_times);
    report
}
