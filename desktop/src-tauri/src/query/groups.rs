use super::Fallible;
use rusqlite::{Connection, functions::FunctionFlags};
#[derive(Default)]
struct Groups {
    segments: Vec<Segment>,
}
const SEGMENT_ROWS: usize = 1 << 20;

#[test]
fn selected_rank_skips_empty_segments_and_maps_full_and_partial_segments() {
    let db = Connection::open_in_memory().unwrap();
    let mut index = Groups::default();
    for _ in 0..3 {
        index.segments.push(Segment {
            len: SEGMENT_ROWS,
            groups: 1,

            ..Default::default()
        });
    }
    index.segments.push(Segment {
        len: 69,
        groups: 2,
        membership: (0..69).map(|id| u8::from(id == 4 || id == 68)).collect(),
        ..Default::default()
    });
    let mut chosen = vec![[0; 256]; 4];
    chosen[1][0] = 1;
    chosen[3][1] = 1;
    let total = SEGMENT_ROWS as u64 + 2;
    let window = index
        .register_positions(&db, chosen, total, &Default::default())
        .unwrap();
    assert_eq!(
        window(total as usize - 3, 64),
        [
            (SEGMENT_ROWS * 2) as u64,
            (SEGMENT_ROWS * 3 + 5) as u64,
            (SEGMENT_ROWS * 3 + 69) as u64
        ]
    );
    let locate = |rank: u64| {
        db.query_row("SELECT selected_row(?)", [rank], |row| {
            row.get::<_, Option<usize>>(0)
        })
        .unwrap()
    };
    assert_eq!(locate(0), None);
    assert_eq!(locate(1), Some(SEGMENT_ROWS + 1));
    assert_eq!(locate(total - 2), Some(SEGMENT_ROWS * 2));
    assert_eq!(locate(total - 1), Some(SEGMENT_ROWS * 3 + 5));
    assert_eq!(locate(total), Some(SEGMENT_ROWS * 3 + 69));
    assert_eq!(locate(total + 1), None);
}

#[derive(Default)]
struct Segment {
    hot: super::bitmap::Hot,
    groups: usize,
    membership: Vec<u8>,

    len: usize,
}
impl Groups {
    fn register_positions(
        &self,
        db: &Connection,
        selected: Vec<[u64; 256]>,
        count: u64,
        cancelled: &std::sync::atomic::AtomicBool,
    ) -> Fallible<super::Window> {
        let mut segments = Vec::new();
        let mut end = 0u32;
        if count != 0 {
            for (index, (segment, selected)) in self.segments.iter().zip(selected).enumerate() {
                if cancelled.load(std::sync::atomic::Ordering::Relaxed) {
                    return Err("已取消".into());
                }
                let active = &selected[..segment.groups];
                if active.iter().all(|&flag| flag == 0) {
                    continue;
                }
                let bitmap = if active.iter().all(|&flag| flag == 1) {
                    end += segment.len as u32;
                    None
                } else {
                    let mask = segment.hot.select(&segment.membership, &selected);
                    end += mask.count();
                    Some(mask)
                };
                segments.push((end, index * SEGMENT_ROWS, bitmap));
            }
        }
        debug_assert_eq!(u64::from(end), count);
        let selection = std::sync::Arc::new(segments);
        let segments = selection.clone();
        db.create_scalar_function(
            "selected_row",
            1,
            FunctionFlags::SQLITE_DETERMINISTIC | FunctionFlags::SQLITE_UTF8,
            move |ctx| {
                let rank = ctx.get::<i64>(0)?;
                if rank <= 0 || rank > i64::from(end) {
                    return Ok(None);
                }
                let rank = rank as u32;
                let index = segments.partition_point(|entry| entry.0 < rank);
                let (_, base, mask) = &segments[index];
                let local = rank - if index == 0 { 0 } else { segments[index - 1].0 };
                let offset = mask
                    .as_ref()
                    .map_or_else(|| local as usize - 1, |mask| mask.offset(local));
                Ok(Some((base + offset + 1) as u64))
            },
        )?;
        Ok(Box::new(move |start, limit| {
            let mut rows = Vec::with_capacity(limit);
            let first = selection.partition_point(|entry| entry.0 as usize <= start);
            let mut previous = if first == 0 {
                0
            } else {
                selection[first - 1].0 as usize
            };
            for (end, base, mask) in &selection[first..] {
                let skip = start.saturating_sub(previous);
                if let Some(mask) = mask {
                    mask.append(*base, skip as u32 + 1, limit, &mut rows);
                } else {
                    let available = *end as usize - previous;
                    let until = available.min(skip + limit - rows.len());
                    rows.extend((skip..until).map(|offset| (base + offset + 1) as u64));
                }
                if rows.len() == limit {
                    break;
                }
                previous = *end as usize;
            }
            rows
        }))
    }
}
