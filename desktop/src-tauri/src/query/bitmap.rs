use std::sync::Arc;
#[cfg(test)]
use std::sync::Mutex;

#[cfg(test)]
type Groups = [u64; 4];

#[cfg(test)]
#[derive(Default)]
pub(super) struct Hot(Mutex<Recent>);

#[cfg(test)]
#[derive(Default)]
struct Recent {
    seen: Vec<Groups>,
    masks: Vec<(Groups, Arc<Bitmap>)>,
}

pub(super) struct Bitmap {
    words: Vec<u64>,
    prefix: Vec<u32>,
}

impl Bitmap {
    pub(super) fn build(bits: impl ExactSizeIterator<Item = u64>) -> Arc<Self> {
        let mut words = Vec::with_capacity(bits.len());
        let mut prefix = Vec::with_capacity(bits.len());
        let mut total = 0;
        for word in bits {
            words.push(word);
            total += word.count_ones();
            prefix.push(total);
        }
        Arc::new(Self { words, prefix })
    }

    #[cfg(test)]
    pub(super) fn count(&self) -> u32 {
        self.prefix.last().copied().unwrap_or(0)
    }

    pub(super) fn offset(&self, rank: u32) -> usize {
        let index = self.prefix.partition_point(|&end| end < rank);
        let mut bits = self.words[index];
        let previous = self.prefix[index] - bits.count_ones();
        for _ in 0..(rank - previous - 1) {
            bits &= bits - 1;
        }
        index * 64 + bits.trailing_zeros() as usize
    }

    pub(super) fn contains(&self, index: usize) -> bool {
        self.words[index / 64] & (1 << (index % 64)) != 0
    }
    #[cfg(test)]
    pub(super) fn append(&self, base: usize, rank: u32, limit: usize, rows: &mut Vec<u64>) {
        let first = self.offset(rank);
        let mut index = first / 64;
        let mut bits = self.words[index] & (u64::MAX << (first % 64));
        while rows.len() < limit {
            if bits == 0 {
                let end = self.prefix[index];
                if end == self.count() {
                    break;
                }
                index += 1;
                if self.words[index] == 0 {
                    index += self.prefix[index..].partition_point(|&value| value == end);
                }
                bits = self.words[index];
            }
            rows.push((base + index * 64 + bits.trailing_zeros() as usize + 1) as u64);
            bits &= bits - 1;
        }
    }
}

#[cfg(test)]
impl Hot {
    pub(super) fn bytes(&self) -> usize {
        self.0
            .lock()
            .unwrap()
            .masks
            .iter()
            .map(|(_, mask)| {
                mask.words.capacity() * size_of::<u64>() + mask.prefix.capacity() * size_of::<u32>()
            })
            .sum()
    }

    pub(super) fn select(&self, membership: &[u8], selected: &[u64; 256]) -> Arc<Bitmap> {
        let mut key = [0u64; 4];
        for (id, &value) in selected.iter().enumerate() {
            key[id / 64] |= value << (id % 64);
        }
        let mut recent = self.0.lock().unwrap();
        if let Some(index) = recent.masks.iter().position(|entry| entry.0 == key) {
            let entry = recent.masks.remove(index);
            let mask = entry.1.clone();
            recent.masks.push(entry);
            return mask;
        }
        if let [(left, first), (right, second)] = recent.masks.as_slice()
            && (0..4).all(|index| left[index] & right[index] == key[index])
        {
            let (first, second) = (first.clone(), second.clone());
            drop(recent);
            return Bitmap::build(
                first
                    .words
                    .iter()
                    .zip(&second.words)
                    .map(|(left, right)| left & right),
            );
        }
        let admit = recent.seen.contains(&key);
        if !admit {
            if recent.seen.len() == 4 {
                recent.seen.remove(0);
            }
            recent.seen.push(key);
        }
        drop(recent);
        let mask = Bitmap::build(membership.chunks(64).map(|chunk| {
            let mut word = 0;
            for (bit, &id) in chunk.iter().enumerate() {
                word |= selected[id as usize] << bit;
            }
            word
        }));
        if admit {
            let mut recent = self.0.lock().unwrap();
            if !recent.masks.iter().any(|entry| entry.0 == key) {
                if recent.masks.len() == 2 {
                    recent.masks.remove(0);
                }
                recent.masks.push((key, mask.clone()));
            }
        }
        mask
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hot_masks_intersect_and_evict_without_invalidating_live_pages() {
        let ids = (0..1031)
            .map(|number| (number % 256) as u8)
            .collect::<Vec<_>>();
        let hot = Hot::default();
        let select = |bits| {
            hot.select(
                &ids,
                &std::array::from_fn(|id| u64::from(id & bits == bits)),
            )
        };
        let first = select(1);
        assert_eq!(hot.bytes(), 0);
        let cached = select(1);
        assert!(Arc::ptr_eq(&cached, &select(1)));
        select(2);
        select(2);
        let both = select(3);
        let expected = ids
            .iter()
            .enumerate()
            .filter(|(_, id)| **id & 3 == 3)
            .map(|(index, _)| index)
            .collect::<Vec<_>>();
        assert_eq!(both.count() as usize, expected.len());
        for (index, offset) in expected.into_iter().enumerate() {
            assert_eq!(both.offset(index as u32 + 1), offset);
        }
        select(4);
        select(4);
        assert_eq!(hot.bytes(), 2 * 12 * ids.len().div_ceil(64));
        assert!(!Arc::ptr_eq(&cached, &select(1)));
        assert_eq!(cached.offset(cached.count()), first.offset(first.count()));
    }
}
