//! What a swap costs, for display: its price impact, a pool's spread, and the amount to sell for an amount wanted.

use alloy_primitives::U256;

use super::units;
use triptych_sdk_core::{Error, Result};
use triptych_sdk_flows::range::floor_to_u256;

/// Added to an amount estimated from prices alone, for the fees and price impact a real quote will carry: 0.3%.
const ESTIMATE_MARGIN: f64 = 1.003;

/// The share of a swap's value lost between what is paid and what is received, both in USD at market prices
/// (0.01 is 1%). Zero for a swap that receives more than it pays, and for nothing paid.
#[must_use]
pub fn price_impact(paid_usd: f64, received_usd: f64) -> f64 {
    if paid_usd <= 0.0 {
        return 0.0;
    }
    (1.0 - received_usd / paid_usd).max(0.0)
}

/// A pool's spread as a share of its price: the gap between what a buy pays, `price / (1 - fee)`, and what a sell
/// gets, `price · (1 - fee)`. About twice the fee. `fee` is a share (0.003 is 0.3%).
#[must_use]
pub fn spread(fee: f64) -> f64 {
    let keep = 1.0 - fee;
    1.0 / keep - keep
}

/// About what to sell to receive `wanted` of another token, from the two tokens' USD prices alone, with 0.3% on top
/// for fees and price impact. A first guess before any quote: with a quote, use
/// [`input_for_output`](triptych_sdk_flows::slippage::input_for_output).
///
/// # Errors
///
/// [`Error::PriceNotUsable`] when a price is not positive, or the amount does not fit 256 bits.
pub fn input_for_output_at_prices(
    wanted: U256,
    decimals_out: u8,
    decimals_in: u8,
    price_out_usd: f64,
    price_in_usd: f64,
) -> Result<U256> {
    if price_out_usd <= 0.0 || price_in_usd <= 0.0 || price_out_usd.is_nan() || price_in_usd.is_nan() {
        return Err(Error::PriceNotUsable);
    }
    let whole = units(wanted, decimals_out) * price_out_usd * ESTIMATE_MARGIN / price_in_usd;
    floor_to_u256(whole * 10_f64.powi(i32::from(decimals_in))).ok_or(Error::PriceNotUsable)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn impact_is_the_value_lost_and_never_negative() {
        assert!((price_impact(100.0, 99.0) - 0.01).abs() < 1e-12);
        assert!(price_impact(100.0, 101.0).abs() < f64::EPSILON);
        assert!(price_impact(0.0, 5.0).abs() < f64::EPSILON);
    }

    #[test]
    fn spread_is_about_twice_the_fee() {
        assert!((spread(0.003) - 0.006_009_027).abs() < 1e-9);
        assert!(spread(0.0).abs() < f64::EPSILON);
    }

    #[test]
    fn an_input_from_prices_carries_the_margin() {
        // 1 ETH (18 decimals) wanted at $3,000, paid in a 6-decimal dollar: 3,009
        let eth = U256::from(10_u64.pow(18));
        let pay = input_for_output_at_prices(eth, 18, 6, 3_000.0, 1.0).unwrap();
        assert!(pay.abs_diff(U256::from(3_009_000_000_u64)) <= U256::from(1_u8));
        assert!(input_for_output_at_prices(eth, 18, 6, 3_000.0, 0.0).is_err());
    }
}
