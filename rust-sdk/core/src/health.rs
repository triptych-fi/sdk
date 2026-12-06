//! `HealthMath`: the four-corner stress test of one position. Collateral rounds down and debt rounds up.
//!
//! The contract knows no exchange: it asks a position's adapter what its units hold at five pairs of prices (the
//! adapter's `amountsAt`) and stresses those [`Holdings`] ([`evaluate_holdings`]). A range adapter turns each pair
//! into a sqrt price ([`sqrt_prices`]); [`evaluate`] does both for a range position, as every adapter today reports.
//!
//! Prices inside are the contracts' ([`TokenInput::price`]): USD per 1e36 smallest units, so no decimals appear.

use alloy_primitives::{I256, U160, U256, U512, uint};

use crate::error::{Error, Result};
use crate::num::{Checked, PRICE_SCALE, WAD, price_from_usd, to_i256, to_u160, widen};
use crate::types::{CollateralInput, DebtInput, DebtTie, HealthResult, TokenInput};
use crate::uniswap::{MAX_SQRT_PRICE, MIN_SQRT_PRICE, amounts_for_liquidity, mul_div, mul_div_rounding_up, sqrt};

/// Number of stress corners. Bit 0 of a corner stresses token0 up, bit 1 stresses token1 up.
pub const CORNERS: u8 = 4;

/// Number of prices a health check values a position at: the oracle's, then each corner's.
pub const PRICES: usize = 1 + CORNERS as usize;

/// What a position holds at each of [`sqrt_prices`] (index 0 the oracle's price, `1 + corner` each corner's), as
/// its adapter's `amountsAt` reports it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Holdings {
    /// Token0 held at each price.
    pub amounts0: [U256; PRICES],
    /// Token1 held at each price.
    pub amounts1: [U256; PRICES],
}

/// `floor(U256::MAX / WAD)`: above this collateral, `collateral * WAD / required` can overflow when `required < WAD`.
const MAX_SAFE_HEALTH_COLLATERAL: U256 =
    uint!(115_792_089_237_316_195_423_570_985_008_687_907_853_269_984_665_640_564_039_457_U256);

/// A position's liquidation penalty (`HealthLogic.position`): the highest of its pair's two tokens' and of each of
/// its debts outside the pair (`TokenRisk.penaltyWad` of each).
#[must_use]
pub fn position_penalty(penalty0_wad: U256, penalty1_wad: U256, outside_pair_wad: &[U256]) -> U256 {
    outside_pair_wad
        .iter()
        .fold(penalty0_wad.max(penalty1_wad), |max, penalty| max.max(*penalty))
}

/// Runs the stress test of a range position with `penalty_wad`, the position's liquidation penalty
/// ([`position_penalty`]).
///
/// # Errors
///
/// [`Error::InvalidSigma`] for a σ below 1e18, [`Error::InvalidPrice`] for a zero token price, and the arithmetic
/// errors the contract reverts with.
pub fn evaluate(collateral: &CollateralInput, debts: &[DebtInput], penalty_wad: U256) -> Result<HealthResult> {
    let corners = StressCorners::new(&collateral.token0, &collateral.token1)?;
    let prices = corners.sqrt_prices();
    let holdings = range_holdings(collateral, &prices)?;
    evaluate_holdings_stressed(&corners.pair, &holdings, debts, penalty_wad)
}

/// The sqrt prices (token0 in token1, Q64.96) a health check asks the adapter about: the oracle's, then each
/// corner's, from that corner's stressed USD prices ([`stressed_prices`]).
///
/// # Errors
///
/// [`Error::InvalidSigma`] for a σ below 1e18, [`Error::InvalidPrice`] for a zero token price, and the arithmetic
/// errors the contract reverts with.
pub fn sqrt_prices(token0: &TokenInput, token1: &TokenInput) -> Result<[U160; PRICES]> {
    Ok(StressCorners::new(token0, token1)?.sqrt_prices())
}

/// Runs the stress test on what the position's adapter reports it holds at [`sqrt_prices`], with `penalty_wad`,
/// the position's liquidation penalty ([`position_penalty`]).
///
/// # Errors
///
/// [`Error::InvalidSigma`] for a σ below 1e18, [`Error::InvalidPrice`] for a zero token price, and the arithmetic
/// errors the contract reverts with.
pub fn evaluate_holdings(
    token0: &TokenInput,
    token1: &TokenInput,
    holdings: &Holdings,
    debts: &[DebtInput],
    penalty_wad: U256,
) -> Result<HealthResult> {
    let stressed = StressedPair::new(token0, token1)?;
    evaluate_holdings_stressed(&stressed, holdings, debts, penalty_wad)
}

/// USD value of `collateral.liquidity` at the given token prices, rounded down.
///
/// # Errors
///
/// The arithmetic errors of the contract (e.g. [`Error::Overflow`] for a price too large).
pub fn collateral_usd_at(collateral: &CollateralInput, price0_wad: U256, price1_wad: U256) -> Result<U256> {
    if collateral.liquidity == 0 {
        return Ok(U256::ZERO);
    }
    let price0 = price_from_usd(price0_wad, collateral.token0.decimals)?;
    let price1 = price_from_usd(price1_wad, collateral.token1.decimals)?;
    let sqrt_price_x96 = sqrt_price_x96_from_ratio(price0, price1)?;
    value_at(collateral, sqrt_price_x96, price0, price1)
}

/// Token prices in one corner: `p · σ` (up) or `p / σ` (down), rounded down. Bit 0 of `corner` stresses token0
/// up, bit 1 stresses token1 up. The contract stresses its own prices ([`TokenInput::price`]); any scale works here.
///
/// # Errors
///
/// [`Error::MulDiv`] on overflow or a zero σ.
pub fn stressed_prices(
    price0: U256,
    price1: U256,
    sigma0_wad: U256,
    sigma1_wad: U256,
    corner: u8,
) -> Result<(U256, U256)> {
    Ok((
        stress(price0, sigma0_wad, corner & 1 != 0)?,
        stress(price1, sigma1_wad, corner & 2 != 0)?,
    ))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct StressedPair {
    /// The contracts' prices of the two tokens ([`TokenInput::price`]).
    price0: U256,
    price1: U256,
    sigma0_wad: U256,
    sigma1_wad: U256,
    p0_down: U256,
    p0_up: U256,
    p1_down: U256,
    p1_up: U256,
}

impl StressedPair {
    fn new(token0: &TokenInput, token1: &TokenInput) -> Result<Self> {
        // The oracle prices the pair before `HealthMath.pricePoints` checks it
        let (price0, price1) = (token0.price()?, token1.price()?);
        Self::from_prices(price0, price1, token0.sigma_wad, token1.sigma_wad)
    }

    /// `HealthMath.pricePoints`, from the contracts' prices.
    fn from_prices(price0: U256, price1: U256, sigma0_wad: U256, sigma1_wad: U256) -> Result<Self> {
        if sigma0_wad < WAD || sigma1_wad < WAD {
            return Err(Error::InvalidSigma);
        }
        if price0.is_zero() || price1.is_zero() {
            return Err(Error::InvalidPrice);
        }
        Ok(Self {
            price0,
            price1,
            sigma0_wad,
            sigma1_wad,
            p0_down: stress(price0, sigma0_wad, false)?,
            p0_up: stress(price0, sigma0_wad, true)?,
            p1_down: stress(price1, sigma1_wad, false)?,
            p1_up: stress(price1, sigma1_wad, true)?,
        })
    }

    fn corner_prices(&self) -> [(U256, U256); 4] {
        [
            (self.p0_down, self.p1_down),
            (self.p0_up, self.p1_down),
            (self.p0_down, self.p1_up),
            (self.p0_up, self.p1_up),
        ]
    }
}

struct StressedDebts {
    debt_usd_wad: U256,
    corners: [U256; 4],
}

impl StressedDebts {
    /// Mirrors `HealthMath.evaluate`'s debt loop so overflow and `InvalidSigma` errors fire in the contract's order.
    fn new(sigma0_wad: U256, sigma1_wad: U256, debts: &[DebtInput]) -> Result<Self> {
        let mut debt_usd_wad = U256::ZERO;
        let (mut d0_down, mut d0_up) = (U256::ZERO, U256::ZERO);
        let (mut d1_down, mut d1_up) = (U256::ZERO, U256::ZERO);
        let mut d_fixed = U256::ZERO;

        for debt in debts {
            debt_usd_wad = debt_usd_wad.try_add(debt.value_usd_wad)?;
            match debt.tie {
                DebtTie::Token0 => {
                    d0_down = d0_down.try_add(stress_rounding_up(debt.value_usd_wad, sigma0_wad, false)?)?;
                    d0_up = d0_up.try_add(stress_rounding_up(debt.value_usd_wad, sigma0_wad, true)?)?;
                }
                DebtTie::Token1 => {
                    d1_down = d1_down.try_add(stress_rounding_up(debt.value_usd_wad, sigma1_wad, false)?)?;
                    d1_up = d1_up.try_add(stress_rounding_up(debt.value_usd_wad, sigma1_wad, true)?)?;
                }
                DebtTie::Untied => {
                    if debt.sigma_wad < WAD {
                        return Err(Error::InvalidSigma);
                    }
                    d_fixed = d_fixed.try_add(mul_div_rounding_up(debt.value_usd_wad, debt.sigma_wad, WAD)?)?;
                }
            }
        }

        let corners = [
            d0_down.try_add(d1_down)?.try_add(d_fixed)?,
            d0_up.try_add(d1_down)?.try_add(d_fixed)?,
            d0_down.try_add(d1_up)?.try_add(d_fixed)?,
            d0_up.try_add(d1_up)?.try_add(d_fixed)?,
        ];
        Ok(Self { debt_usd_wad, corners })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Corner {
    stressed0: U256,
    stressed1: U256,
    sqrt_price_x96: U160,
}

/// Precomputed oracle and four-corner prices for repeated health checks against a fixed pair.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StressCorners {
    pair: StressedPair,
    oracle_sqrt_price_x96: U160,
    corners: [Corner; 4],
    fixed_collateral: Option<[U256; 4]>,
}

impl StressCorners {
    /// The oracle price and the four stressed corners of a pair.
    ///
    /// # Errors
    ///
    /// As [`evaluate`].
    pub fn new(token0: &TokenInput, token1: &TokenInput) -> Result<Self> {
        let pair = StressedPair::new(token0, token1)?;
        let oracle_sqrt_price_x96 = sqrt_price_x96_from_ratio(pair.price0, pair.price1)?;
        Self::from_pair(&pair, oracle_sqrt_price_x96)
    }

    /// From the contracts' prices of the two tokens ([`TokenInput::price`]) and their σ.
    pub(crate) fn from_prices(price0: U256, price1: U256, sigma0_wad: U256, sigma1_wad: U256) -> Result<Self> {
        let pair = StressedPair::from_prices(price0, price1, sigma0_wad, sigma1_wad)?;
        let oracle_sqrt_price_x96 = sqrt_price_x96_from_ratio(price0, price1)?;
        Self::from_pair(&pair, oracle_sqrt_price_x96)
    }

    pub(crate) fn new_with_oracle(
        token0: &TokenInput,
        token1: &TokenInput,
        oracle_sqrt_price_x96: U160,
    ) -> Result<Self> {
        let pair = StressedPair::new(token0, token1)?;
        Self::from_pair(&pair, oracle_sqrt_price_x96)
    }

    fn from_pair(pair: &StressedPair, oracle_sqrt_price_x96: U160) -> Result<Self> {
        let make = |(stressed0, stressed1)| -> Result<Corner> {
            Ok(Corner {
                stressed0,
                stressed1,
                sqrt_price_x96: sqrt_price_x96_from_ratio(stressed0, stressed1)?,
            })
        };
        let [p0, p1, p2, p3] = pair.corner_prices();
        Ok(Self {
            pair: *pair,
            oracle_sqrt_price_x96,
            corners: [make(p0)?, make(p1)?, make(p2)?, make(p3)?],
            fixed_collateral: None,
        })
    }

    pub(crate) fn with_collateral(mut self, collateral: &CollateralInput) -> Result<Self> {
        let _ = value_at(
            collateral,
            self.oracle_sqrt_price_x96,
            self.pair.price0,
            self.pair.price1,
        )?;
        self.fixed_collateral = Some(self.corner_collaterals(collateral)?);
        Ok(self)
    }

    pub(crate) fn sqrt_prices(&self) -> [U160; PRICES] {
        let [c0, c1, c2, c3] = self.corners;
        [
            self.oracle_sqrt_price_x96,
            c0.sqrt_price_x96,
            c1.sqrt_price_x96,
            c2.sqrt_price_x96,
            c3.sqrt_price_x96,
        ]
    }

    /// Runs the full four-corner check in fixed order `0..4`, matching `HealthMath.evaluate`'s exact error behavior.
    ///
    /// # Errors
    ///
    /// As [`evaluate`].
    pub fn passes(&self, collateral: &CollateralInput, debts: &[DebtInput], penalty_wad: U256) -> Result<bool> {
        let mut all_pass = true;
        if let Some(corner_coll) = self.fixed_collateral {
            let stressed = StressedDebts::new(self.pair.sigma0_wad, self.pair.sigma1_wad, debts)?;
            for (collateral_usd, stressed_debt) in corner_coll.into_iter().zip(stressed.corners) {
                all_pass &= corner_passes(collateral_usd, stressed_debt, penalty_wad)?;
            }
            return Ok(all_pass);
        }

        let _ = value_at(
            collateral,
            self.oracle_sqrt_price_x96,
            self.pair.price0,
            self.pair.price1,
        )?;
        let stressed = StressedDebts::new(self.pair.sigma0_wad, self.pair.sigma1_wad, debts)?;
        for (c, stressed_debt) in self.corners.into_iter().zip(stressed.corners) {
            let collateral_usd = value_at(collateral, c.sqrt_price_x96, c.stressed0, c.stressed1)?;
            all_pass &= corner_passes(collateral_usd, stressed_debt, penalty_wad)?;
        }
        Ok(all_pass)
    }

    fn corner_collaterals(&self, collateral: &CollateralInput) -> Result<[U256; 4]> {
        if collateral.liquidity == 0 {
            return Ok([U256::ZERO; 4]);
        }
        let val = |c: Corner| value_at(collateral, c.sqrt_price_x96, c.stressed0, c.stressed1);
        let [c0, c1, c2, c3] = self.corners;
        Ok([val(c0)?, val(c1)?, val(c2)?, val(c3)?])
    }
}

/// Evaluates health at `penalty_wad` and also checks whether the same corners pass at `buffered_penalty_wad`,
/// computing prices, holdings, corner collaterals and stressed debts only once.
///
/// # Errors
///
/// As [`evaluate`].
pub fn evaluate_with_buffered(
    collateral: &CollateralInput,
    debts: &[DebtInput],
    penalty_wad: U256,
    buffered_penalty_wad: U256,
) -> Result<(HealthResult, bool)> {
    let corners = StressCorners::new(&collateral.token0, &collateral.token1)?;
    let prices = corners.sqrt_prices();
    let holdings = range_holdings(collateral, &prices)?;
    let (result, corner_coll, stressed_corners) =
        evaluate_holdings_with_corners(&corners.pair, &holdings, debts, penalty_wad)?;
    let mut all_pass = true;
    for (collateral_usd, stressed_debt) in corner_coll.into_iter().zip(stressed_corners) {
        all_pass &= corner_passes(collateral_usd, stressed_debt, buffered_penalty_wad)?;
    }
    Ok((result, all_pass))
}

#[inline]
fn corner_passes(collateral_usd: U256, stressed_debt: U256, penalty_wad: U256) -> Result<bool> {
    let required = mul_div_rounding_up(stressed_debt, penalty_wad, WAD)?;
    // `to_i256` checks both values fit in `int256`, matching `HealthMath._applyCorner`'s subtraction.
    let ok = to_i256(collateral_usd)? >= to_i256(required)?;
    // `collateral * WAD / required` can only overflow `U256` when `required < WAD` and `collateral > MAX / WAD`.
    if !required.is_zero() && required < WAD && collateral_usd > MAX_SAFE_HEALTH_COLLATERAL {
        let _ = mul_div(collateral_usd, WAD, required)?;
    }
    Ok(ok)
}

fn apply_corner(
    collateral_usd: U256,
    stressed_debt: U256,
    penalty_wad: U256,
    min_surplus_usd_wad: &mut I256,
    health_wad: &mut U256,
) -> Result<()> {
    let required = mul_div_rounding_up(stressed_debt, penalty_wad, WAD)?;
    let surplus = to_i256(collateral_usd)?
        .checked_sub(to_i256(required)?)
        .ok_or(Error::Overflow)?;
    *min_surplus_usd_wad = (*min_surplus_usd_wad).min(surplus);
    if !required.is_zero() {
        *health_wad = (*health_wad).min(mul_div(collateral_usd, WAD, required)?);
    }
    Ok(())
}

/// Uniswap sqrt price of token0 in token1 from two USD prices:
/// `sqrt(p0 · 10^dec1 / (p1 · 10^dec0)) · 2^96`, clamped to `[MIN_SQRT_PRICE, MAX_SQRT_PRICE]`.
///
/// # Errors
///
/// [`Error::Underflow`] for more than 36 decimals and [`Error::Overflow`] for a price too large
/// ([`TokenInput::price`]). A zero `price1_wad` gives `MAX_SQRT_PRICE`.
pub fn sqrt_price_x96_from_usd(price0_wad: U256, price1_wad: U256, decimals0: u8, decimals1: u8) -> Result<U160> {
    sqrt_price_x96_from_ratio(
        price_from_usd(price0_wad, decimals0)?,
        price_from_usd(price1_wad, decimals1)?,
    )
}

/// `RangeAmounts.sqrtPriceX96FromRatio`: `sqrt(numerator / denominator) · 2^96`, clamped to
/// `[MIN_SQRT_PRICE, MAX_SQRT_PRICE]`. The ratio is token1 per token0 in smallest units: token0's price over
/// token1's.
///
/// # Errors
///
/// None in practice: the root always fits.
pub fn sqrt_price_x96_from_ratio(numerator: U256, denominator: U256) -> Result<U160> {
    // A stressed price of a wei or two rounds to 0: the top price, as for a ratio past every pool's
    if denominator.is_zero() {
        return Ok(MAX_SQRT_PRICE);
    }
    let denom_lz = denominator.leading_zeros();
    // `numerator / denominator >= 2^128` without a division
    if denom_lz >= 128 && numerator >= denominator.wrapping_shl(128) {
        return Ok(MAX_SQRT_PRICE);
    }

    // Below 2^64 the root keeps all 96 fractional bits; above, 64 do (2^192 · ratio would overflow)
    let [n0, n1, n2, n3] = *numerator.as_limbs();
    let sqrt_price = if denom_lz < 64 || numerator < denominator.wrapping_shl(64) {
        let q = U512::from_limbs([0, 0, 0, n0, n1, n2, n3, 0]).wrapping_div(U512::from(denominator));
        let [q0, q1, q2, q3, ..] = *q.as_limbs();
        sqrt(U256::from_limbs([q0, q1, q2, q3]))?
    } else {
        let q = U512::from_limbs([0, 0, n0, n1, n2, n3, 0, 0]).wrapping_div(U512::from(denominator));
        let [q0, q1, q2, q3, ..] = *q.as_limbs();
        sqrt(U256::from_limbs([q0, q1, q2, q3]))?.wrapping_shl(32)
    };
    clamp_sqrt_price(sqrt_price)
}

fn evaluate_holdings_stressed(
    pair: &StressedPair,
    holdings: &Holdings,
    debts: &[DebtInput],
    penalty_wad: U256,
) -> Result<HealthResult> {
    evaluate_holdings_with_corners(pair, holdings, debts, penalty_wad).map(|(result, _, _)| result)
}

fn evaluate_holdings_with_corners(
    pair: &StressedPair,
    holdings: &Holdings,
    debts: &[DebtInput],
    penalty_wad: U256,
) -> Result<(HealthResult, [U256; 4], [U256; 4])> {
    let [oracle0, corners0 @ ..] = holdings.amounts0;
    let [oracle1, corners1 @ ..] = holdings.amounts1;
    let collateral_usd_wad = value_usd(oracle0, oracle1, pair.price0, pair.price1)?;
    let stressed = StressedDebts::new(pair.sigma0_wad, pair.sigma1_wad, debts)?;
    let mut min_surplus_usd_wad = I256::MAX;
    let mut health_wad = U256::MAX;
    let mut corner_coll = [U256::ZERO; 4];
    for (slot, (((amount0, amount1), (stressed0, stressed1)), stressed_debt)) in corner_coll.iter_mut().zip(
        corners0
            .into_iter()
            .zip(corners1)
            .zip(pair.corner_prices())
            .zip(stressed.corners),
    ) {
        let collateral_usd = value_usd(amount0, amount1, stressed0, stressed1)?;
        *slot = collateral_usd;
        apply_corner(
            collateral_usd,
            stressed_debt,
            penalty_wad,
            &mut min_surplus_usd_wad,
            &mut health_wad,
        )?;
    }
    Ok((
        HealthResult {
            min_surplus_usd_wad,
            health_wad,
            collateral_usd_wad,
            debt_usd_wad: stressed.debt_usd_wad,
        },
        corner_coll,
        stressed.corners,
    ))
}

fn range_holdings(collateral: &CollateralInput, prices: &[U160; PRICES]) -> Result<Holdings> {
    let mut holdings = Holdings::default();
    if collateral.liquidity == 0 {
        return Ok(holdings);
    }
    for ((price, amount0), amount1) in prices.iter().zip(&mut holdings.amounts0).zip(&mut holdings.amounts1) {
        (*amount0, *amount1) = amounts_for_liquidity(
            *price,
            collateral.sqrt_pa_x96,
            collateral.sqrt_pb_x96,
            collateral.liquidity,
        )?;
    }
    Ok(holdings)
}

fn value_at(collateral: &CollateralInput, sqrt_price_x96: U160, price0: U256, price1: U256) -> Result<U256> {
    if collateral.liquidity == 0 {
        return Ok(U256::ZERO);
    }
    let (amount0, amount1) = amounts_for_liquidity(
        sqrt_price_x96,
        collateral.sqrt_pa_x96,
        collateral.sqrt_pb_x96,
        collateral.liquidity,
    )?;
    value_usd(amount0, amount1, price0, price1)
}

/// `HealthMath.valueUsd`: both amounts at the contracts' prices, rounded down.
fn value_usd(amount0: U256, amount1: U256, price0: U256, price1: U256) -> Result<U256> {
    mul_div(amount0, price0, PRICE_SCALE)?.try_add(mul_div(amount1, price1, PRICE_SCALE)?)
}

fn clamp_sqrt_price(sqrt_price: U256) -> Result<U160> {
    if sqrt_price < widen(MIN_SQRT_PRICE) {
        return Ok(MIN_SQRT_PRICE);
    }
    if sqrt_price > widen(MAX_SQRT_PRICE) {
        return Ok(MAX_SQRT_PRICE);
    }
    to_u160(sqrt_price)
}

fn stress(value: U256, sigma_wad: U256, up: bool) -> Result<U256> {
    if up {
        mul_div(value, sigma_wad, WAD)
    } else {
        mul_div(value, WAD, sigma_wad)
    }
}

fn stress_rounding_up(value: U256, sigma_wad: U256, up: bool) -> Result<U256> {
    if up {
        mul_div_rounding_up(value, sigma_wad, WAD)
    } else {
        mul_div_rounding_up(value, WAD, sigma_wad)
    }
}
