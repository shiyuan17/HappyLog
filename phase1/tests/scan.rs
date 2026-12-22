use happylog_probe::{Config, Control, pipe::Window, preview, scan};
use std::{
    fs,
    io::{self, Read},
    path::PathBuf,
    sync::atomic::Ordering,
};

struct Fixture(PathBuf);
impl Fixture {
    fn create(name: &str, bytes: &[u8]) -> Self {
        let path = std::env::temp_dir().join(format!("happylog-{}-{name}", std::process::id()));
        let mut f = fs::File::create_new(&path).unwrap();
        std::io::Write::write_all(&mut f, bytes).unwrap();
        Self(path)
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}
fn config(chunk: usize, stride: usize) -> Config {
    Config {
        chunk,
        stride,
        workers: 2,
        nocache: false,
    }
}

#[test]
fn every_chunk_boundary_preserves_matches_and_exact_row_offsets() {
    let text = "aaaaa\n中文\r\n\n🐾中文\nlast";
    let f = Fixture::create("split", text.as_bytes());
    let expected: Vec<_> = text
        .match_indices('\n')
        .map(|(pos, _)| pos as u64 + 1)
        .collect();
    for (needle, stride) in [("aa", 1), ("中文", 3), ("文\r\n\n🐾", 32), ("none", 2)] {
        for chunk in 1..=text.len() {
            let out = scan(
                std::slice::from_ref(&f.0),
                config(chunk, stride),
                needle.as_bytes(),
                &Control::default(),
            )
            .unwrap();
            let index = &out[0];
            assert_eq!(index.rows, 5);
            assert_eq!(index.hits, text.matches(needle).count() as u64);
            assert_eq!(index.first, text.find(needle).map(|x| x as u64));
            for (row, offset) in std::iter::once(&0).chain(&expected).enumerate() {
                assert_eq!(index.locate(&f.0, stride, row as u64).unwrap(), *offset);
            }
        }
    }
}

#[test]
fn no_phantom_rows_or_matches_across_file_boundaries() {
    let files = [
        Fixture::create("one", b"HAPPY"),
        Fixture::create("empty", b""),
        Fixture::create("two", b"LOG\n"),
    ];
    let paths = files.each_ref().map(|f| f.0.clone());
    for stride in [0, 1, 256] {
        let result = scan(&paths, config(2, stride), b"HAPPYLOG", &Control::default()).unwrap();
        assert_eq!(
            result.iter().map(|idx| idx.rows).collect::<Vec<_>>(),
            [1, 0, 1]
        );
        assert!(result.iter().all(|idx| idx.hits == 0));
        assert_eq!(result[2].offsets.len(), usize::from(stride != 0));
    }
}
#[test]
fn end_preview_is_independent_of_the_index() {
    let mut text = vec![b'x'; 200000];
    text.extend_from_slice("\n尾部标记".as_bytes());
    let f = Fixture::create("giant", &text);
    assert_eq!(preview(&f.0, true).unwrap().last().unwrap(), "尾部标记");
    let ctl = Control::default();
    ctl.cancel.store(true, Ordering::Relaxed);
    assert!(
        scan(std::slice::from_ref(&f.0), config(64, 1), b"x", &ctl)
            .unwrap()
            .is_empty()
    );
    assert_eq!(ctl.bytes.load(Ordering::Relaxed), 0);
}
#[test]
fn truncated_source_is_not_reported_as_zero_hits() {
    let f = Fixture::create("replaced", b"a\nb\nc");
    let out = scan(
        std::slice::from_ref(&f.0),
        config(2, 256),
        b"c",
        &Control::default(),
    )
    .unwrap();
    fs::write(&f.0, b"a").unwrap();
    assert!(out[0].locate(&f.0, 256, 2).is_err());
}

struct SingleByte<'a>(&'a [u8]);
impl Read for SingleByte<'_> {
    fn read(&mut self, b: &mut [u8]) -> io::Result<usize> {
        self.0.read(&mut b[..1])
    }
}
#[test]
fn pipe_retains_whole_utf8_records_and_counts_final_line_once() {
    let mut w = Window::new(10);
    w.ingest(SingleByte("first\n中\r\nlast".as_bytes()))
        .unwrap();
    assert_eq!((w.seen, w.bytes, w.oversized), (3, 9, 0));
    assert_eq!(w.rows[0], "中\r\n".as_bytes());
    assert_eq!(w.rows[1], b"last");
}
#[test]
fn oversized_pipe_entry_reports_a_gap_and_resumes() {
    let mut w = Window::new(4);
    w.ingest(&b"a\n1234\nb\n"[..]).unwrap();
    assert_eq!((w.seen, w.oversized, w.bytes), (3, 1, 2));
    assert_eq!(w.rows[0], b"b\n");
}
