import * as core from "@triptych-fi/sdk-core";
import { fullRangeRewardsApr, type LiquidityPrice } from "./range-apr";

/**
 * `total` split across `weights` in proportion, each part rounded down and the dust added to the largest weight, so
 * the parts add up to `total`. For rewards paid to an account as one sum and shown per position (Fables pays FABLES
 * per wallet: `fablesAccountRewards`). Equal parts while every weight is zero
 */
export function splitProRata(total: bigint, weights: readonly bigint[]): bigint[] {
  return core.splitProRata(total.toString(), weights.map(String)).map(BigInt);
}

/** Staked liquidity in one range of a pool, as the indexer keeps it (`indexer.fablesStaked`) */
export interface StakedRange {
  tickLower: number;
  tickUpper: number;
  /** The liquidity staked in the range, as a decimal string or a bigint */
  staked: string | bigint;
}

/** A pool's staked liquidity in range, and what it holds in token1 (raw units) at the pool price */
export interface StakedDepth {
  liquidity: bigint;
  depth1: number;
}

/** The staked liquidity in range at the pool's `tick`, and what it holds in token1: its token1, plus its token0 at the pool price */
export function stakedDepth(ranges: readonly StakedRange[], tick: number, sqrtPriceX96: bigint): StakedDepth {
  const depth = core.stakedDepth({
    ranges: ranges.map((r) => ({ tickLower: r.tickLower, tickUpper: r.tickUpper, staked: r.staked.toString() })),
    tick,
    sqrtPriceX96: sqrtPriceX96.toString(),
  });
  return { liquidity: BigInt(depth.liquidity), depth1: depth.depth1 };
}

/** What a Fables pool pays its stakers this week, and what Fables' app holds that payment to */
export interface FablesStream {
  /** FABLES (base units) this week to the pool's stakers: its budget */
  perWeek: bigint;
  /** The FABLES price the week's budget was set at; null while unknown (the fee credit isn't scaled) */
  budgetPriceUsd: number | null;
  /** The pool's swap fees over the last day, in USD; null while unknown (no fee credit applied) */
  fees24hUsd: number | null;
  /** USD of incentives voters put on the pool this week */
  incentivesUsd: number;
  /** The staked liquidity in range; null while the indexer can't say (no rewards figure then) */
  staked: bigint | null;
  /** All the pool's liquidity in range */
  liquidity: bigint;
  /** What the staked liquidity holds, in token1 (raw units); null with `staked` */
  depth1: number | null;
  /**
   * The depth (token1, raw units) at which the pool earns its whole budget: below it Fables pays the budget times
   * depth / refDepth. Null while the budget file can't be read
   */
  refDepth1: number | null;
}

/** A Fables pool as the chain has it (`fablesPoolState`) */
interface FablesPoolReads {
  sqrtPriceX96: bigint;
  tick: number;
  liquidity: bigint;
  /** FABLES a week from the on-chain vote share: used while the budget file has no figure for the pool */
  perWeek: bigint;
}

/** A pool's line of Fables' weekly budget file (`fetchFablesBudget`) */
interface FablesPoolBudgetLine {
  perWeek?: bigint;
  refDepth1?: number;
  incentivesUsd?: number;
}

/**
 * A Fables pool's stream from its reads: the pool on chain (`fablesPoolState`), its line of the week's budget
 * (`fetchFablesBudget`, with the budget's FABLES price), its staked ranges (`indexer.fablesStaked`; undefined while
 * the indexer can't answer) and its swap fees over the last day (`indexer.pools`)
 */
export function fablesStream(
  pool: FablesPoolReads,
  inputs: {
    budget?: FablesPoolBudgetLine;
    budgetPriceUsd?: number | null;
    ranges?: readonly StakedRange[];
    fees24hUsd?: number | null;
  } = {},
): FablesStream {
  const depth = inputs.ranges && stakedDepth(inputs.ranges, pool.tick, pool.sqrtPriceX96);
  return {
    perWeek: inputs.budget?.perWeek ?? pool.perWeek,
    budgetPriceUsd: inputs.budgetPriceUsd ?? null,
    fees24hUsd: inputs.fees24hUsd ?? null,
    incentivesUsd: inputs.budget?.incentivesUsd ?? 0,
    staked: depth?.liquidity ?? null,
    liquidity: pool.liquidity,
    depth1: depth?.depth1 ?? null,
    refDepth1: inputs.budget?.refDepth1 ?? null,
  };
}

const coreStream = (stream: FablesStream & { staked: bigint }, priceUsd: number): core.FablesStream => ({
  perWeek: stream.perWeek.toString(),
  priceUsd,
  budgetPriceUsd: stream.budgetPriceUsd ?? undefined,
  fees24hUsd: stream.fees24hUsd ?? undefined,
  incentivesUsd: stream.incentivesUsd,
  staked: stream.staked.toString(),
  liquidity: stream.liquidity.toString(),
  depth1: stream.depth1 ?? undefined,
  refDepth1: stream.refDepth1 ?? undefined,
});

const hasStaked = (stream: FablesStream): stream is FablesStream & { staked: bigint } => stream.staked !== null;

/**
 * A Fables pool's FABLES APR as Fables' app shows it (0.25 = 25%): what its stakers are paid a year at `priceUsd` a
 * FABLES, over the staked share of `activeTvlUsd`, quoted for a small deposit staked next to them. `activeTvlUsd` is
 * the pool's in-range TVL (`PoolStats.activeTvlUsd`), the base Fables quotes its APRs over: all deposits as the base
 * understates the rate several times in a pool most of which sits out of range. Stakers are paid the budget times
 * depth / refDepth below the reference depth, held to the fee credit (1.5x their swap fees plus 2x the pool's
 * incentives). A position's own rate is higher the narrower its range (`fablesRewardsPerYearUsd` over its value).
 * Null without the TVL, the staked liquidity or the budget's reference depth
 */
export function fablesPoolApr(
  stream: FablesStream,
  priceUsd: number,
  activeTvlUsd: number | null | undefined,
): number | null {
  if (!hasStaked(stream) || !activeTvlUsd) return null;
  return core.fablesPoolApr(coreStream(stream, priceUsd), activeTvlUsd) ?? null;
}

/**
 * USD a year of FABLES to `liquidity` staked in the pool while in range, at `priceUsd` a FABLES. `adding`: liquidity
 * not in the pool's staked total yet (a new position). Null without liquidity or the staked liquidity
 */
export function fablesRewardsPerYearUsd(
  stream: FablesStream,
  priceUsd: number,
  liquidity: bigint,
  adding = false,
): number | null {
  if (!hasStaked(stream)) return null;
  return core.fablesRewardsPerYear(coreStream(stream, priceUsd), liquidity.toString(), adding) ?? null;
}

/**
 * A Fables pool's FABLES APR for liquidity staked at full range (0.07 = 7%), at `priceUsd` a FABLES: what its stakers
 * are paid a year (`fablesRewardsPerYearUsd`, for all the staked liquidity) over what that liquidity is worth at full
 * range. A range's FABLES APR is this times its `concentration` (`rangeApr`), so it compares with the pool's fee APR
 * for the same range. Null without the staked liquidity or a price
 */
export function fablesFullRangeApr(stream: FablesStream, priceUsd: number, price: LiquidityPrice): number | null {
  if (!hasStaked(stream)) return null;
  const perYearUsd = fablesRewardsPerYearUsd(stream, priceUsd, stream.staked);
  return perYearUsd === null ? null : fullRangeRewardsApr(perYearUsd, stream.staked, price);
}
