import * as core from "@triptych-fi/sdk-core";
import { type BaseClient, loadCore } from "../client";
import type { PoolStats } from "../indexer";

/**
 * What a pool paid each unit of liquidity in range over `seconds`, in each token (base units, times 2^128): the
 * change in its `feeGrowthGlobal0X128` and `feeGrowthGlobal1X128` between two reads, or the indexer's
 * (`poolFeeGrowth`)
 */
export interface FeeGrowth {
  growth0X128: bigint;
  growth1X128: bigint;
  seconds: number;
}

/**
 * The fee growth in the indexer's pool stats (the last day's) or in a point of its history (`indexer.feeGrowth`);
 * null while the indexer has none for the pool
 */
export function poolFeeGrowth(
  pool: Pick<PoolStats, "feeGrowth0X128" | "feeGrowth1X128" | "feeGrowthSeconds">,
): FeeGrowth | null {
  if (pool.feeGrowth0X128 == null || pool.feeGrowth1X128 == null || !pool.feeGrowthSeconds) return null;
  return {
    growth0X128: BigInt(pool.feeGrowth0X128),
    growth1X128: BigInt(pool.feeGrowth1X128),
    seconds: pool.feeGrowthSeconds,
  };
}

/**
 * What a full-range position earned in fees over the growth's seconds, scaled to a year, over its value (0.07 = 7%).
 * Token0's fees are valued at the pool price, so it needs no USD price and no decimals. Before any cut (`rangeApr`
 * takes it), and a position earns it only while in range. Null without a window or a price
 */
export const fullRangeApr = (growth: FeeGrowth, sqrtPriceX96: bigint): number | null =>
  core.fullRangeApr(
    growth.growth0X128.toString(),
    growth.growth1X128.toString(),
    sqrtPriceX96.toString(),
    growth.seconds,
  ) ?? null;

/**
 * `fullRangeApr` on a typical one of `windows` (the days of `indexer.feeGrowthOver`, say): the median of their rates,
 * each at the pool price. A day or two of unusual trading doesn't move it; a change that lasts past half the windows
 * does. Windows with no seconds (before the indexer's history) are left out. Null without any window or a price
 *
 * @example
 * const [pool] = await indexer.feeGrowthOver({ hours: 24, count: 7 });
 * const week = pool.windows.map(poolFeeGrowth).filter((w) => w !== null);
 * const typical = typicalFullRangeApr(week, sqrtPriceX96);
 */
export const typicalFullRangeApr = (windows: readonly FeeGrowth[], sqrtPriceX96: bigint): number | null =>
  core.typicalFullRangeApr({
    windows: windows.map((w) => ({
      feeGrowth0X128: w.growth0X128.toString(),
      feeGrowth1X128: w.growth1X128.toString(),
      seconds: w.seconds,
    })),
    sqrtPriceX96: sqrtPriceX96.toString(),
  }) ?? null;

/** What values a pool's liquidity in USD: its sqrt price, and its token1's USD price and decimals */
export interface LiquidityPrice {
  sqrtPriceX96: bigint;
  /** USD a whole token1 (the indexer's `PoolStats.token1Usd`) */
  token1Usd: number;
  decimals1: number;
}

/**
 * What staked liquidity earns in rewards a year at full range, over its value (0.07 = 7%): `fullRangeApr` for
 * rewards, so a range's rewards APR is this times its `concentration` (`rangeApr`, with a `keep` of 1) and compares
 * with the pool's fee APR for the same range. `perYearUsd` is what `liquidity` staked in range is paid a year.
 * Rewards are not paid in the pool's tokens, so it needs a price where the fee rate needs none. `fablesFullRangeApr`
 * calls it with a pool's stream. Null without liquidity or a price
 */
export const fullRangeRewardsApr = (perYearUsd: number, liquidity: bigint, price: LiquidityPrice): number | null =>
  core.fullRangeRewardsApr(
    perYearUsd,
    liquidity.toString(),
    price.sqrtPriceX96.toString(),
    price.token1Usd,
    price.decimals1,
  ) ?? null;

/**
 * How many times more liquidity a dollar buys in the range between two sqrt prices (either order) than at full
 * range, at the pool price: 1 at full range, about 40 at 5% either side. 0 out of range, where a position earns
 * nothing
 */
export const concentration = (sqrtPriceX96: bigint, sqrtPaX96: bigint, sqrtPbX96: bigint): number =>
  core.concentration(sqrtPriceX96.toString(), sqrtPaX96.toString(), sqrtPbX96.toString());

/**
 * `concentration` for a range `below` and `above` the price, as fractions of it (0.05 = 5%): from
 * `price * (1 - below)` to `price * (1 + above)`. Null for a range with no width or a malformed one
 */
export const concentrationOf = (below: number, above: number): number | null =>
  core.concentrationOf(below, above) ?? null;

/**
 * What a new position keeps of a range's APR once its own liquidity joins the pool's: `poolLiquidity` (in range) over
 * that plus `added`. Close to 1 for a small position
 */
export const dilution = (poolLiquidity: bigint, added: bigint): number =>
  core.dilution(poolLiquidity.toString(), added.toString());

/**
 * What a holder earns a year in a range, over the position's size, while it is in range (0.25 = 25%): the pool's
 * `fullRangeApr` times the range's `concentration`, times what the holder keeps. `keep` is the DEX's share for
 * liquidity providers (1 on Uniswap) and `cutWad` the protocol's cut (1e18 = 100%), read from the chain
 * (`client.feeCutWad()`): never a constant, it can change
 */
export const rangeApr = (fullRangeApr: number, concentration: number, keep: number, cutWad: bigint): number =>
  core.rangeApr(fullRangeApr, concentration, keep, cutWad.toString());

/** A range of a pool: its two sqrt prices, or how far it reaches below and above the price (0.05 = 5%) */
export type AprRange = { sqrtPaX96: bigint; sqrtPbX96: bigint } | { below: number; above: number };

/**
 * What a holder earns a year in `range` of a pool while it is in range, over the position's size (0.25 = 25%), in one
 * call: the pool's last day of fee growth and its price from the indexer's stats (`indexer.pools()`), and the
 * protocol's cut read from the chain here. `client` is the deployment that pays the fees: on a Fables pool, Uniswap
 * v4's. `keep` is the DEX's share for liquidity providers (1 by default).
 *
 * Null while the indexer has no fee growth for the pool, and for a range with no width.
 *
 * @example
 * const pool = (await indexer.pools()).find((p) => p.key === key);
 * const apr = pool && (await poolRangeApr(triptych, { pool, range: { below: 0.05, above: 0.05 } }));
 */
export async function poolRangeApr(
  client: BaseClient,
  request: { pool: PoolStats; range: AprRange; keep?: number },
): Promise<number | null> {
  const { pool, range, keep = 1 } = request;
  const growth = poolFeeGrowth(pool);
  if (!growth || pool.sqrtPriceX96 == null) return null;
  const sqrtPriceX96 = BigInt(pool.sqrtPriceX96);
  const [cutWad] = await Promise.all([client.feeCutWad(), loadCore()]);
  const full = fullRangeApr(growth, sqrtPriceX96);
  const concentrated =
    "below" in range
      ? concentrationOf(range.below, range.above)
      : concentration(sqrtPriceX96, range.sqrtPaX96, range.sqrtPbX96);
  return full === null || concentrated === null ? null : rangeApr(full, concentrated, keep, cutWad);
}
