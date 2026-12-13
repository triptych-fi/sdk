import * as core from "@triptych-fi/sdk-core";
import type { OpenPositionRow, Trade } from "../indexer";
import type { PoolPricing } from "./position";

/** What happened over a window, across every account */
export interface ActivityTotals {
  /** Trades that changed a position's size: opens, closes, liquidations, margin and leverage changes */
  trades: number;
  /** Their sizes added up (USD as of each trade's block) */
  volumeUsd: number;
  /** Fees the window's trades collected or compounded, the ones closes took included */
  feesEarnedUsd: number;
  liquidations: number;
  /** Accounts that made any trade */
  accounts: number;
}

/** What a leaderboard ranks by: fees earned (who picked ranges the price traded through) or realized profit */
export type LeaderboardOrder = "feesEarned" | "pnl";

/** One account's line on the leaderboard */
export interface Leader {
  /** Its place, from 1 */
  rank: number;
  /** Lowercase */
  account: string;
  feesEarnedUsd: number;
  /** Realized profit of the positions it ended */
  pnlUsd: number;
  /** Positions it ended (closed, or liquidated to the end) */
  closed: number;
  closedInProfit: number;
  /** `closedInProfit` over `closed` (0.5 = half); null before it ended any */
  profitShare: number | null;
  /** Every trade it made */
  trades: number;
}

const coreTrades = (trades: readonly Trade[]): core.StatsTrade[] =>
  trades.map((t) => ({
    account: t.account.toLowerCase(),
    kind: t.kind as core.TradeKind,
    sizeUsd: t.sizeUsd,
    feesEarnedUsd: t.feesEarnedUsd ?? 0,
    pnlUsd: t.pnlUsd ?? undefined,
    timestamp: t.timestamp,
  }));

/**
 * The trades at or after `since` (unix seconds) added up: how many changed a position's size, their volume, the fees
 * they earned, liquidations and the accounts behind them
 *
 * @example
 * const since = Math.floor(Date.now() / 1000) - 86_400;
 * const day = activityTotals(await indexer.tradesSince(since), since);
 */
export const activityTotals = (trades: readonly Trade[], since: number): ActivityTotals =>
  core.activityTotals({ trades: coreTrades(trades), since });

/**
 * Every account that traded at or after `since` (unix seconds), best first by `order` (default: fees earned). Equal
 * accounts keep their addresses' order, so the list never reshuffles between reads
 */
export function leaderboard(trades: readonly Trade[], since: number, order: LeaderboardOrder = "feesEarned"): Leader[] {
  return core
    .leaderboard({ trades: coreTrades(trades), since, order })
    .leaders.map((l) => ({ ...l, profitShare: l.profitShare ?? null }));
}

/** Which way a position leans on token0: owing both tokens, token1 (long), token0 (short) or nothing */
export type Direction = "balanced" | "long" | "short" | "unleveraged";

/** The positions of one direction in a market */
export interface DirectionTotal {
  positions: number;
  /** Their size at the pool price (USD, WAD) */
  sizeUsdWad: bigint;
}

/** What is open in one market */
export interface MarketOpen {
  market: string;
  balanced: DirectionTotal;
  long: DirectionTotal;
  short: DirectionTotal;
  unleveraged: DirectionTotal;
  total: DirectionTotal;
}

/** A market to add open positions up for: its key (a pool's) and how it is priced */
export interface MarketToValue {
  market: string;
  pricing: PoolPricing;
}

const same = (a: string | null, b: string) => a !== null && a.toLowerCase() === b.toLowerCase();

const directionTotal = (d: core.DirectionTotal): DirectionTotal => ({
  positions: d.positions,
  sizeUsdWad: BigInt(d.sizeUsdWad),
});

/**
 * Each of `markets`, in its order, with the open positions in it valued at its pool price and added up per direction.
 * A position's market is its `pool` (lowercase); one in no market given is left out
 *
 * @example
 * const open = openByMarket(await indexer.openPositions(), [{ market: poolKey, pricing }]);
 */
export function openByMarket(positions: readonly OpenPositionRow[], markets: readonly MarketToValue[]): MarketOpen[] {
  const owes = (p: OpenPositionRow, token: string | null) =>
    token !== null && p.debts.some((d) => same(token, d.asset) && BigInt(d.assets) > 0n);
  const result = core.openByMarket({
    positions: positions
      .filter((p) => p.pool !== null)
      .map((p) => ({
        market: p.pool!.toLowerCase(),
        sqrtPaX96: p.sqrtPaX96,
        sqrtPbX96: p.sqrtPbX96,
        liquidity: p.liquidity,
        owes0: owes(p, p.token0),
        owes1: owes(p, p.token1),
      })),
    markets: markets.map((m) => ({
      market: m.market.toLowerCase(),
      pricing: {
        poolSqrtPriceX96: m.pricing.poolSqrtPriceX96.toString(),
        quote: m.pricing.quote,
        quotePriceWad: m.pricing.quotePriceWad.toString(),
        decimals0: m.pricing.decimals0,
        decimals1: m.pricing.decimals1,
      },
    })),
  });
  return result.markets.map((m) => ({
    market: m.market,
    balanced: directionTotal(m.balanced),
    long: directionTotal(m.long),
    short: directionTotal(m.short),
    unleveraged: directionTotal(m.unleveraged),
    total: directionTotal(m.total),
  }));
}
