//! The numbers an app shows about markets and positions: prices a pool implies, a position valued at them, its profit,
//! borrow and supply rates, debt accrued since a read, yields and staking rewards.
//!
//! Not a contract port, except where a function says so: what every client must show the same way, so it lives here.
//!
//! Built on `triptych-sdk-core` (the contracts' math) and `triptych-sdk-flows` (whose [`prices`] it re-exports).

pub mod lending;
pub mod liquidity;
pub mod payoff;
pub mod pnl;
pub mod portfolio;
pub mod position;
pub mod range_apr;
pub mod rates;
pub mod rewards;
pub mod stats;
pub mod swap;
pub mod swap_fees;
pub mod yields;

use alloy_primitives::U256;
pub use triptych_sdk_flows::prices;

pub(crate) fn to_f64(value: U256) -> f64 {
    f64::from(value)
}

/// `amount` in whole tokens.
pub(crate) fn units(amount: U256, decimals: u8) -> f64 {
    to_f64(amount) / 10_f64.powi(i32::from(decimals))
}
