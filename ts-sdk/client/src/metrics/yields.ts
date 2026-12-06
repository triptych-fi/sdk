import * as core from "@triptych/sdk-core";

/** Size over margin (WAD, 1e18 = 1x), rounded down; 0 without margin (equity at or under 0) */
export const leverageWad = (sizeUsdWad: bigint, equityUsdWad: bigint): bigint =>
  BigInt(core.leverageWad(sizeUsdWad.toString(), equityUsdWad.toString()));

/** The value-weighted average of yearly rates (WAD), rounded down; 0 without value */
export const averageApr = (rates: readonly { valueUsdWad: bigint; aprWad: bigint }[]): bigint =>
  BigInt(
    core.averageApr({
      rates: rates.map((r) => ({ valueUsdWad: r.valueUsdWad.toString(), aprWad: r.aprWad.toString() })),
    }),
  );

/** What `amount` earns in a year at `aprWad`, rounded down */
export const yearly = (amount: bigint, aprWad: bigint): bigint =>
  BigInt(core.yearly(amount.toString(), aprWad.toString()));

/** `part` of `total` (WAD, 1e18 = all), rounded down; 0 of nothing */
export const shareWad = (part: bigint, total: bigint): bigint =>
  BigInt(core.shareWad(part.toString(), total.toString()));

/** A market's interest over a year at today's borrows and rate, in its asset, split between reserves and lenders */
export function marketFlows(market: { borrowAssets: bigint; borrowAprWad: bigint; reserveFactorWad: bigint }): {
  interest: bigint;
  reserves: bigint;
  lenders: bigint;
} {
  const f = core.marketFlows({
    borrowAssets: market.borrowAssets.toString(),
    borrowAprWad: market.borrowAprWad.toString(),
    reserveFactorWad: market.reserveFactorWad.toString(),
  });
  return { interest: BigInt(f.interest), reserves: BigInt(f.reserves), lenders: BigInt(f.lenders) };
}

/**
 * A pool's swap fees over a year (USD): those seen over `windowSeconds` (a day's worth) scaled to a year, times
 * `keep`, what liquidity providers keep of them (1 on Uniswap)
 */
export const feesPerYear = (fees24hUsd: number, windowSeconds: number, keep = 1): number =>
  core.feesPerYear(fees24hUsd, windowSeconds, keep);

/**
 * What a Triptych holder keeps of swap fees or rewards: the DEX's share for liquidity providers (`keep`, 1 on Uniswap)
 * less the protocol's cut (`cutWad`, 1e18 = 100%; `client.feeCutWad()`). Pass it as `feesPerYear`'s `keep`
 */
export const holderKeep = (keep: number, cutWad: bigint): number => core.holderKeep(keep, cutWad.toString());

/**
 * What a holder is paid of `amount` of fees or rewards owed: the protocol's cut taken, rounded down as the adapter
 * pays it. `feesOwed` and `rewardsOwed` already are; this is for fees counted off-chain since the last read
 */
export const afterCut = (amount: bigint, cutWad: bigint): bigint =>
  BigInt(core.afterCut(amount.toString(), cutWad.toString()));

/** What a new range earns in fees a year over its size: its share of the pool's fees once added; null without size */
export const rangeFeeApr = (
  feesPerYearUsd: number,
  liquidity: bigint,
  poolLiquidity: bigint,
  sizeUsd: number,
): number | null => core.rangeFeeApr(feesPerYearUsd, liquidity.toString(), poolLiquidity.toString(), sizeUsd) ?? null;

/** A position's range and where the pool's price is */
export interface RangeState {
  /** The pool price now */
  sqrtPriceX96: bigint;
  sqrtPaX96: bigint;
  sqrtPbX96: bigint;
  /** The pool's active liquidity, the position's own included */
  poolLiquidity: bigint;
  /** Staked in a gauge: earns rewards, not swap fees */
  staked: boolean;
}

/** A position's yearly rates: `net` on its margin, `fees` and `rewards` on its size, `borrow` its debt's */
export interface PositionApr {
  net: number;
  fees: number;
  /** Null while the rewards can't be priced */
  rewards: number | null;
  borrow: number;
}

/**
 * A position's yearly rates: its share of the pool's yearly fees while in range (none staked), its rewards a year in
 * range (`rewardsPerYearUsd`, null while unpriced), less interest; null without size or margin
 */
export function positionApr(
  position: { sizeUsdWad: bigint; equityUsdWad: bigint; debtUsdWad: bigint; borrowAprWad: bigint; liquidity: bigint },
  range: RangeState,
  feesPerYearUsd: number,
  rewardsPerYearUsd: number | null,
): PositionApr | null {
  const apr = core.positionApr({
    sizeUsdWad: position.sizeUsdWad.toString(),
    equityUsdWad: position.equityUsdWad.toString(),
    debtUsdWad: position.debtUsdWad.toString(),
    borrowAprWad: position.borrowAprWad.toString(),
    liquidity: position.liquidity.toString(),
    poolLiquidity: range.poolLiquidity.toString(),
    sqrtPriceX96: range.sqrtPriceX96.toString(),
    sqrtPaX96: range.sqrtPaX96.toString(),
    sqrtPbX96: range.sqrtPbX96.toString(),
    staked: range.staked,
    feesPerYearUsd,
    rewardsPerYearUsd: rewardsPerYearUsd ?? undefined,
  });
  return apr ? { ...apr, rewards: apr.rewards ?? null } : null;
}

/**
 * A position's net yearly rate after an edit to `after` (its liquidity `liquidityNow` before it): fees on its new
 * share of the pool, rewards (`rewardsPerYearUsd` for the new liquidity, null counted as 0), less interest at
 * `borrowAprWad`, over the new margin; null without margin
 */
export function editApr(
  after: { liquidity: bigint; debtUsdWad: bigint; marginUsdWad: bigint },
  liquidityNow: bigint,
  range: RangeState,
  borrowAprWad: bigint,
  feesPerYearUsd: number,
  rewardsPerYearUsd: number | null,
): number | null {
  return (
    core.editApr({
      marginUsdWad: after.marginUsdWad.toString(),
      debtUsdWad: after.debtUsdWad.toString(),
      liquidity: after.liquidity.toString(),
      liquidityNow: liquidityNow.toString(),
      poolLiquidity: range.poolLiquidity.toString(),
      sqrtPriceX96: range.sqrtPriceX96.toString(),
      sqrtPaX96: range.sqrtPaX96.toString(),
      sqrtPbX96: range.sqrtPbX96.toString(),
      staked: range.staked,
      feesPerYearUsd,
      rewardsPerYearUsd: rewardsPerYearUsd ?? undefined,
      borrowAprWad: borrowAprWad.toString(),
    }) ?? null
  );
}

/** A new position, to project: its range's fee APR and its size, margin and debt (USD, WAD) */
export interface OpenProjection {
  feeApr: number;
  sizeUsdWad: bigint;
  marginUsdWad: bigint;
  debtUsdWad: bigint;
  /** The debt's average yearly rate */
  borrowAprWad: bigint;
  /** The opening fee on what is borrowed */
  borrowFeeWad: bigint;
}

/** What a new position would earn and pay (USD): a day's fees and interest, over `days`, the opening fee and the ROI */
export interface OpenEarnings {
  feesPerDay: number;
  interestPerDay: number;
  netPerDay: number;
  fees: number;
  interest: number;
  openingFee: number;
  /** Fees less interest and the opening fee */
  net: number;
  /** `net` over the margin */
  roi: number;
}

/** A new position's projected earnings over `days`; null without margin */
export function openEarnings(position: OpenProjection, days: number): OpenEarnings | null {
  return (
    core.openEarnings({
      feeApr: position.feeApr,
      sizeUsdWad: position.sizeUsdWad.toString(),
      marginUsdWad: position.marginUsdWad.toString(),
      debtUsdWad: position.debtUsdWad.toString(),
      borrowAprWad: position.borrowAprWad.toString(),
      borrowFeeWad: position.borrowFeeWad.toString(),
      days,
    }) ?? null
  );
}

/** A new position's net yearly rate on its margin: fees at `feeApr` on its size less interest on its debt */
export function openNetApr(position: Omit<OpenProjection, "borrowFeeWad">): number | null {
  return (
    core.openNetApr({
      feeApr: position.feeApr,
      sizeUsdWad: position.sizeUsdWad.toString(),
      debtUsdWad: position.debtUsdWad.toString(),
      borrowAprWad: position.borrowAprWad.toString(),
      marginUsdWad: position.marginUsdWad.toString(),
    }) ?? null
  );
}

/**
 * A lender's interest to date, in asset units: what the indexer booked, plus its indexed shares' gain from the booked
 * rate (assets per 1e36 shares) to the live one; without `live` the booked total. Negative after bad debt
 */
export function lenderEarned(
  booked: { earnedAssets: bigint; shares: bigint; lastRate: bigint },
  live?: { assets: bigint; shares: bigint },
): bigint {
  return BigInt(
    core.lenderEarned({
      earnedAssets: booked.earnedAssets.toString(),
      shares: booked.shares.toString(),
      lastRate: booked.lastRate.toString(),
      liveAssets: (live?.assets ?? 0n).toString(),
      liveShares: (live?.shares ?? 0n).toString(),
    }),
  );
}
