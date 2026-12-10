//! A range's APR from the pool's fee growth: the one definition every APR an app quotes for a range comes from.
//!
//! A pool of concentrated liquidity has no single APR: a position earns by its range. What every range shares is what
//! the pool paid each unit of liquidity in range, its fee growth. [`full_range_apr`] makes that the APR of a
//! full-range position, [`concentration`] says how many times more liquidity a dollar buys in a narrower range, and
//! [`range_apr`] is their product, less what the holder doesn't keep. Rewards paid to staked liquidity go the same
//! way, from [`full_range_rewards_apr`].
//!
//! `f64`, for display.

use alloy_primitives::{U160, U256};

use super::to_f64;
use super::yields::holder_keep;

const SECONDS_PER_YEAR: f64 = 365.0 * 86_400.0;

/// A raw sqrt price (token1 base units per token0 base unit) out of its Q96 fixed point.
fn sqrt_price(sqrt_price_x96: U160) -> f64 {
    to_f64(U256::from(sqrt_price_x96)) / 2_f64.powi(96)
}

/// What a full-range position earned in fees over `seconds`, scaled to a year, over its value (0.07 = 7%).
///
/// `fee_growth0_x128` and `fee_growth1_x128` are what the pool paid each unit of liquidity in range over those
/// seconds, in each token and times 2^128: the change in the pool's `feeGrowthGlobal0X128` and
/// `feeGrowthGlobal1X128` between two reads, or the same summed from its swaps. Token0's fees are valued at the pool
/// price, so the rate needs no USD price and no decimals. It is before any cut ([`range_apr`] takes it), and a
/// position earns it only while in range. `None` without a window or a price.
#[must_use]
pub fn full_range_apr(
    fee_growth0_x128: U256,
    fee_growth1_x128: U256,
    sqrt_price_x96: U160,
    seconds: f64,
) -> Option<f64> {
    if !seconds.is_finite() || seconds <= 0.0 || sqrt_price_x96.is_zero() {
        return None;
    }
    let sqrt = sqrt_price(sqrt_price_x96);
    let q128 = 2_f64.powi(128);
    // What one unit of liquidity earned, in token1: its token0 fees at the pool price (the sqrt price squared)
    let fees = (to_f64(fee_growth0_x128) / q128) * sqrt * sqrt + to_f64(fee_growth1_x128) / q128;
    // One unit of full-range liquidity holds `sqrt` of token1 and as much again in token0
    let value = 2.0 * sqrt;
    Some((fees / value) * (SECONDS_PER_YEAR / seconds))
}

/// What a pool paid each unit of liquidity in range over one window of time (a day, say): the change in its fee
/// growth in each token, times 2^128, and the seconds it covers.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
#[cfg_attr(
    feature = "serde",
    derive(serde::Serialize, serde::Deserialize),
    serde(rename_all = "camelCase")
)]
#[cfg_attr(feature = "wasm", derive(tsify::Tsify))]
pub struct FeeGrowthWindow {
    /// In token0.
    pub fee_growth0_x128: U256,
    /// In token1.
    pub fee_growth1_x128: U256,
    /// The seconds it covers: 0 for a window before the pool's history starts.
    pub seconds: f64,
}

/// [`full_range_apr`] on a typical one of `windows`: the median of their rates, each valued at the pool price
/// `sqrt_price_x96`. A median, not a mean: a day or two of unusual trading doesn't move it, and a change that lasts
/// past half the windows does. Windows with no seconds are left out. `None` without any window or a price.
#[must_use]
pub fn typical_full_range_apr(windows: &[FeeGrowthWindow], sqrt_price_x96: U160) -> Option<f64> {
    let mut rates: Vec<f64> = windows
        .iter()
        .filter_map(|w| full_range_apr(w.fee_growth0_x128, w.fee_growth1_x128, sqrt_price_x96, w.seconds))
        .collect();
    rates.sort_by(f64::total_cmp);
    // The upper half holds the middle rate, or the upper of the two middle ones when the count is even
    let (lower, upper) = rates.split_at(rates.len() / 2);
    match (lower.last(), upper.first()) {
        (Some(&below), Some(&middle)) if lower.len() == upper.len() => Some(f64::midpoint(below, middle)),
        (_, middle) => middle.copied(),
    }
}

/// What staked liquidity earns in rewards a year at full range, over its value (0.07 = 7%): [`full_range_apr`] for
/// rewards, so a range's rewards APR is this times its [`concentration`] ([`range_apr`]).
///
/// `per_year_usd` is what `liquidity` staked in range is paid a year
/// ([`fables_rewards_per_year`](super::rewards::fables_rewards_per_year)). Rewards are not paid in the pool's tokens,
/// so this needs a price where the fee rate needs none: `token1_usd` a whole token1, of `decimals1` decimals. `None`
/// without liquidity or a price.
#[must_use]
pub fn full_range_rewards_apr(
    per_year_usd: f64,
    liquidity: U256,
    sqrt_price_x96: U160,
    token1_usd: f64,
    decimals1: u8,
) -> Option<f64> {
    let priced = token1_usd.is_finite() && token1_usd > 0.0;
    if liquidity.is_zero() || sqrt_price_x96.is_zero() || !priced {
        return None;
    }
    // At full range each unit of liquidity holds `sqrt` of token1 and as much again in token0
    let value1 = 2.0 * to_f64(liquidity) * sqrt_price(sqrt_price_x96);
    let value_usd = (value1 / 10_f64.powi(i32::from(decimals1))) * token1_usd;
    Some(per_year_usd / value_usd)
}

/// How many times more liquidity a dollar buys in the range between `sqrt_pa_x96` and `sqrt_pb_x96` (either order)
/// than at full range, at the pool price: 1 at full range, about 40 at 5% either side. Zero out of range, where a
/// position earns nothing.
///
/// The range is in while the price is at or above its lower end and below its upper end, as a pool counts it.
#[must_use]
pub fn concentration(sqrt_price_x96: U160, sqrt_pa_x96: U160, sqrt_pb_x96: U160) -> f64 {
    let lower = sqrt_pa_x96.min(sqrt_pb_x96);
    let upper = sqrt_pa_x96.max(sqrt_pb_x96);
    if sqrt_price_x96 < lower || sqrt_price_x96 >= upper {
        return 0.0;
    }
    let sqrt = to_f64(U256::from(sqrt_price_x96));
    concentration_at(to_f64(U256::from(lower)) / sqrt, sqrt / to_f64(U256::from(upper)))
}

/// [`concentration`] for a range `below` and `above` the price, as fractions of it (0.05 = 5%): from
/// `price * (1 - below)` to `price * (1 + above)`. `None` for a range with no width or a malformed one (a negative
/// or non-number end, or `below` over 1).
#[must_use]
pub fn concentration_of(below: f64, above: f64) -> Option<f64> {
    let valid = (0.0..=1.0).contains(&below) && above >= 0.0 && below + above > 0.0;
    if !valid {
        return None;
    }
    Some(concentration_at((1.0 - below).sqrt(), 1.0 / (1.0 + above).sqrt()))
}

/// The concentration of a range the price is in, from two ratios of sqrt prices, each at most 1: the lower end over
/// the price, and the price over the upper end. A unit of liquidity there is worth `2 - lower - upper` sqrt prices of
/// token1, against 2 at full range.
fn concentration_at(lower_over_price: f64, price_over_upper: f64) -> f64 {
    2.0 / (2.0 - lower_over_price - price_over_upper)
}

/// What a new position keeps of a range's APR once its own liquidity joins the pool's: the pool's liquidity in range
/// over that plus `added`. Close to 1 for a small position; 1 in a pool with none, where there is no APR to dilute.
#[must_use]
pub fn dilution(pool_liquidity: U256, added: U256) -> f64 {
    if pool_liquidity.is_zero() {
        return 1.0;
    }
    let pool = to_f64(pool_liquidity);
    pool / (pool + to_f64(added))
}

/// What a holder earns a year in a range, over the position's size, while it is in range: the pool's
/// [`full_range_apr`] times the range's [`concentration`], times what the holder keeps of it. `keep` is the DEX's
/// share for liquidity providers (1 on Uniswap) and `cut_wad` the protocol's cut (1e18 = 100%), as read from the
/// chain: see [`holder_keep`].
#[must_use]
pub fn range_apr(full_range_apr: f64, concentration: f64, keep: f64, cut_wad: U256) -> f64 {
    full_range_apr * concentration * holder_keep(keep, cut_wad)
}

#[cfg(test)]
mod tests {
    use super::*;

    const DAY: f64 = 86_400.0;

    fn close(a: f64, b: f64) -> bool {
        (a - b).abs() <= 1e-9 * b.abs().max(1.0)
    }

    /// `ratio` of the sqrt price `one`, as a sqrt price.
    fn sqrt_at(one: U160, ratio: f64) -> U160 {
        let scaled = to_f64(U256::from(one)) * ratio.sqrt();
        U160::from(scaled)
    }

    #[test]
    fn a_full_range_position_earns_its_fees_over_its_value() {
        // Price 4 (sqrt 2): a unit of full-range liquidity holds 2 of token1 and 0.5 of token0, worth 4 of token1
        let sqrt = U160::from(2_u8) << 96;
        let one = U256::from(1_u8) << 128;
        // A day paid each unit 0.001 of token0 (0.004 of token1 at the price) and 0.004 of token1
        let growth0 = one / U256::from(1_000_u16);
        let growth1 = one / U256::from(250_u16);
        let apr = full_range_apr(growth0, growth1, sqrt, DAY).unwrap();
        assert!(close(apr, (0.008 / 4.0) * 365.0));
        // Twice the window at the same growth is half the rate
        assert!(close(
            full_range_apr(growth0, growth1, sqrt, 2.0 * DAY).unwrap(),
            apr / 2.0
        ));
        assert_eq!(full_range_apr(growth0, growth1, sqrt, 0.0), None);
        assert_eq!(full_range_apr(growth0, growth1, U160::ZERO, DAY), None);
    }

    #[test]
    fn the_typical_window_is_the_median_so_a_spike_moves_nothing() {
        let sqrt = U160::from(1_u8) << 96;
        let one = U256::from(1_u8) << 128;
        // At price 1 a unit of full-range liquidity is worth 2 of token1: paid 0.002 of token1 a day is 0.1% a day
        let day = |thousandths: u16| FeeGrowthWindow {
            fee_growth0_x128: U256::ZERO,
            fee_growth1_x128: one * U256::from(thousandths) / U256::from(1_000_u16),
            seconds: DAY,
        };
        let rate = |thousandths: f64| thousandths / 2_000.0 * 365.0;
        let week = [day(2), day(3), day(2), day(40), day(1), day(2), day(50)];
        assert!(close(typical_full_range_apr(&week, sqrt).unwrap(), rate(2.0)));
        // An even count takes the middle two; a window before the history starts is left out
        let mut short = [day(1), day(2), day(4), day(8)];
        assert!(close(typical_full_range_apr(&short, sqrt).unwrap(), rate(3.0)));
        short[3].seconds = 0.0;
        assert!(close(typical_full_range_apr(&short, sqrt).unwrap(), rate(2.0)));
        assert_eq!(typical_full_range_apr(&[], sqrt), None);
        assert_eq!(typical_full_range_apr(&week, U160::ZERO), None);
    }

    #[test]
    fn a_days_fee_growth_of_a_live_pool_reads_as_its_apr() {
        // Uniswap v3 ETH/USDG 0.01% on Robinhood Chain, blocks 132231380 to 133047180 (86,330 seconds)
        let growth0 = U256::from_str_radix("1697322849199720215612746733700409411864", 10).unwrap();
        let growth1 = U256::from_str_radix("2458100896214632141001881699940", 10).unwrap();
        let sqrt = U160::from_str_radix("3025229757716239754038075", 10).unwrap();
        let apr = full_range_apr(growth0, growth1, sqrt, 86_330.0).unwrap();
        assert!((apr - 0.0694).abs() < 0.0002);
    }

    #[test]
    fn staked_liquidity_earns_its_rewards_over_its_full_range_value() {
        // Price 4 (sqrt 2): a whole unit of liquidity (1e18) at full range is worth 4 whole token1 of 18 decimals
        let sqrt = U160::from(2_u8) << 96;
        let liquidity = U256::from(1_000_000_000_000_000_000_u64);
        // Paid $1 a year, with token1 at $1: 25% on $4
        assert!(close(
            full_range_rewards_apr(1.0, liquidity, sqrt, 1.0, 18).unwrap(),
            0.25
        ));
        // Token1 at $2 doubles the value, and twice the liquidity sharing the same pay halves the rate again
        assert!(close(
            full_range_rewards_apr(1.0, liquidity, sqrt, 2.0, 18).unwrap(),
            0.125
        ));
        let twice = liquidity * U256::from(2_u8);
        assert!(close(
            full_range_rewards_apr(1.0, twice, sqrt, 2.0, 18).unwrap(),
            0.0625
        ));
        // The same raw amount of a 6-decimal token1 is 1e12 times as many whole tokens
        assert!(close(
            full_range_rewards_apr(1e12, liquidity, sqrt, 1.0, 6).unwrap(),
            0.25
        ));
        assert_eq!(full_range_rewards_apr(1.0, U256::ZERO, sqrt, 1.0, 18), None);
        assert_eq!(full_range_rewards_apr(1.0, liquidity, U160::ZERO, 1.0, 18), None);
        assert_eq!(full_range_rewards_apr(1.0, liquidity, sqrt, 0.0, 18), None);
        assert_eq!(full_range_rewards_apr(1.0, liquidity, sqrt, f64::NAN, 18), None);
    }

    #[test]
    fn a_narrower_range_buys_more_liquidity() {
        // 5% either side holds about 40 times a full range's liquidity per dollar, 1% about 200 times
        assert!((concentration_of(0.05, 0.05).unwrap() - 40.47).abs() < 0.01);
        assert!((concentration_of(0.01, 0.01).unwrap() - 200.5).abs() < 0.1);
        // From zero to no upper end is the full range
        assert!(close(concentration_of(1.0, f64::INFINITY).unwrap(), 1.0));
        // One-sided ranges count: all of it above the price
        assert!(concentration_of(0.0, 0.1).unwrap() > concentration_of(0.1, 0.1).unwrap());
        for malformed in [(0.0, 0.0), (-0.1, 0.1), (1.5, 0.1), (0.1, -0.1), (f64::NAN, 0.1)] {
            assert_eq!(concentration_of(malformed.0, malformed.1), None);
        }
    }

    #[test]
    fn sqrt_prices_and_fractions_agree() {
        let price = U160::from(1_u8) << 96;
        let lower = sqrt_at(price, 0.95);
        let upper = sqrt_at(price, 1.05);
        let exact = concentration(price, lower, upper);
        assert!((exact - concentration_of(0.05, 0.05).unwrap()).abs() < 1e-6);
        // Either order of the ends
        assert!(close(concentration(price, upper, lower), exact));
    }

    #[test]
    fn out_of_range_earns_nothing() {
        let price = U160::from(1_u8) << 96;
        let lower = sqrt_at(price, 0.95);
        let upper = sqrt_at(price, 1.05);
        // In at the lower end, out at the upper end, as a pool counts a tick
        assert!(concentration(lower, lower, upper) > 0.0);
        assert!(concentration(upper, lower, upper).abs() < f64::EPSILON);
        assert!(concentration(sqrt_at(price, 1.2), lower, upper).abs() < f64::EPSILON);
        assert!(concentration(price, lower, lower).abs() < f64::EPSILON);
    }

    #[test]
    fn a_large_position_dilutes_its_own_apr() {
        let pool = U256::from(900_u16);
        assert!(close(dilution(pool, U256::from(100_u8)), 0.9));
        assert!(close(dilution(pool, U256::ZERO), 1.0));
        assert!(close(dilution(U256::ZERO, U256::from(100_u8)), 1.0));
    }

    #[test]
    fn the_holder_keeps_what_the_dex_and_the_protocol_leave() {
        let cut = U256::from(20_000_000_000_000_000_u64);
        // 7% at full range, 40 times concentrated, a DEX that keeps 10% and a 2% cut
        assert!(close(range_apr(0.07, 40.0, 0.9, cut), 0.07 * 40.0 * 0.9 * 0.98));
        // No cut today: the whole rate
        assert!(close(range_apr(0.07, 40.0, 1.0, U256::ZERO), 2.8));
        assert!(range_apr(0.07, 0.0, 1.0, U256::ZERO).abs() < f64::EPSILON);
    }
}
