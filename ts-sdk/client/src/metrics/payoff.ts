import * as core from "@triptych-fi/sdk-core";

/** A leveraged position to chart */
export interface PayoffInputs {
  liquidity: bigint;
  /** The range, as sqrt prices (X96) */
  sqrtLowerX96: bigint;
  sqrtUpperX96: bigint;
  decimals0: number;
  decimals1: number;
  /** Debts in token units, the opening fee included */
  debt0: bigint;
  debt1: bigint;
  /** The pool price now, token1 per token0 in whole tokens */
  price: number;
  /** Token1's USD price */
  token1Usd: number;
}

const toCore = (i: PayoffInputs): core.PayoffInputs => ({
  ...i,
  liquidity: i.liquidity.toString(),
  sqrtLowerX96: i.sqrtLowerX96.toString(),
  sqrtUpperX96: i.sqrtUpperX96.toString(),
  debt0: i.debt0.toString(),
  debt1: i.debt1.toString(),
});

/** The position's profit or loss in USD at each pool price in `prices`, from the price now (fees not included) */
export const payoffCurve = (i: PayoffInputs, prices: readonly number[]): number[] =>
  Array.from(core.payoffCurve(toCore(i), Float64Array.from(prices)));

/** At one pool price: the position's profit or loss, and holding what it holds now instead (USD) */
export const payoffAt = (i: PayoffInputs, price: number): { pnl: number; hold: number } =>
  core.payoffAt(toCore(i), price);

/** Net token0 exposure now: what the position holds of it less what it owes, in whole tokens (positive is long) */
export const exposure0 = (i: PayoffInputs): number => core.payoffExposure0(toCore(i));

/**
 * Exposure to token0 as a multiple of the margin: +2 moves like twice the margin held in token0, negative is short.
 * 0 without a margin
 */
export const exposureMultiple = (i: PayoffInputs, marginUsd: number): number =>
  core.exposureMultiple(toCore(i), marginUsd);

/**
 * The share of the debt to borrow in token0 for no exposure to it, from the exposure (`exposure0`) at both ends of the
 * split: with none of the debt in token0, and with all of it. Null when no split gets there
 */
export const neutralShare = (noneInToken0: number, allInToken0: number): number | null =>
  core.neutralShare(noneInToken0, allInToken0) ?? null;

/**
 * The leverage from which a position borrowing only token0 is short it, to one decimal, from its exposure at 1x and at
 * the highest leverage offered (`top`). 1 when not long at 1x; null when still long at `top`
 */
export const neutralLeverage = (atOne: number, atTop: number, top: number): number | null =>
  core.neutralLeverage(atOne, atTop, top) ?? null;

/** What a position earns and pays for being open, over a stretch of time (USD) */
export interface Earnings {
  /** Swap fees (and rewards) earned */
  fees: number;
  /** Interest paid on the debt */
  interest: number;
  /** The fee charged once on what the open borrows */
  openingFee: number;
}

/** A position's carry: what it earns less what it pays for being open, whatever the price does (USD) */
export const payoffCarry = (earnings: Earnings): number =>
  core.payoffCarry({ fees: earnings.fees, interest: earnings.interest, openingFee: earnings.openingFee });

/** A payoff chart's figures at one price (USD) */
export interface PayoffReadout {
  /** Profit or loss there, carry included */
  total: number;
  /** Holding what the position holds now instead */
  hold: number;
  /** Impermanent loss: the position against holding, carry aside (negative is a loss) */
  il: number;
  /** `total` as a share of the margin; null without a margin */
  roi: number | null;
}

/** What a payoff chart shows at `price`, with the position's `carry` (`payoffCarry`) added and its return on `marginUsd` */
export function payoffReadout(i: PayoffInputs, price: number, carry: number, marginUsd: number): PayoffReadout {
  const r = core.payoffReadout(toCore(i), price, carry, marginUsd);
  return { total: r.total, hold: r.hold, il: r.il, roi: r.roi ?? null };
}

/** The range's ends as pool prices (token1 per token0, whole tokens) */
export const payoffRange = (i: PayoffInputs): { lower: number; upper: number } => core.payoffRange(toCore(i));

/** The same position seen from token1: tokens swapped, range and price inverted */
export function flipPayoff(i: PayoffInputs): PayoffInputs {
  const f = core.flipPayoff(toCore(i));
  return {
    ...f,
    liquidity: BigInt(f.liquidity),
    sqrtLowerX96: BigInt(f.sqrtLowerX96),
    sqrtUpperX96: BigInt(f.sqrtUpperX96),
    debt0: BigInt(f.debt0),
    debt1: BigInt(f.debt1),
  };
}

/** One standard deviation of a day's log return (a fraction), from hourly closes; null with under a day of them */
export const typicalDailyMove = (hourlyCloses: readonly number[]): number | null =>
  core.typicalDailyMove(Float64Array.from(hourlyCloses)) ?? null;
