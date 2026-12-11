//! `Market` and the pure part of `BorrowLogic`: lender share math, the borrow index, interest accrual, borrowing and
//! repaying in one lending market.

use alloy_primitives::U256;

use crate::error::{Error, Result};
use crate::irm::{self, AdaptiveRate};
use crate::num::{Checked, WAD, to_u128};
use crate::uniswap::{mul_div, mul_div_rounding_up};

/// Virtual shares added to every lender share conversion.
pub const VIRTUAL_SHARES: U256 = U256::from_limbs([1_000_000, 0, 0, 0]);
/// Virtual assets added to every lender share conversion.
pub const VIRTUAL_ASSETS: U256 = U256::from_limbs([1, 0, 0, 0]);
/// The borrow index's scale, 1e27 (`RAY` in `libraries/Constants.sol`).
pub const RAY: U256 = U256::from_limbs([11_515_845_246_265_065_472, 54_210_108, 0, 0]);
/// A new market's borrow index: a principal of 1 owes 1 (`Market.INITIAL_BORROW_INDEX`).
pub const INITIAL_BORROW_INDEX: u128 = 1_000_000_000_000_000_000_000_000_000;
/// Where the borrow index stops growing (`Market.MAX_BORROW_INDEX`).
pub const MAX_BORROW_INDEX: u128 = u128::MAX;
/// Most principal one position can hold in one market (`DebtLanes`: under 2^119 per debt).
pub const MAX_POSITION_PRINCIPAL: U256 = U256::from_limbs([u64::MAX, (1 << 55) - 1, 0, 0]);

/// A position's principal in one market after a borrow adds `added` to its `existing` one (`DebtLanes.lane`).
///
/// # Errors
///
/// [`Error::DebtTooLarge`] past [`MAX_POSITION_PRINCIPAL`], and an overflow of the sum.
pub fn position_principal(existing: U256, added: U256) -> Result<U256> {
    let total = existing.try_add(added)?;
    if total > MAX_POSITION_PRINCIPAL {
        return Err(Error::DebtTooLarge);
    }
    Ok(total)
}

/// Rounding direction of a conversion between a debt and its principal.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[cfg_attr(
    feature = "serde",
    derive(serde::Serialize, serde::Deserialize),
    serde(rename_all = "camelCase")
)]
#[cfg_attr(feature = "wasm", derive(tsify::Tsify))]
pub enum Rounding {
    /// Toward zero.
    Down,
    /// Away from zero.
    Up,
}

/// Lender shares for `assets`, with virtual shares and assets, rounded down (`Market.toShares`).
///
/// # Errors
///
/// [`Error::Overflow`] or [`Error::MulDiv`] when the totals or the result overflow.
pub fn to_shares(assets: U256, total_assets: U256, total_shares: U256) -> Result<U256> {
    mul_div(
        assets,
        total_shares.try_add(VIRTUAL_SHARES)?,
        total_assets.try_add(VIRTUAL_ASSETS)?,
    )
}

/// What lender `shares` are worth, with virtual shares and assets, rounded down (`Market.toAssets`).
///
/// # Errors
///
/// [`Error::Overflow`] or [`Error::MulDiv`] when the totals or the result overflow.
pub fn to_assets(shares: U256, total_assets: U256, total_shares: U256) -> Result<U256> {
    mul_div(
        shares,
        total_assets.try_add(VIRTUAL_ASSETS)?,
        total_shares.try_add(VIRTUAL_SHARES)?,
    )
}

/// What `principal` owes at `borrow_index`: `principal · index / 1e27` (`Market.toDebt`).
///
/// # Errors
///
/// [`Error::MulDiv`] when the result overflows.
pub fn to_debt(principal: U256, borrow_index: U256, rounding: Rounding) -> Result<U256> {
    match rounding {
        Rounding::Up => mul_div_rounding_up(principal, borrow_index, RAY),
        Rounding::Down => mul_div(principal, borrow_index, RAY),
    }
}

/// The principal that owes `assets` at `borrow_index`: `assets · 1e27 / index` (`Market.toPrincipal`).
///
/// # Errors
///
/// [`Error::MulDiv`] for an index of zero or when the result overflows.
pub fn to_principal(assets: U256, borrow_index: U256, rounding: Rounding) -> Result<U256> {
    match rounding {
        Rounding::Up => mul_div_rounding_up(assets, RAY, borrow_index),
        Rounding::Down => mul_div(assets, RAY, borrow_index),
    }
}

/// Opening fee of a borrow: `assets · borrowFee`, rounded up (`TriptychMarketManager.borrow`).
///
/// # Errors
///
/// [`Error::MulDiv`] on overflow.
pub fn borrow_fee(assets: U256, borrow_fee_wad: U256) -> Result<U256> {
    mul_div_rounding_up(assets, borrow_fee_wad, WAD)
}

/// What a borrow of `assets` owes: the assets plus their opening fee ([`borrow_fee`]).
///
/// # Errors
///
/// [`Error::MulDiv`] or [`Error::Overflow`] on overflow.
pub fn debt_with_fee(assets: U256, borrow_fee_wad: U256) -> Result<U256> {
    assets.try_add(borrow_fee(assets, borrow_fee_wad)?)
}

/// State of one lending market (the accounting fields of `Market.State` in `libraries/Market.sol`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[cfg_attr(
    feature = "serde",
    derive(serde::Serialize, serde::Deserialize),
    serde(rename_all = "camelCase")
)]
#[cfg_attr(feature = "wasm", derive(tsify::Tsify))]
pub struct Market {
    /// Cash plus borrows.
    #[cfg_attr(feature = "serde", serde(with = "crate::serde_num"))]
    #[cfg_attr(feature = "wasm", tsify(type = "string"))]
    pub total_supply_assets: u128,
    /// The sum of every debt's principal: the market is owed it times `borrow_index`.
    #[cfg_attr(feature = "serde", serde(with = "crate::serde_num"))]
    #[cfg_attr(feature = "wasm", tsify(type = "string"))]
    pub total_borrow_principal: u128,
    /// What one unit of principal owes, 1e27 = 1: [`INITIAL_BORROW_INDEX`] at creation, growing with interest.
    #[cfg_attr(feature = "serde", serde(with = "crate::serde_num"))]
    #[cfg_attr(feature = "wasm", tsify(type = "string"))]
    pub borrow_index: u128,
    /// Timestamp of the last accrual.
    #[cfg_attr(feature = "serde", serde(with = "crate::serde_num"))]
    #[cfg_attr(feature = "wasm", tsify(type = "string"))]
    pub last_accrual: u64,
    /// Share of interest minted to the DAO reserves, 1e18 = 100%.
    #[cfg_attr(feature = "serde", serde(with = "crate::serde_num"))]
    #[cfg_attr(feature = "wasm", tsify(type = "string"))]
    pub reserve_factor_wad: u64,
    /// Borrow rate at the target utilization as of `last_accrual`, per second (1e18 = 100%).
    #[cfg_attr(feature = "serde", serde(with = "crate::serde_num"))]
    #[cfg_attr(feature = "wasm", tsify(type = "string"))]
    pub rate_at_target: u64,
}

/// Interest booked by one [`Market::accrue`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[cfg_attr(
    feature = "serde",
    derive(serde::Serialize, serde::Deserialize),
    serde(rename_all = "camelCase")
)]
#[cfg_attr(feature = "wasm", derive(tsify::Tsify))]
pub struct Accrual {
    /// Interest added to what the market is owed and to its supply.
    pub interest: U256,
    /// Supply shares minted to the DAO reserves.
    pub reserve_shares: U256,
}

/// What one [`Market::borrow`] books.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[cfg_attr(
    feature = "serde",
    derive(serde::Serialize, serde::Deserialize),
    serde(rename_all = "camelCase")
)]
#[cfg_attr(feature = "wasm", derive(tsify::Tsify))]
pub struct Borrow {
    /// Principal added to the position (for `assets + fee`).
    pub principal: U256,
    /// Supply shares minted to the DAO for the fee.
    pub fee_shares: U256,
}

/// What a repayment removes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[cfg_attr(
    feature = "serde",
    derive(serde::Serialize, serde::Deserialize),
    serde(rename_all = "camelCase")
)]
#[cfg_attr(feature = "wasm", derive(tsify::Tsify))]
pub struct Repay {
    /// Assets taken from the payer.
    pub assets: U256,
    /// Principal cleared.
    pub principal: U256,
}

impl Market {
    /// What the market is owed: its principal times the borrow index, rounded down (`Market.totalBorrowAssets`).
    ///
    /// # Errors
    ///
    /// As [`to_debt`] (never for a real market).
    pub fn total_borrow_assets(&self) -> Result<U256> {
        to_debt(
            U256::from(self.total_borrow_principal),
            U256::from(self.borrow_index),
            Rounding::Down,
        )
    }

    /// Idle cash.
    ///
    /// # Errors
    ///
    /// [`Error::Underflow`] if the market is owed more than its supply (never for a real market).
    pub fn cash(&self) -> Result<U256> {
        U256::from(self.total_supply_assets).try_sub(self.total_borrow_assets()?)
    }

    /// Borrows / supply, 1e18 = 100%.
    ///
    /// # Errors
    ///
    /// [`Error::MulDiv`] on overflow (never for a real market).
    pub fn utilization(&self) -> Result<U256> {
        if self.total_supply_assets == 0 {
            return Ok(U256::ZERO);
        }
        mul_div(self.total_borrow_assets()?, WAD, U256::from(self.total_supply_assets))
    }

    /// Borrow rate per second now, for a market accrued to now (`Market.borrowRate`): the curve at the
    /// market's utilization around its rate at target.
    ///
    /// # Errors
    ///
    /// As [`Market::utilization`] and [`irm::curve`].
    pub fn borrow_rate(&self) -> Result<U256> {
        irm::curve(
            U256::from(self.rate_at_target),
            irm::utilization_error(self.utilization()?)?,
        )
    }

    /// Supply rate per second: `borrowRate · utilization · (1 − reserveFactor)`.
    ///
    /// # Errors
    ///
    /// [`Error::Underflow`] for a reserve factor above 100%, [`Error::MulDiv`] on overflow.
    pub fn supply_rate(&self, borrow_rate_per_second: U256) -> Result<U256> {
        let keep = WAD.try_sub(U256::from(self.reserve_factor_wad))?;
        mul_div(mul_div(borrow_rate_per_second, self.utilization()?, WAD)?, keep, WAD)
    }

    /// Accrues interest up to `now` (`Market.accrue`). `total_supply_shares` is the ERC-6909 total supply of
    /// the market's lender id. The period's integrated rate and the new rate at target come from the utilization
    /// before accrual ([`irm::adaptive_rate`]); the borrow index grows by `e^integral`, the integral capped at
    /// [`irm::MAX_GROWTH_EXPONENT`], rounded down and stopped at [`MAX_BORROW_INDEX`]; the interest is what the
    /// market is owed after, less before. The rate at target adapts even without borrows, but not in an empty market.
    ///
    /// # Errors
    ///
    /// [`Error::Underflow`] when `now` is before the last accrual, [`Error::CastOverflow`] when the supply passes
    /// 128 bits or the rate at target 64, and the rate math's errors.
    pub fn accrue(&mut self, total_supply_shares: U256, now: u64) -> Result<Accrual> {
        let mut next = *self;
        let elapsed = now.checked_sub(next.last_accrual).ok_or(Error::Underflow)?;
        if elapsed == 0 {
            return Ok(Accrual::default());
        }
        next.last_accrual = now;
        if next.total_supply_assets == 0 {
            *self = next;
            return Ok(Accrual::default());
        }
        let AdaptiveRate {
            integral,
            end_rate_at_target,
        } = irm::adaptive_rate(
            U256::from(next.rate_at_target),
            next.utilization()?,
            U256::from(elapsed),
        )?;
        next.rate_at_target = u64::try_from(end_rate_at_target).map_err(|_| Error::CastOverflow)?;
        if next.total_borrow_principal == 0 {
            *self = next;
            return Ok(Accrual::default());
        }

        let owed = next.total_borrow_assets()?;
        let exponent = integral.min(irm::MAX_GROWTH_EXPONENT);
        let growth = irm::to_uint(irm::exp_minus_one(irm::to_int(exponent)?)?)?;
        let index = U256::from(next.borrow_index);
        let grown = index.try_add(mul_div(index, growth, WAD.try_mul(WAD)?)?)?;
        next.borrow_index = to_u128(grown.min(U256::from(MAX_BORROW_INDEX)))?;

        let interest = next.total_borrow_assets()?.try_sub(owed)?;
        if interest.is_zero() {
            *self = next;
            return Ok(Accrual::default());
        }
        next.total_supply_assets = to_u128(U256::from(next.total_supply_assets).try_add(interest)?)?;

        let reserve_assets = mul_div(interest, U256::from(next.reserve_factor_wad), WAD)?;
        let reserve_shares = if reserve_assets.is_zero() {
            U256::ZERO
        } else {
            let supply_before = U256::from(next.total_supply_assets).try_sub(reserve_assets)?;
            to_shares(reserve_assets, supply_before, total_supply_shares)?
        };
        *self = next;
        Ok(Accrual {
            interest,
            reserve_shares,
        })
    }

    /// Books a borrow of `assets` with opening `fee` (`BorrowLogic.addDebt`, market part). The market must be
    /// accrued to now. The principal is rounded up, so the debt is `assets + fee` or a wei or so over, which lenders
    /// get. The position's limits (max debts, [`position_principal`]) depend on other state and are not checked.
    ///
    /// # Errors
    ///
    /// [`Error::InsufficientCash`] and the arithmetic errors of the contract.
    pub fn borrow(&mut self, assets: U256, fee: U256, total_supply_shares: U256) -> Result<Borrow> {
        let mut next = *self;
        let owed = next.total_borrow_assets()?;
        if assets > U256::from(next.total_supply_assets).try_sub(owed)? {
            return Err(Error::InsufficientCash);
        }

        let mut fee_shares = U256::ZERO;
        if !fee.is_zero() {
            fee_shares = to_shares(fee, U256::from(next.total_supply_assets), total_supply_shares)?;
        }

        let principal = to_principal(assets.try_add(fee)?, U256::from(next.borrow_index), Rounding::Up)?;
        next.total_borrow_principal = next.total_borrow_principal.try_add(to_u128(principal)?)?;
        next.total_supply_assets = to_u128(
            U256::from(next.total_supply_assets)
                .try_add(next.total_borrow_assets()?)?
                .try_sub(owed)?
                .try_sub(assets)?,
        )?;
        *self = next;
        Ok(Borrow { principal, fee_shares })
    }

    /// Debt of a position holding `principal`, rounded up (`TriptychMarketManager.debtOf` on an accrued market).
    ///
    /// # Errors
    ///
    /// As [`to_debt`].
    pub fn debt_of(&self, principal: U256) -> Result<U256> {
        to_debt(principal, U256::from(self.borrow_index), Rounding::Up)
    }

    /// What repaying up to `assets` removes from a position holding `principal` (`BorrowLogic.repayAmounts`): the
    /// whole debt if `assets` covers it, otherwise the principal `assets` covers, rounded down (none for a payment
    /// under one unit of principal's worth; lenders get what the cleared principal wasn't owed).
    ///
    /// # Errors
    ///
    /// [`Error::NoDebt`] without debt and [`Error::ZeroAmount`] for a payment of 0.
    pub fn repay_amounts(&self, principal: U256, assets: U256) -> Result<Repay> {
        if principal.is_zero() {
            return Err(Error::NoDebt);
        }
        let debt = self.debt_of(principal)?;
        if assets >= debt {
            return Ok(Repay {
                assets: debt,
                principal,
            });
        }
        if assets.is_zero() {
            return Err(Error::ZeroAmount);
        }
        Ok(Repay {
            assets,
            principal: to_principal(assets, U256::from(self.borrow_index), Rounding::Down)?,
        })
    }

    /// What a liquidation repaying up to `assets` removes from a position holding `principal`
    /// (`BorrowLogic.liquidationRepayAmounts`): the whole debt if `assets` covers it, otherwise the principal `assets`
    /// covers, rounded up, charged what that principal owes, rounded up. The liquidator bears the rounding, so a
    /// liquidation always clears debt.
    ///
    /// # Errors
    ///
    /// [`Error::NoDebt`] without debt and [`Error::ZeroAmount`] for a payment of 0.
    pub fn liquidation_repay_amounts(&self, principal: U256, assets: U256) -> Result<Repay> {
        if principal.is_zero() {
            return Err(Error::NoDebt);
        }
        let debt = self.debt_of(principal)?;
        if assets >= debt {
            return Ok(Repay {
                assets: debt,
                principal,
            });
        }
        if assets.is_zero() {
            return Err(Error::ZeroAmount);
        }
        let cleared = to_principal(assets, U256::from(self.borrow_index), Rounding::Up)?;
        Ok(Repay {
            assets: self.debt_of(cleared)?,
            principal: cleared,
        })
    }

    /// Takes `principal` off the market (`BorrowLogic.reduceDebt`, market part): a repayment's cleared principal or
    /// a written-off debt's.
    ///
    /// # Errors
    ///
    /// [`Error::CastOverflow`] or [`Error::Underflow`] for more principal than the market has.
    ///
    /// Returns what the market is owed less.
    pub fn reduce_debt(&mut self, principal: U256) -> Result<U256> {
        let owed = self.total_borrow_assets()?;
        let mut next = *self;
        next.total_borrow_principal = next.total_borrow_principal.try_sub(to_u128(principal)?)?;
        let assets = owed.try_sub(next.total_borrow_assets()?)?;
        *self = next;
        Ok(assets)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ray_is_1e27() {
        assert_eq!(RAY, U256::from(INITIAL_BORROW_INDEX));
        assert_eq!(RAY, U256::from(10_u64).pow(U256::from(27_u64)));
    }

    #[test]
    fn accrue_and_borrow_leave_market_unchanged_on_error() {
        let mut m = Market {
            total_supply_assets: u128::MAX.saturating_sub(1),
            total_borrow_principal: u128::MAX.saturating_sub(10),
            borrow_index: INITIAL_BORROW_INDEX,
            last_accrual: 1_000,
            rate_at_target: 10_000_000_000,
            ..Market::default()
        };
        let before = m;
        assert_eq!(m.accrue(U256::from(u128::MAX), 31_537_000), Err(Error::CastOverflow));
        assert_eq!(m, before);

        let mut b = Market {
            total_supply_assets: u128::MAX,
            total_borrow_principal: u128::MAX.saturating_sub(1),
            borrow_index: INITIAL_BORROW_INDEX / 2,
            ..Market::default()
        };
        let before_b = b;
        assert_eq!(
            b.borrow(U256::from(100_u64), U256::from(10_u64), U256::from(1_000_u64)),
            Err(Error::Overflow)
        );
        assert_eq!(b, before_b);
    }
}
