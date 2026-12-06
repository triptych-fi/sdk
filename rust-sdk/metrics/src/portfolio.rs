//! An account's positions as one line (what a portfolio page or a bot's status shows), and how much of a price
//! history a position's range held the price.

use alloy_primitives::{I256, U256};

use super::yields::leverage_wad;
use triptych_sdk_core::Result;
use triptych_sdk_core::num::{Checked, to_i256};

/// One position, as its mark and the lens value it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[cfg_attr(
    feature = "serde",
    derive(serde::Serialize, serde::Deserialize),
    serde(rename_all = "camelCase")
)]
#[cfg_attr(feature = "wasm", derive(tsify::Tsify))]
pub struct SummaryPosition {
    /// Its size (USD, 1e18).
    pub size_usd_wad: U256,
    /// Size less debt; negative once the debt is worth more.
    pub equity_usd_wad: I256,
    /// Its debt.
    pub debt_usd_wad: U256,
    /// Fees it has earned and not collected.
    pub fees_usd_wad: U256,
    /// Its health (1e18 = 1, where liquidation starts); ignored without debt.
    pub health_wad: U256,
    /// Whether the pool price is inside its range.
    pub in_range: bool,
}

/// An account's positions added up.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[cfg_attr(
    feature = "serde",
    derive(serde::Serialize, serde::Deserialize),
    serde(rename_all = "camelCase")
)]
#[cfg_attr(feature = "wasm", derive(tsify::Tsify))]
pub struct Summary {
    /// How many positions.
    pub count: u32,
    /// How many have the pool price inside their range.
    pub in_range: u32,
    /// Their margin: each position's equity, none counted below zero.
    pub margin_usd_wad: U256,
    /// Their size.
    pub size_usd_wad: U256,
    /// Their debt.
    pub debt_usd_wad: U256,
    /// Their uncollected fees.
    pub fees_usd_wad: U256,
    /// Size over margin (1e18 = 1x); zero without margin.
    pub leverage_wad: U256,
    /// The lowest health among the positions with debt; `None` when none has any.
    pub min_health_wad: Option<U256>,
}

/// An account's positions added up: margin, size, debt, uncollected fees, the leverage of the whole and its weakest
/// health.
///
/// # Errors
///
/// [`triptych_sdk_core::Error::Overflow`] on absurd values.
pub fn summary(positions: &[SummaryPosition]) -> Result<Summary> {
    let mut total = Summary::default();
    for p in positions {
        total.count = total.count.saturating_add(1);
        total.in_range = total.in_range.saturating_add(u32::from(p.in_range));
        total.margin_usd_wad = total
            .margin_usd_wad
            .try_add(p.equity_usd_wad.max(I256::ZERO).unsigned_abs())?;
        total.size_usd_wad = total.size_usd_wad.try_add(p.size_usd_wad)?;
        total.debt_usd_wad = total.debt_usd_wad.try_add(p.debt_usd_wad)?;
        total.fees_usd_wad = total.fees_usd_wad.try_add(p.fees_usd_wad)?;
        if !p.debt_usd_wad.is_zero() {
            total.min_health_wad = Some(total.min_health_wad.map_or(p.health_wad, |min| min.min(p.health_wad)));
        }
    }
    total.leverage_wad = leverage_wad(total.size_usd_wad, to_i256(total.margin_usd_wad)?)?;
    Ok(total)
}

/// One position's part in an account's value (USD, 1e18).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[cfg_attr(
    feature = "serde",
    derive(serde::Serialize, serde::Deserialize),
    serde(rename_all = "camelCase")
)]
#[cfg_attr(feature = "wasm", derive(tsify::Tsify))]
pub struct NetPosition {
    /// Size less debt; negative once the debt is worth more.
    pub equity_usd_wad: I256,
    /// Its debt.
    pub debt_usd_wad: U256,
    /// Fees it has earned and not collected.
    pub fees_usd_wad: U256,
    /// Rewards it has earned and not claimed.
    pub rewards_usd_wad: U256,
}

/// What an account holds in the protocol (USD, 1e18).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[cfg_attr(
    feature = "serde",
    derive(serde::Serialize, serde::Deserialize),
    serde(rename_all = "camelCase")
)]
#[cfg_attr(feature = "wasm", derive(tsify::Tsify))]
pub struct NetValue {
    /// Its positions' margin: each one's equity, none counted below zero.
    pub margin_usd_wad: U256,
    /// Fees and rewards its positions have earned and not collected.
    pub pending_usd_wad: U256,
    /// Its positions in all: margin and what is pending.
    pub lps_usd_wad: U256,
    /// What its positions owe (already taken off the margin).
    pub borrowed_usd_wad: U256,
    /// What it has supplied to lending markets.
    pub lending_usd_wad: U256,
    /// Everything: positions and lending.
    pub net_usd_wad: U256,
}

/// An account's net value: its positions' margin with their uncollected fees and rewards and what it lends (`lending`,
/// one value per lending deployment).
///
/// # Errors
///
/// [`triptych_sdk_core::Error::Overflow`] on absurd values.
pub fn net_value(positions: &[NetPosition], lending: &[U256]) -> Result<NetValue> {
    let mut total = NetValue::default();
    for supplied in lending {
        total.lending_usd_wad = total.lending_usd_wad.try_add(*supplied)?;
    }
    for p in positions {
        total.margin_usd_wad = total
            .margin_usd_wad
            .try_add(p.equity_usd_wad.max(I256::ZERO).unsigned_abs())?;
        total.pending_usd_wad = total
            .pending_usd_wad
            .try_add(p.fees_usd_wad)?
            .try_add(p.rewards_usd_wad)?;
        total.borrowed_usd_wad = total.borrowed_usd_wad.try_add(p.debt_usd_wad)?;
    }
    total.lps_usd_wad = total.margin_usd_wad.try_add(total.pending_usd_wad)?;
    total.net_usd_wad = total.lps_usd_wad.try_add(total.lending_usd_wad)?;
    Ok(total)
}

/// The share of a price history (0 to 1) a range held the price: each step between two points counts for its time
/// when the price at its end is in `[lower, upper)`. `times` ascend and pair with `prices`; 0 without two points.
#[must_use]
pub fn time_in_range(times: &[f64], prices: &[f64], lower: f64, upper: f64) -> f64 {
    let (Some(first), Some(last)) = (times.first(), times.last()) else {
        return 0.0;
    };
    let span = last - first;
    if span <= 0.0 || span.is_nan() {
        return 0.0;
    }
    let inside: f64 = times
        .windows(2)
        .zip(prices.iter().skip(1))
        .filter(|(_, price)| **price >= lower && **price < upper)
        .map(|(step, _)| step.last().unwrap_or(first) - step.first().unwrap_or(first))
        // Not `sum`, whose empty total is -0.0
        .fold(0.0, |total, step| total + step);
    inside / span
}

#[cfg(test)]
mod tests {
    use super::*;
    use triptych_sdk_core::num::WAD;

    fn wad(x: u64) -> U256 {
        U256::from(x).try_mul(WAD).unwrap()
    }

    fn position(size: u64, debt: u64, health_tenths: u64, in_range: bool) -> SummaryPosition {
        SummaryPosition {
            size_usd_wad: wad(size),
            equity_usd_wad: to_i256(wad(size))
                .unwrap()
                .try_sub(to_i256(wad(debt)).unwrap())
                .unwrap(),
            debt_usd_wad: wad(debt),
            fees_usd_wad: wad(1),
            health_wad: wad(health_tenths).try_div(U256::from(10_u8)).unwrap(),
            in_range,
        }
    }

    #[test]
    fn positions_add_up() {
        let total = summary(&[
            position(1_000, 750, 13, true),
            position(500, 0, 0, false),
            position(300, 100, 21, true),
        ])
        .unwrap();
        assert_eq!((total.count, total.in_range), (3, 2));
        assert_eq!(total.size_usd_wad, wad(1_800));
        assert_eq!(total.debt_usd_wad, wad(850));
        assert_eq!(total.margin_usd_wad, wad(950));
        assert_eq!(total.fees_usd_wad, wad(3));
        // 1,800 over 950, rounded down
        assert_eq!(total.leverage_wad, wad(1_800) * WAD / wad(950));
        // The position without debt has no health to count
        assert_eq!(total.min_health_wad, Some(wad(13) / U256::from(10_u8)));
    }

    #[test]
    fn an_underwater_position_adds_no_margin() {
        let total = summary(&[position(100, 150, 8, true), position(100, 0, 0, true)]).unwrap();
        assert_eq!(total.margin_usd_wad, wad(100));
        assert_eq!(summary(&[]).unwrap(), Summary::default());
    }

    #[test]
    fn time_in_range_weighs_each_step_by_its_length() {
        let times = [0.0, 10.0, 30.0, 40.0];
        // In range for the 10 s ending at 10 and the 10 s ending at 40; the upper end is outside
        let prices = [100.0, 105.0, 120.0, 110.0];
        assert!((time_in_range(&times, &prices, 95.0, 120.0) - 0.5).abs() < 1e-12);
        assert!(time_in_range(&times, &prices, 0.0, 1.0).abs() < 1e-12);
        assert!(time_in_range(&times, &prices, 0.0, 1.0).is_sign_positive());
        assert!(time_in_range(&[5.0], &[100.0], 0.0, 200.0).abs() < 1e-12);
        assert!(time_in_range(&[], &[], 0.0, 200.0).abs() < 1e-12);
    }
}
