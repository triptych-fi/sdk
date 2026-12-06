//! Checked arithmetic and casts: every operation that can revert in Solidity returns an [`Error`] here, where the
//! contract reverts.

use alloy_primitives::{I256, U160, U256, U512, uint};

use crate::error::{Error, Result};

/// 1e18, the fixed-point unit of every `*_wad` value.
pub const WAD: U256 = U256::from_limbs([1_000_000_000_000_000_000, 0, 0, 0]);

/// Solidity's checked `+`, `-`, `*` and `/`: an [`Error`] where the contract would revert.
pub trait Checked: Sized {
    /// `self + rhs`.
    ///
    /// # Errors
    ///
    /// [`Error::Overflow`] past the type's range.
    fn try_add(self, rhs: Self) -> Result<Self>;
    /// `self - rhs`.
    ///
    /// # Errors
    ///
    /// [`Error::Underflow`] below the type's range.
    fn try_sub(self, rhs: Self) -> Result<Self>;
    /// `self * rhs`.
    ///
    /// # Errors
    ///
    /// [`Error::Overflow`] past the type's range.
    fn try_mul(self, rhs: Self) -> Result<Self>;
    /// `self / rhs`, rounded toward zero.
    ///
    /// # Errors
    ///
    /// [`Error::DivisionByZero`] for a zero `rhs`.
    fn try_div(self, rhs: Self) -> Result<Self>;
}

macro_rules! impl_checked {
    ($($t:ty),*) => {$(
        impl Checked for $t {
            #[inline]
            fn try_add(self, rhs: Self) -> Result<Self> {
                self.checked_add(rhs).ok_or(Error::Overflow)
            }
            #[inline]
            fn try_sub(self, rhs: Self) -> Result<Self> {
                self.checked_sub(rhs).ok_or(Error::Underflow)
            }
            #[inline]
            fn try_mul(self, rhs: Self) -> Result<Self> {
                self.checked_mul(rhs).ok_or(Error::Overflow)
            }
            #[inline]
            fn try_div(self, rhs: Self) -> Result<Self> {
                self.checked_div(rhs).ok_or(Error::DivisionByZero)
            }
        }
    )*};
}

impl_checked!(U256, U512, u128, u64, I256);

const fn mul10([l0, l1, l2, l3]: [u64; 4]) -> [u64; 4] {
    let p0 = (l0 as u128).wrapping_mul(10);
    let p1 = (l1 as u128).wrapping_mul(10).wrapping_add(p0 >> 64);
    let p2 = (l2 as u128).wrapping_mul(10).wrapping_add(p1 >> 64);
    let p3 = (l3 as u128).wrapping_mul(10).wrapping_add(p2 >> 64);
    #[expect(clippy::cast_possible_truncation, reason = "low 64 bits of each limb product")]
    [p0 as u64, p1 as u64, p2 as u64, p3 as u64]
}

#[expect(clippy::indexing_slicing, reason = "i < 78 matches POW10 length")]
const POW10: [U256; 78] = {
    let mut table = [U256::ZERO; 78];
    let mut limbs = [1_u64, 0, 0, 0];
    let mut i = 0;
    while i < 78 {
        table[i] = U256::from_limbs(limbs);
        limbs = mul10(limbs);
        i = i.wrapping_add(1);
    }
    table
};

/// `10^decimals`.
///
/// # Errors
///
/// [`Error::Overflow`] for 78 or more decimals.
#[inline]
pub fn pow10(decimals: u8) -> Result<U256> {
    POW10.get(usize::from(decimals)).copied().ok_or(Error::Overflow)
}

/// `PRICE_SCALE` in `types/Price.sol`: a token's price is USD (18 decimals) per 1e36 of its smallest unit, so
/// `value = amount · price / PRICE_SCALE` for a token of any decimals.
pub const PRICE_SCALE: U256 = uint!(1_000_000_000_000_000_000_000_000_000_000_000_000_U256);

/// `priceFromUsd` in `types/Price.sol`: the price the contracts carry for a token of `decimals` whose whole token is worth
/// `price_wad` USD (18 decimals).
///
/// # Errors
///
/// [`Error::Underflow`] for more than 36 decimals and [`Error::Overflow`] for a price too large.
pub fn price_from_usd(price_wad: U256, decimals: u8) -> Result<U256> {
    let exponent = 36_u8.checked_sub(decimals).ok_or(Error::Underflow)?;
    price_wad.try_mul(pow10(exponent)?)
}

/// `SafeCastLib.toUint128`
///
/// # Errors
///
/// [`Error::CastOverflow`] past 128 bits.
#[inline]
pub fn to_u128(value: U256) -> Result<u128> {
    u128::try_from(value).map_err(|_| Error::CastOverflow)
}

/// `SafeCastLib.toUint160`
///
/// # Errors
///
/// [`Error::CastOverflow`] past 160 bits.
#[inline]
pub fn to_u160(value: U256) -> Result<U160> {
    U160::checked_from_limbs_slice(value.as_limbs()).ok_or(Error::CastOverflow)
}

/// `SafeCastLib.toInt256`
///
/// # Errors
///
/// [`Error::CastOverflow`] past `int256`'s range.
#[inline]
pub fn to_i256(value: U256) -> Result<I256> {
    I256::try_from(value).map_err(|_| Error::CastOverflow)
}

/// A `uint160` as a `uint256`.
#[inline]
#[must_use]
pub fn widen(value: U160) -> U256 {
    U256::from(value)
}
