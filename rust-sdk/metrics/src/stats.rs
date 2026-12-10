//! The protocol across every account, from the indexer's trades and open positions: how much traded and what LPs
//! earned over a window, who earned the most, and what is open in each market, per direction.

use alloy_primitives::{U160, U256};

use super::position::PoolPricing;
use triptych_sdk_core::Result;
use triptych_sdk_core::num::Checked;
use triptych_sdk_core::uniswap::amounts_for_liquidity;
use triptych_sdk_flows::PerToken;

/// What a trade did to a position, as the indexer names it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(
    feature = "serde",
    derive(serde::Serialize, serde::Deserialize),
    serde(rename_all = "snake_case")
)]
#[cfg_attr(feature = "wasm", derive(tsify::Tsify))]
pub enum TradeKind {
    /// Opened the position.
    Open,
    /// Added margin.
    AddMargin,
    /// Borrowed more into the position.
    LeverageUp,
    /// Put its fees back into the range.
    Compound,
    /// Borrowed without changing the range.
    Borrow,
    /// Took margin out.
    RemoveMargin,
    /// Repaid debt out of the range.
    LeverageDown,
    /// Repaid debt from the wallet.
    Repay,
    /// Closed the position.
    Close,
    /// A liquidator took part or all of it.
    Liquidation,
    /// Collected its fees.
    Collect,
    /// Claimed its staking rewards.
    Claim,
    /// A kind this version doesn't know: counted as a trade of no size.
    #[cfg_attr(feature = "serde", serde(other))]
    Other,
}

impl TradeKind {
    /// Whether the trade changes the position's size, and so counts as volume: opens, closes, liquidations and margin
    /// or leverage changes. Collecting, compounding, claiming, borrowing and repaying move no liquidity in or out.
    #[must_use]
    pub const fn is_volume(self) -> bool {
        matches!(
            self,
            Self::Open
                | Self::AddMargin
                | Self::LeverageUp
                | Self::RemoveMargin
                | Self::LeverageDown
                | Self::Close
                | Self::Liquidation
        )
    }
}

/// One trade, as the indexer's `/trades` serves it (USD as of its block).
#[derive(Debug, Clone, PartialEq)]
#[cfg_attr(
    feature = "serde",
    derive(serde::Serialize, serde::Deserialize),
    serde(rename_all = "camelCase")
)]
#[cfg_attr(feature = "wasm", derive(tsify::Tsify))]
pub struct StatsTrade {
    /// The account that made it, lowercase.
    pub account: String,
    /// What it did.
    pub kind: TradeKind,
    /// How much of the position it moved (all of it on an open or a close).
    pub size_usd: f64,
    /// Fees it collected or compounded, the ones a close takes included.
    #[cfg_attr(feature = "serde", serde(default))]
    pub fees_earned_usd: f64,
    /// Realized profit, on the trade that ended the position.
    #[cfg_attr(feature = "serde", serde(default))]
    pub pnl_usd: Option<f64>,
    /// What a claim took in staking rewards, in USD: profit no close counts.
    #[cfg_attr(feature = "serde", serde(default))]
    pub rewards_usd: f64,
    /// Unix seconds.
    pub timestamp: u64,
}

/// What happened over a window.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
#[cfg_attr(
    feature = "serde",
    derive(serde::Serialize, serde::Deserialize),
    serde(rename_all = "camelCase")
)]
#[cfg_attr(feature = "wasm", derive(tsify::Tsify))]
pub struct ActivityTotals {
    /// Trades that changed a position's size ([`TradeKind::is_volume`]).
    pub trades: u32,
    /// Their sizes added up.
    pub volume_usd: f64,
    /// Fees the window's trades collected or compounded.
    pub fees_earned_usd: f64,
    /// Liquidations among the trades.
    pub liquidations: u32,
    /// Accounts that made any trade.
    pub accounts: u32,
}

/// The trades at or after `since` (unix seconds) added up: their count, volume, fees earned and liquidations.
#[must_use]
pub fn activity_totals(trades: &[StatsTrade], since: u64) -> ActivityTotals {
    let mut total = ActivityTotals::default();
    let mut accounts: Vec<&str> = Vec::new();
    for t in trades.iter().filter(|t| t.timestamp >= since) {
        if t.kind.is_volume() {
            total.trades = total.trades.saturating_add(1);
            total.volume_usd += t.size_usd;
        }
        if t.kind == TradeKind::Liquidation {
            total.liquidations = total.liquidations.saturating_add(1);
        }
        total.fees_earned_usd += t.fees_earned_usd;
        if !accounts.contains(&t.account.as_str()) {
            accounts.push(&t.account);
        }
    }
    total.accounts = u32::try_from(accounts.len()).unwrap_or(u32::MAX);
    total
}

/// What a leaderboard ranks by.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[cfg_attr(
    feature = "serde",
    derive(serde::Serialize, serde::Deserialize),
    serde(rename_all = "camelCase")
)]
#[cfg_attr(feature = "wasm", derive(tsify::Tsify))]
pub enum LeaderboardOrder {
    /// Fees earned: who picked ranges the price traded through.
    #[default]
    FeesEarned,
    /// Realized profit.
    Pnl,
}

/// One account's line on the leaderboard.
#[derive(Debug, Clone, PartialEq)]
#[cfg_attr(
    feature = "serde",
    derive(serde::Serialize, serde::Deserialize),
    serde(rename_all = "camelCase")
)]
#[cfg_attr(feature = "wasm", derive(tsify::Tsify))]
pub struct Leader {
    /// Its place, from 1.
    pub rank: u32,
    /// The account, lowercase.
    pub account: String,
    /// Fees its trades collected or compounded.
    pub fees_earned_usd: f64,
    /// Realized profit of the positions it ended, plus the rewards it claimed.
    pub pnl_usd: f64,
    /// Positions it ended (closed, or liquidated to the end).
    pub closed: u32,
    /// Of those, the ones that ended in profit.
    pub closed_in_profit: u32,
    /// `closed_in_profit` over `closed` (0.5 = half); `None` before it ended any.
    pub profit_share: Option<f64>,
    /// Every trade it made.
    pub trades: u32,
}

impl Leader {
    fn new(account: &str) -> Self {
        Self {
            rank: 0,
            account: account.to_owned(),
            fees_earned_usd: 0.0,
            pnl_usd: 0.0,
            closed: 0,
            closed_in_profit: 0,
            profit_share: None,
            trades: 0,
        }
    }
}

/// Every account that traded at or after `since` (unix seconds), best first by `order`. Equal accounts keep the
/// order of their addresses, so the list never reshuffles between reads.
#[must_use]
pub fn leaderboard(trades: &[StatsTrade], since: u64, order: LeaderboardOrder) -> Vec<Leader> {
    let mut leaders: Vec<Leader> = Vec::new();
    for t in trades.iter().filter(|t| t.timestamp >= since) {
        let at = leaders.iter().position(|l| l.account == t.account).unwrap_or_else(|| {
            leaders.push(Leader::new(&t.account));
            leaders.len().saturating_sub(1)
        });
        let Some(l) = leaders.get_mut(at) else { continue };
        l.trades = l.trades.saturating_add(1);
        l.fees_earned_usd += t.fees_earned_usd;
        l.pnl_usd += t.rewards_usd;
        if let Some(pnl) = t.pnl_usd {
            l.pnl_usd += pnl;
            l.closed = l.closed.saturating_add(1);
            if pnl > 0.0 {
                l.closed_in_profit = l.closed_in_profit.saturating_add(1);
            }
        }
    }
    let key = |l: &Leader| match order {
        LeaderboardOrder::FeesEarned => l.fees_earned_usd,
        LeaderboardOrder::Pnl => l.pnl_usd,
    };
    leaders.sort_by(|a, b| key(b).total_cmp(&key(a)).then_with(|| a.account.cmp(&b.account)));
    for (place, l) in (1_u32..).zip(leaders.iter_mut()) {
        l.rank = place;
        l.profit_share = (l.closed > 0).then(|| f64::from(l.closed_in_profit) / f64::from(l.closed));
    }
    leaders
}

/// Which way a position leans on token0, from the tokens it owes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(
    feature = "serde",
    derive(serde::Serialize, serde::Deserialize),
    serde(rename_all = "camelCase")
)]
#[cfg_attr(feature = "wasm", derive(tsify::Tsify))]
pub enum Direction {
    /// Owes both tokens: it earns while the price stays in range, either way.
    Balanced,
    /// Owes token1: it gains when token0 rises.
    Long,
    /// Owes token0: it gains when token0 falls.
    Short,
    /// Owes nothing.
    Unleveraged,
}

/// A position's direction from whether it owes token0 and token1, as the indexer names a trade's side.
#[must_use]
pub const fn direction(owes0: bool, owes1: bool) -> Direction {
    match (owes0, owes1) {
        (true, true) => Direction::Balanced,
        (false, true) => Direction::Long,
        (true, false) => Direction::Short,
        (false, false) => Direction::Unleveraged,
    }
}

/// One open position (or one holder's part of it), as the indexer's `/positions/open` serves it.
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(
    feature = "serde",
    derive(serde::Serialize, serde::Deserialize),
    serde(rename_all = "camelCase")
)]
#[cfg_attr(feature = "wasm", derive(tsify::Tsify))]
pub struct OpenPosition {
    /// The market it is in: any key the caller also gives its [`MarketPricing`] (a pool's key).
    pub market: String,
    /// One end of the range, a Q64.96 sqrt price.
    pub sqrt_pa_x96: U160,
    /// The other end.
    pub sqrt_pb_x96: U160,
    /// Its liquidity.
    #[cfg_attr(feature = "serde", serde(with = "triptych_sdk_core::serde_num"))]
    #[cfg_attr(feature = "wasm", tsify(type = "string"))]
    pub liquidity: u128,
    /// Whether it owes any token0.
    pub owes0: bool,
    /// Whether it owes any token1.
    pub owes1: bool,
}

/// How one market's positions are valued.
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(
    feature = "serde",
    derive(serde::Serialize, serde::Deserialize),
    serde(rename_all = "camelCase")
)]
#[cfg_attr(feature = "wasm", derive(tsify::Tsify))]
pub struct MarketPricing {
    /// The key its positions give as their `market`.
    pub market: String,
    /// Its pool price and the quote token's USD price.
    pub pricing: PoolPricing,
}

/// The positions of one direction in a market.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[cfg_attr(
    feature = "serde",
    derive(serde::Serialize, serde::Deserialize),
    serde(rename_all = "camelCase")
)]
#[cfg_attr(feature = "wasm", derive(tsify::Tsify))]
pub struct DirectionTotal {
    /// How many.
    pub positions: u32,
    /// Their size, valued at the pool price (USD, 1e18).
    pub size_usd_wad: U256,
}

impl DirectionTotal {
    fn add(&mut self, size_usd_wad: U256) -> Result<()> {
        self.positions = self.positions.saturating_add(1);
        self.size_usd_wad = self.size_usd_wad.try_add(size_usd_wad)?;
        Ok(())
    }
}

/// What is open in one market.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
#[cfg_attr(
    feature = "serde",
    derive(serde::Serialize, serde::Deserialize),
    serde(rename_all = "camelCase")
)]
#[cfg_attr(feature = "wasm", derive(tsify::Tsify))]
pub struct MarketOpen {
    /// The market's key.
    pub market: String,
    /// Positions owing both tokens.
    pub balanced: DirectionTotal,
    /// Positions owing token1.
    pub long: DirectionTotal,
    /// Positions owing token0.
    pub short: DirectionTotal,
    /// Positions owing nothing.
    pub unleveraged: DirectionTotal,
    /// All of them.
    pub total: DirectionTotal,
}

/// Each of `markets`, in their order, with its open `positions` valued at its pool price and added up per
/// [`Direction`]. A position whose market isn't among `markets` is left out.
///
/// # Errors
///
/// As [`PoolPricing::prices`] and [`amounts_for_liquidity`].
pub fn open_by_market(positions: &[OpenPosition], markets: &[MarketPricing]) -> Result<Vec<MarketOpen>> {
    markets
        .iter()
        .map(|m| {
            let prices = m.pricing.prices()?;
            let mut open = MarketOpen {
                market: m.market.clone(),
                ..MarketOpen::default()
            };
            for p in positions.iter().filter(|p| p.market == m.market) {
                let (amount0, amount1) =
                    amounts_for_liquidity(m.pricing.pool_sqrt_price_x96, p.sqrt_pa_x96, p.sqrt_pb_x96, p.liquidity)?;
                let amounts = PerToken {
                    token0: amount0,
                    token1: amount1,
                };
                let size = prices
                    .token0
                    .usd(amounts.token0)?
                    .try_add(prices.token1.usd(amounts.token1)?)?;
                let side = match direction(p.owes0, p.owes1) {
                    Direction::Balanced => &mut open.balanced,
                    Direction::Long => &mut open.long,
                    Direction::Short => &mut open.short,
                    Direction::Unleveraged => &mut open.unleveraged,
                };
                side.add(size)?;
                open.total.add(size)?;
            }
            Ok(open)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use triptych_sdk_core::Side;

    fn trade(account: &str, kind: TradeKind, size: f64, fees: f64, pnl: Option<f64>, timestamp: u64) -> StatsTrade {
        StatsTrade {
            account: account.into(),
            kind,
            size_usd: size,
            fees_earned_usd: fees,
            pnl_usd: pnl,
            rewards_usd: 0.0,
            timestamp,
        }
    }

    fn sample() -> Vec<StatsTrade> {
        vec![
            trade("0xa", TradeKind::Open, 1_000.0, 0.0, None, 100),
            trade("0xa", TradeKind::Collect, 0.0, 12.0, None, 150),
            trade("0xa", TradeKind::Close, 1_050.0, 8.0, Some(40.0), 200),
            trade("0xb", TradeKind::Open, 5_000.0, 0.0, None, 120),
            trade("0xb", TradeKind::Liquidation, 5_000.0, 0.0, Some(-300.0), 210),
            trade("0xc", TradeKind::Claim, 0.0, 0.0, None, 50),
        ]
    }

    #[test]
    fn activity_counts_only_size_changes_as_volume() {
        let total = activity_totals(&sample(), 100);
        assert_eq!(total.trades, 4);
        assert!((total.volume_usd - 12_050.0).abs() < 1e-9);
        assert!((total.fees_earned_usd - 20.0).abs() < 1e-9);
        assert_eq!(total.liquidations, 1);
        // 0xc claimed before the window
        assert_eq!(total.accounts, 2);
        assert_eq!(activity_totals(&sample(), 1_000), ActivityTotals::default());
    }

    #[test]
    fn leaderboard_ranks_by_fees_or_profit() {
        let by_fees = leaderboard(&sample(), 0, LeaderboardOrder::FeesEarned);
        let accounts: Vec<&str> = by_fees.iter().map(|l| l.account.as_str()).collect();
        // 0xb and 0xc earned nothing: they keep their addresses' order
        assert_eq!(accounts, ["0xa", "0xb", "0xc"]);
        let first = by_fees.first().unwrap();
        assert_eq!(
            (first.rank, first.trades, first.closed, first.closed_in_profit),
            (1, 3, 1, 1)
        );
        assert!((first.fees_earned_usd - 20.0).abs() < 1e-9);
        assert_eq!(first.profit_share, Some(1.0));
        assert_eq!(by_fees.last().unwrap().profit_share, None);

        let by_pnl = leaderboard(&sample(), 0, LeaderboardOrder::Pnl);
        let accounts: Vec<&str> = by_pnl.iter().map(|l| l.account.as_str()).collect();
        assert_eq!(accounts, ["0xa", "0xc", "0xb"]);
        assert_eq!(by_pnl.last().unwrap().profit_share, Some(0.0));
        assert_eq!(by_pnl.last().unwrap().rank, 3);
    }

    #[test]
    fn a_window_leaves_out_older_trades() {
        let recent = leaderboard(&sample(), 205, LeaderboardOrder::FeesEarned);
        assert_eq!(recent.len(), 1);
        assert_eq!(recent.first().unwrap().account, "0xb");
    }

    #[test]
    fn direction_follows_the_debts() {
        assert_eq!(direction(true, true), Direction::Balanced);
        assert_eq!(direction(false, true), Direction::Long);
        assert_eq!(direction(true, false), Direction::Short);
        assert_eq!(direction(false, false), Direction::Unleveraged);
    }

    #[test]
    fn open_positions_add_up_per_market_and_direction() {
        // Price 1 with both tokens at $1 (18 decimals): a full-ish range of liquidity L holds about L of each token
        let one = U160::from(1_u8) << 96;
        let pricing = PoolPricing {
            pool_sqrt_price_x96: one,
            quote: Side::Token1,
            quote_price_wad: U256::from(10_u64.pow(18)),
            decimals0: 18,
            decimals1: 18,
        };
        let low = one >> 1;
        let high = one << 1;
        let position = |market: &str, owes0, owes1| OpenPosition {
            market: market.into(),
            sqrt_pa_x96: low,
            sqrt_pb_x96: high,
            liquidity: 10_u128.pow(18),
            owes0,
            owes1,
        };
        let positions = [
            position("a", true, true),
            position("a", false, true),
            position("a", false, true),
            position("b", true, false),
            position("unknown", false, false),
        ];
        let markets = [
            MarketPricing {
                market: "a".into(),
                pricing,
            },
            MarketPricing {
                market: "b".into(),
                pricing,
            },
        ];
        let open = open_by_market(&positions, &markets).unwrap();
        assert_eq!(open.len(), 2);
        let a = open.first().unwrap();
        assert_eq!((a.balanced.positions, a.long.positions, a.short.positions), (1, 2, 0));
        assert_eq!(a.total.positions, 3);
        // Each holds 0.5 of token0 and 0.5 of token1, $1 in all, less rounding
        let each = a.balanced.size_usd_wad;
        assert!(each > U256::from(999_999_999_999_999_990_u64) && each <= U256::from(10_u64.pow(18)));
        assert_eq!(a.long.size_usd_wad, each * U256::from(2_u8));
        assert_eq!(a.total.size_usd_wad, each * U256::from(3_u8));
        let b = open.last().unwrap();
        assert_eq!((b.short.positions, b.total.positions), (1, 1));
    }

    #[test]
    fn claimed_rewards_count_as_profit_but_close_nothing() {
        let mut trades = sample();
        trades.push(StatsTrade {
            rewards_usd: 25.0,
            ..trade("0xb", TradeKind::Claim, 0.0, 0.0, None, 220)
        });
        let by_pnl = leaderboard(&trades, 0, LeaderboardOrder::Pnl);
        let b = by_pnl.iter().find(|l| l.account == "0xb").unwrap();
        assert!((b.pnl_usd - -275.0).abs() < 1e-9);
        assert_eq!((b.closed, b.closed_in_profit), (1, 0));
    }
}
