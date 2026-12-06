//! A position's id (`PositionId.sol`): the index of the adapter it was opened through, in the id's top byte, over
//! its count under that adapter, from 1. A set's first adapter has index 0, so its ids are 1, 2, 3, …; the second's
//! start at 2^248 + 1. An isolated set has one adapter, so its ids are plain counts.

use alloy_primitives::U256;

/// How far up an id its adapter's index sits (`PositionId.ADAPTER_SHIFT`).
pub const ADAPTER_SHIFT: usize = 248;

/// The most adapters a set takes (`PositionId.MAX_ADAPTERS`): an index fills one byte.
pub const MAX_ADAPTERS: u16 = 256;

/// The id of the `count`-th position opened through the adapter at `index` (`PositionId.toId`). A count of 2^248 or
/// more would run into the index, as in the contract; no set reaches it.
#[must_use]
pub fn to_id(index: u8, count: U256) -> U256 {
    U256::from(index).wrapping_shl(ADAPTER_SHIFT) | count
}

/// The index, in its set, of the adapter position `id` was opened through (`PositionId.adapterIndex`).
#[must_use]
pub fn adapter_index(id: U256) -> u8 {
    // The id's top byte: bytes are counted from the lowest
    id.byte(31)
}

/// Position `id`'s count under its adapter, from 1 (`PositionId.number`).
#[must_use]
pub fn number(id: U256) -> U256 {
    // Everything under the top byte
    id & U256::MAX.wrapping_shr(8)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_first_adapters_ids_are_plain_counts() {
        assert_eq!(to_id(0, U256::from(7_u8)), U256::from(7_u8));
        assert_eq!(adapter_index(U256::from(7_u8)), 0);
        assert_eq!(number(U256::from(7_u8)), U256::from(7_u8));
    }

    #[test]
    fn an_id_gives_back_its_adapter_and_count() {
        let id = to_id(1, U256::from(1_u8));
        assert_eq!(id, U256::from(1_u8).wrapping_shl(248) | U256::from(1_u8));
        assert_eq!(adapter_index(id), 1);
        assert_eq!(number(id), U256::from(1_u8));
        assert_eq!(adapter_index(to_id(255, U256::from(3_u8))), 255);
    }
}
