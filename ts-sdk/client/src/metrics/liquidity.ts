import * as core from "@triptych-fi/sdk-core";
import type { LiquidityCurve } from "../indexer";

/** One bucket of ticks and what it holds at the price now (whole tokens) */
export interface LiquidityBar {
  tickLower: number;
  tickUpper: number;
  /** Its average liquidity */
  liquidity: number;
  amount0: number;
  amount1: number;
  /** The price is in it */
  active: boolean;
}

/** A point of a swap's walk from the price now: the tick reached and the tokens that changed hands (whole, positive) */
export interface DepthPoint {
  tick: number;
  amount0: number;
  amount1: number;
}

const flat = new WeakMap<LiquidityCurve, Float64Array>();
const sqrts = new WeakMap<LiquidityCurve, Float64Array>();

/** A curve's segments as `[lower, upper, liquidity, …]`, once per curve */
function segmentsOf(curve: LiquidityCurve): Float64Array {
  let segments = flat.get(curve);
  if (!segments) {
    segments = Float64Array.from(curve.segments.flatMap(([a, b, l]) => [a, b, Number(l)]));
    flat.set(curve, segments);
  }
  return segments;
}

/** The pool's liquidity in buckets of `bucket` ticks from `fromTick` to `toTick` (at most 4,000), each with what it holds at `tick` */
export function liquidityBars(
  curve: LiquidityCurve,
  tick: number,
  bucket: number,
  fromTick: number,
  toTick: number,
  decimals0: number,
  decimals1: number,
): LiquidityBar[] {
  const v = core.liquidityBars(segmentsOf(curve), tick, bucket, fromTick, toTick, decimals0, decimals1);
  const bars: LiquidityBar[] = [];
  for (let k = 0; k + 5 < v.length; k += 6) {
    bars.push({
      tickLower: v[k] ?? 0,
      tickUpper: v[k + 1] ?? 0,
      liquidity: v[k + 2] ?? 0,
      amount0: v[k + 3] ?? 0,
      amount1: v[k + 4] ?? 0,
      active: v[k + 5] === 1,
    });
  }
  return bars;
}

/**
 * The tokens a swap moving the price `maxTicks` up or down from `tickNow` (raw sqrt price `sqrtNow`) trades, every
 * `resolution` ticks
 */
export function depthWalk(
  curve: LiquidityCurve,
  sqrtNow: number,
  tickNow: number,
  direction: "up" | "down",
  maxTicks: number,
  resolution: number,
  decimals0: number,
  decimals1: number,
): DepthPoint[] {
  const walk = { sqrtNow, tickNow, up: direction === "up", maxTicks, resolution, decimals0, decimals1 };
  const v = core.depthWalk(segmentsOf(curve), walk);
  const points: DepthPoint[] = [];
  for (let k = 0; k + 2 < v.length; k += 3)
    points.push({ tick: v[k] ?? 0, amount0: v[k + 1] ?? 0, amount1: v[k + 2] ?? 0 });
  return points;
}

/** A curve's segments with their ticks as raw sqrt prices, worked out once per curve */
function sqrtsOf(curve: LiquidityCurve): Float64Array {
  let segments = sqrts.get(curve);
  if (!segments) {
    segments = core.segmentSqrts(segmentsOf(curve));
    sqrts.set(curve, segments);
  }
  return segments;
}

/**
 * What the pool holds between consecutive raw sqrt prices walking out from `sqrtNow` (whole tokens): `edges` ordered
 * away from it (ascending above, descending below). An order book's levels: above the price only token0, below only
 * token1
 */
export function bookAmounts(
  curve: LiquidityCurve,
  sqrtNow: number,
  edges: readonly number[],
  decimals0: number,
  decimals1: number,
): { amount0: number; amount1: number }[] {
  const v = core.bookAmounts(sqrtsOf(curve), sqrtNow, Float64Array.from(edges), decimals0, decimals1);
  return edges.map((_, k) => ({ amount0: v[2 * k] ?? 0, amount1: v[2 * k + 1] ?? 0 }));
}

/** An order book to read out of a pool's liquidity */
export interface Book {
  /** The pool's raw sqrt price now (`rawSqrtPrice`) */
  sqrtNow: number;
  /** The pool's price as the book shows it: token1 per token0 in whole tokens, or its inverse when `flipped` */
  mid: number;
  /** Prices shown as token0 per token1, which makes token1 the book's base token */
  flipped: boolean;
  /** The gap between two price levels, in shown prices */
  step: number;
  /** The pool's swap fee as a share (0.003 is 0.3%) */
  fee: number;
  /** Levels per side */
  levels: number;
  decimals0: number;
  decimals1: number;
}

/** One price level: its price as shown, the base tokens traded since the level before, and since the best price */
export interface BookLevel {
  price: number;
  size: number;
  total: number;
}

/**
 * A pool's liquidity as an order book: asks and bids on multiples of `book.step`, out from the best price. Prices are
 * what a trader gets, fee included (best ask `mid / (1 - fee)`, best bid `mid · (1 - fee)`); sizes are in the base token
 */
export function bookLevels(curve: LiquidityCurve, book: Book): { asks: BookLevel[]; bids: BookLevel[] } {
  const segments = sqrtsOf(curve);
  const side = (ask: boolean): BookLevel[] => {
    const v = core.bookLevels(segments, book, ask);
    const levels: BookLevel[] = [];
    for (let k = 0; k + 2 < v.length; k += 3)
      levels.push({ price: v[k] ?? 0, size: v[k + 1] ?? 0, total: v[k + 2] ?? 0 });
    return levels;
  };
  return { asks: side(true), bids: side(false) };
}
