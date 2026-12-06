//! Staking rewards: what a Fables pool pays the liquidity staked in it (its weekly budget), as a pool APR and as USD
//! a year to one position.
//!
//! `f64`, for display: reward tokens are priced off-chain, and Fables' budget rules are its app's, not a contract's.

use alloy_primitives::{U160, U256};

use super::liquidity::sqrt_at_tick;
use super::{to_f64, units};
use triptych_sdk_core::Result;
use triptych_sdk_core::num::Checked;
use triptych_sdk_core::uniswap::mul_div;

/// Fables' app annualizes a week by 365 / 7.
const WEEKS_PER_YEAR: f64 = 365.0 / 7.0;
const DAYS_PER_WEEK: f64 = 7.0;
/// FABLES' decimals.
const FABLES_DECIMALS: u8 = 18;
/// Fables' fee credit: a week pays at most 1.5x the staked LPs' swap fees plus 2x the pool's incentives.
const FEE_CREDIT: f64 = 1.5;
const INCENTIVE_CREDIT: f64 = 2.0;
/// Fables quotes a pool's APR for a new deposit of 2% of its in-range TVL, at most $10,000, staked next to its
/// stakers: a pool with almost nothing staked doesn't show its whole budget over a few dollars.
const QUOTE_SHARE: f64 = 0.02;
const QUOTE_MAX_USD: f64 = 10_000.0;

/// The staked share of the pool's liquidity in range, 1 at most; `None` while none is staked or in range.
fn staked_share(staked: U256, pool_liquidity: U256) -> Option<f64> {
    if staked.is_zero() || pool_liquidity.is_zero() {
        return None;
    }
    Some((to_f64(staked) / to_f64(pool_liquidity)).min(1.0))
}

/// `total` split across `weights` in proportion, each part rounded down and the dust added to the largest weight,
/// so the parts add up to `total`: rewards paid to an account as one sum (Fables pays FABLES per wallet), shown
/// per position. Equal parts while every weight is zero; empty without weights.
///
/// # Errors
///
/// [`triptych_sdk_core::Error::Overflow`] on absurd weights.
pub fn split_pro_rata(total: U256, weights: &[U256]) -> Result<Vec<U256>> {
    let even = vec![U256::from(1); weights.len()];
    let weights = if weights.iter().all(U256::is_zero) {
        even.as_slice()
    } else {
        weights
    };
    let mut sum = U256::ZERO;
    for weight in weights {
        sum = sum.try_add(*weight)?;
    }
    let mut parts = weights
        .iter()
        .map(|weight| mul_div(total, *weight, sum))
        .collect::<Result<Vec<_>>>()?;
    let mut paid = U256::ZERO;
    for part in &parts {
        paid = paid.try_add(*part)?;
    }
    let dust = total.try_sub(paid)?;
    if let Some((_, part)) = weights.iter().zip(parts.iter_mut()).max_by_key(|(weight, _)| **weight) {
        *part = part.try_add(dust)?;
    }
    Ok(parts)
}

/// Staked liquidity in one range of a pool.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[cfg_attr(
    feature = "serde",
    derive(serde::Serialize, serde::Deserialize),
    serde(rename_all = "camelCase")
)]
#[cfg_attr(feature = "wasm", derive(tsify::Tsify))]
pub struct StakedRange {
    /// The range's lower tick.
    pub tick_lower: i32,
    /// Its upper tick.
    pub tick_upper: i32,
    /// The liquidity staked in it.
    pub staked: U256,
}

/// A pool's staked liquidity in range.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
#[cfg_attr(
    feature = "serde",
    derive(serde::Serialize, serde::Deserialize),
    serde(rename_all = "camelCase")
)]
#[cfg_attr(feature = "wasm", derive(tsify::Tsify))]
pub struct StakedDepth {
    /// The staked liquidity in range.
    pub liquidity: U256,
    /// What it holds, in token1 (raw units) at the pool price.
    pub depth1: f64,
}

/// The staked liquidity in range at `tick`, and what it holds in token1 at the pool price: its token1, plus its
/// token0 at that price.
///
/// # Errors
///
/// [`triptych_sdk_core::Error::Overflow`] on absurd liquidity.
pub fn staked_depth(ranges: &[StakedRange], tick: i32, sqrt_price_x96: U160) -> Result<StakedDepth> {
    let sqrt = to_f64(U256::from(sqrt_price_x96)) / 2_f64.powi(96);
    let mut depth = StakedDepth::default();
    for range in ranges.iter().filter(|r| r.tick_lower <= tick && tick < r.tick_upper) {
        let sqrt_lower = sqrt_at_tick(f64::from(range.tick_lower));
        let sqrt_upper = sqrt_at_tick(f64::from(range.tick_upper));
        depth.liquidity = depth.liquidity.try_add(range.staked)?;
        depth.depth1 += to_f64(range.staked) * (2.0 * sqrt - sqrt_lower - (sqrt * sqrt) / sqrt_upper);
    }
    Ok(depth)
}

/// What a Fables pool pays its stakers this week, and what its app holds that payment to.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
#[cfg_attr(
    feature = "serde",
    derive(serde::Serialize, serde::Deserialize),
    serde(rename_all = "camelCase")
)]
#[cfg_attr(feature = "wasm", derive(tsify::Tsify))]
pub struct FablesStream {
    /// FABLES (base units) this week to the pool's stakers: its budget.
    pub per_week: U256,
    /// FABLES' USD price now.
    pub price_usd: f64,
    /// The FABLES price the week's budget was set at; `None` while unknown (the fee credit isn't scaled).
    pub budget_price_usd: Option<f64>,
    /// The pool's swap fees over the last day, in USD; `None` while unknown (no fee credit applied).
    pub fees_24h_usd: Option<f64>,
    /// USD of incentives voters put on the pool this week.
    pub incentives_usd: f64,
    /// The staked liquidity in range ([`staked_depth`]).
    pub staked: U256,
    /// All the pool's liquidity in range.
    pub liquidity: U256,
    /// What the staked liquidity holds, in token1 ([`staked_depth`]); `None` while unknown.
    pub depth1: Option<f64>,
    /// The depth (token1, raw units) at which the pool earns its whole budget: below it Fables pays the budget
    /// times depth over this. `None` while unknown.
    pub ref_depth1: Option<f64>,
}

/// The pool's budget over a year, in USD at today's price.
fn budget_per_year_usd(stream: &FablesStream) -> f64 {
    units(stream.per_week, FABLES_DECIMALS) * WEEKS_PER_YEAR * stream.price_usd
}

/// The share of its budget Fables pays a pool at a staked depth: depth over the reference depth, 1 at most.
fn paid_share(stream: &FablesStream, depth1: f64) -> f64 {
    match stream.ref_depth1 {
        Some(reference) if reference > 0.0 => (depth1 / reference).min(1.0),
        _ => 1.0,
    }
}

/// `paid_per_year_usd` held to the fee credit: 1.5x the swap fees of `share` of the pool's liquidity in range, plus
/// 2x the pool's incentives, scaled down while FABLES trades under the budget's price.
fn credit_capped(stream: &FablesStream, paid_per_year_usd: f64, share: f64) -> f64 {
    let Some(fees_24h_usd) = stream.fees_24h_usd else {
        return paid_per_year_usd;
    };
    let credit_per_week = FEE_CREDIT * fees_24h_usd * DAYS_PER_WEEK * share + INCENTIVE_CREDIT * stream.incentives_usd;
    let price_ratio = stream
        .budget_price_usd
        .map_or(1.0, |budget| (stream.price_usd / budget).min(1.0));
    paid_per_year_usd.min(credit_per_week * WEEKS_PER_YEAR * price_ratio)
}

/// A Fables pool's FABLES APR as Fables' app shows it: what its stakers are paid a year over the staked share of
/// `active_tvl_usd`, quoted for a small deposit staked next to them. `active_tvl_usd` is the pool's in-range TVL
/// (what its positions holding the current tick are worth), the base Fables quotes both its APRs over since
/// December 2026: liquidity out of range earns nothing, so all deposits as the base understates the rate several
/// times in a pool most of which sits out of range. A position's own rate is higher the narrower its range
/// ([`fables_rewards_per_year`] over its value). `None` without the TVL, staked liquidity, its depth or the
/// reference depth.
#[must_use]
pub fn fables_pool_apr(stream: &FablesStream, active_tvl_usd: f64) -> Option<f64> {
    let staked_depth1 = stream.depth1?;
    stream.ref_depth1?;
    if active_tvl_usd <= 0.0 || active_tvl_usd.is_nan() {
        return None;
    }
    let staked = staked_share(stream.staked, stream.liquidity)?;
    let added = (QUOTE_SHARE * active_tvl_usd).min(QUOTE_MAX_USD) / active_tvl_usd;
    let share = staked + added;
    // The deposit deepens the pool as the staked liquidity already does, per unit
    let depth1 = staked_depth1 * (share / staked);
    let paid = budget_per_year_usd(stream) * paid_share(stream, depth1);
    Some(credit_capped(stream, paid, share / (1.0 + added)) / (active_tvl_usd * share))
}

/// USD a year of FABLES to `liquidity` staked in a Fables pool while in range. `adding`: `liquidity` is not in the
/// pool's staked total yet (a new position). `None` without liquidity.
#[must_use]
pub fn fables_rewards_per_year(stream: &FablesStream, liquidity: U256, adding: bool) -> Option<f64> {
    let added = if adding { to_f64(liquidity) } else { 0.0 };
    let staked = to_f64(stream.staked) + added;
    if liquidity.is_zero() || staked <= 0.0 {
        return None;
    }
    // Added liquidity deepens the pool as the staked liquidity already does, per unit
    let paid = match stream.depth1 {
        Some(depth1) if !stream.staked.is_zero() => paid_share(stream, depth1 * staked / to_f64(stream.staked)),
        _ => 1.0,
    };
    // The stakers' share of all liquidity in range, the new liquidity counted on both sides
    let in_range = to_f64(stream.liquidity) + added;
    let share = if in_range > 0.0 {
        (staked / in_range).min(1.0)
    } else {
        1.0
    };
    let pool_per_year = credit_capped(stream, budget_per_year_usd(stream) * paid, share);
    Some(pool_per_year * (to_f64(liquidity) / staked).min(1.0))
}

#[cfg(test)]
mod tests {
    use super::*;
    use triptych_sdk_core::uniswap::sqrt_price_at_tick;

    fn close(a: f64, b: f64) -> bool {
        (a - b).abs() <= b.abs() * 1e-9
    }

    #[test]
    fn a_split_adds_up_and_follows_the_weights() {
        let weights = [U256::from(1), U256::from(2), U256::from(4)];
        let parts = split_pro_rata(U256::from(100), &weights).unwrap();
        // 14, 28 and 57 rounded down leave 1 of dust, which the largest weight takes
        assert_eq!(parts, [U256::from(14), U256::from(28), U256::from(58)]);
        assert_eq!(
            split_pro_rata(U256::from(7), &[U256::from(9)]).unwrap(),
            [U256::from(7)]
        );
    }

    #[test]
    fn a_split_without_weights_is_equal_or_empty() {
        let parts = split_pro_rata(U256::from(10), &[U256::ZERO; 3]).unwrap();
        assert_eq!(parts, [U256::from(3), U256::from(3), U256::from(4)]);
        assert_eq!(split_pro_rata(U256::from(10), &[]).unwrap(), Vec::<U256>::new());
        assert!(split_pro_rata(U256::MAX, &[U256::MAX, U256::MAX]).is_err());
    }

    #[test]
    fn staked_depth_counts_the_ranges_holding_the_tick() {
        let ranges = [
            StakedRange {
                tick_lower: -100,
                tick_upper: 100,
                staked: U256::from(1_000_000_u32),
            },
            StakedRange {
                tick_lower: 100,
                tick_upper: 200,
                staked: U256::from(5_000_000_u32),
            },
        ];
        let depth = staked_depth(&ranges, 0, sqrt_price_at_tick(0).unwrap()).unwrap();
        assert_eq!(depth.liquidity, U256::from(1_000_000_u32));
        // At price 1: L * (2 - 1.0001^-50 - 1.0001^-50)
        assert!(close(depth.depth1, 1e6 * (2.0 - 2.0 * 1.0001_f64.powf(-50.0))));
        // The upper tick is outside the range
        let above = staked_depth(&ranges, 100, sqrt_price_at_tick(100).unwrap()).unwrap();
        assert_eq!(above.liquidity, U256::from(5_000_000_u32));
    }

    /// Fables' ETH/USDG pool on 2026-12-01, when Fables' app showed a pool APR of 68.95%.
    fn eth_usdg() -> FablesStream {
        FablesStream {
            per_week: U256::from(2_729_023_u32).try_mul(triptych_sdk_core::num::WAD).unwrap(),
            price_usd: 0.017_606_386_138_506_9,
            budget_price_usd: Some(0.014_860_292_772_464_037),
            fees_24h_usd: Some(6_185.8),
            incentives_usd: 0.0,
            staked: U256::from(117_977_455_183_829_723_u128),
            liquidity: U256::from(339_203_150_974_096_822_u128),
            depth1: Some(593_391.64e6),
            ref_depth1: Some(1_212_658_078_637.0),
        }
    }

    #[test]
    fn the_fables_pool_apr_matches_fables_app() {
        let apr = fables_pool_apr(&eth_usdg(), 4_850_554.0).unwrap();
        assert!((apr - 0.6895).abs() < 0.01, "{apr}");
    }

    #[test]
    fn the_fee_credit_holds_the_budget() {
        let stream = eth_usdg();
        let capped = fables_pool_apr(&stream, 4_850_554.0).unwrap();
        // No fee figure: the budget alone, which is more here
        let uncapped = fables_pool_apr(
            &FablesStream {
                fees_24h_usd: None,
                ..stream
            },
            4_850_554.0,
        )
        .unwrap();
        assert!(uncapped > capped);
        // Half the fees: the credit binds, so half the rewards
        let halved = fables_pool_apr(
            &FablesStream {
                fees_24h_usd: Some(6_185.8 / 2.0),
                ..stream
            },
            4_850_554.0,
        )
        .unwrap();
        assert!(close(halved, capped / 2.0));
    }

    #[test]
    fn the_fables_pool_apr_needs_its_inputs() {
        let stream = eth_usdg();
        assert_eq!(fables_pool_apr(&stream, 0.0), None);
        assert_eq!(
            fables_pool_apr(&FablesStream { depth1: None, ..stream }, 4_850_554.0),
            None
        );
        assert_eq!(
            fables_pool_apr(
                &FablesStream {
                    ref_depth1: None,
                    ..stream
                },
                4_850_554.0
            ),
            None
        );
        assert_eq!(
            fables_pool_apr(
                &FablesStream {
                    staked: U256::ZERO,
                    ..stream
                },
                4_850_554.0
            ),
            None
        );
    }

    #[test]
    fn a_fables_position_earns_its_share_of_what_stakers_are_paid() {
        let stream = eth_usdg();
        let tenth = stream.staked / U256::from(10_u8);
        let all = fables_rewards_per_year(&stream, stream.staked, false).unwrap();
        let part = fables_rewards_per_year(&stream, tenth, false).unwrap();
        assert!((part - all / 10.0).abs() <= all * 1e-9);
        // Below the reference depth, new liquidity raises what the pool is paid
        let adding = fables_rewards_per_year(&stream, tenth, true).unwrap();
        assert!(adding > 0.0 && adding < all);
        assert_eq!(fables_rewards_per_year(&stream, U256::ZERO, false), None);
    }
}
