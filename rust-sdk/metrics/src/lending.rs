//! Lending added up: a set of markets as one line (a DEX's markets, or one token's across DEXes), and what a lender
//! has supplied across them.

use alloy_primitives::U256;

use super::rates::utilization;
use super::yields::{ValuedRate, average_apr, yearly};
use triptych_sdk_core::Result;
use triptych_sdk_core::lens::usd;
use triptych_sdk_core::num::Checked;

/// One lending market, as the lens reads it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[cfg_attr(
    feature = "serde",
    derive(serde::Serialize, serde::Deserialize),
    serde(rename_all = "camelCase")
)]
#[cfg_attr(feature = "wasm", derive(tsify::Tsify))]
pub struct LendingMarket {
    /// What lenders have supplied, in the token's units.
    pub supply_assets: U256,
    /// What is borrowed.
    pub borrow_assets: U256,
    /// What is left to borrow or withdraw.
    pub cash: U256,
    /// The token's decimals.
    pub decimals: u8,
    /// Its USD price (1e18).
    pub price_wad: U256,
    /// What lenders earn a year (1e18 = 100%).
    pub supply_apr_wad: U256,
    /// What borrowers pay a year.
    pub borrow_apr_wad: U256,
}

/// Markets added up (USD, 1e18).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[cfg_attr(
    feature = "serde",
    derive(serde::Serialize, serde::Deserialize),
    serde(rename_all = "camelCase")
)]
#[cfg_attr(feature = "wasm", derive(tsify::Tsify))]
pub struct MarketTotals {
    /// Supplied.
    pub supplied_usd_wad: U256,
    /// Borrowed.
    pub borrowed_usd_wad: U256,
    /// Left to borrow or withdraw.
    pub available_usd_wad: U256,
    /// Borrowed over supplied (1e18 = all).
    pub utilization_wad: U256,
    /// Which market pays lenders the most (its place in the list, the first on a tie); `None` when none pays.
    pub best_supply: Option<u32>,
    /// That market's rate; zero when none pays.
    pub best_supply_apr_wad: U256,
    /// The highest rate borrowers pay.
    pub max_borrow_apr_wad: U256,
}

/// `markets` added up at their prices: supplied, borrowed, available, the utilization of the whole, the market that
/// pays lenders the most and the highest borrow rate.
///
/// # Errors
///
/// [`triptych_sdk_core::Error::Overflow`] on absurd values.
pub fn market_totals(markets: &[LendingMarket]) -> Result<MarketTotals> {
    let mut total = MarketTotals::default();
    for (index, m) in markets.iter().enumerate() {
        let value = |assets: U256| usd(assets, m.price_wad, m.decimals);
        total.supplied_usd_wad = total.supplied_usd_wad.try_add(value(m.supply_assets)?)?;
        total.borrowed_usd_wad = total.borrowed_usd_wad.try_add(value(m.borrow_assets)?)?;
        total.available_usd_wad = total.available_usd_wad.try_add(value(m.cash)?)?;
        if m.supply_apr_wad > total.best_supply_apr_wad {
            total.best_supply_apr_wad = m.supply_apr_wad;
            total.best_supply = u32::try_from(index).ok();
        }
        total.max_borrow_apr_wad = total.max_borrow_apr_wad.max(m.borrow_apr_wad);
    }
    let idle = total.supplied_usd_wad.saturating_sub(total.borrowed_usd_wad);
    total.utilization_wad = utilization(idle, total.borrowed_usd_wad)?;
    Ok(total)
}

/// What a lender has supplied, added up (USD, 1e18).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[cfg_attr(
    feature = "serde",
    derive(serde::Serialize, serde::Deserialize),
    serde(rename_all = "camelCase")
)]
#[cfg_attr(feature = "wasm", derive(tsify::Tsify))]
pub struct LenderTotals {
    /// Supplied, interest included.
    pub supplied_usd_wad: U256,
    /// What it earns in a year at today's rates.
    pub yearly_usd_wad: U256,
    /// The value-weighted average of its markets' rates (1e18 = 100%).
    pub apr_wad: U256,
}

/// A lender's supplies added up: each one's value and its market's supply rate.
///
/// # Errors
///
/// [`triptych_sdk_core::Error::Overflow`] on absurd values.
pub fn lender_totals(supplies: &[ValuedRate]) -> Result<LenderTotals> {
    let mut total = LenderTotals::default();
    for s in supplies {
        total.supplied_usd_wad = total.supplied_usd_wad.try_add(s.value_usd_wad)?;
        total.yearly_usd_wad = total.yearly_usd_wad.try_add(yearly(s.value_usd_wad, s.apr_wad)?)?;
    }
    total.apr_wad = average_apr(supplies)?;
    Ok(total)
}

#[cfg(test)]
mod tests {
    use super::*;
    use triptych_sdk_core::num::WAD;

    fn wad(x: u64) -> U256 {
        U256::from(x).try_mul(WAD).unwrap()
    }

    fn pct(x: u64) -> U256 {
        wad(x).try_div(U256::from(100_u8)).unwrap()
    }

    fn market(supply: u64, borrow: u64, price: u64, supply_apr: u64, borrow_apr: u64) -> LendingMarket {
        LendingMarket {
            supply_assets: wad(supply),
            borrow_assets: wad(borrow),
            cash: wad(supply).try_sub(wad(borrow)).unwrap(),
            decimals: 18,
            price_wad: wad(price),
            supply_apr_wad: pct(supply_apr),
            borrow_apr_wad: pct(borrow_apr),
        }
    }

    #[test]
    fn markets_add_up_at_their_prices() {
        // 100 at $2 with 50 borrowed, 300 at $1 with 100 borrowed
        let total = market_totals(&[market(100, 50, 2, 3, 7), market(300, 100, 1, 4, 6)]).unwrap();
        assert_eq!(total.supplied_usd_wad, wad(500));
        assert_eq!(total.borrowed_usd_wad, wad(200));
        assert_eq!(total.available_usd_wad, wad(300));
        assert_eq!(total.utilization_wad, pct(40));
        assert_eq!(total.best_supply, Some(1));
        assert_eq!(total.best_supply_apr_wad, pct(4));
        assert_eq!(total.max_borrow_apr_wad, pct(7));
    }

    #[test]
    fn no_market_is_best_when_none_pays() {
        let total = market_totals(&[market(100, 0, 1, 0, 0)]).unwrap();
        assert_eq!(total.best_supply, None);
        assert_eq!(total.utilization_wad, U256::ZERO);
        assert_eq!(market_totals(&[]).unwrap(), MarketTotals::default());
    }

    #[test]
    fn a_lenders_supplies_add_up() {
        let supplies = [
            ValuedRate {
                value_usd_wad: wad(100),
                apr_wad: pct(10),
            },
            ValuedRate {
                value_usd_wad: wad(300),
                apr_wad: pct(2),
            },
        ];
        let total = lender_totals(&supplies).unwrap();
        assert_eq!(total.supplied_usd_wad, wad(400));
        assert_eq!(total.yearly_usd_wad, wad(16));
        assert_eq!(total.apr_wad, pct(4));
        assert_eq!(lender_totals(&[]).unwrap(), LenderTotals::default());
    }
}
