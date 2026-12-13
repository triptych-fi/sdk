import * as core from "@triptych-fi/sdk-core";

/** A range by its ends, as sqrt prices (Q96) */
export interface SqrtRange {
  sqrtPaX96: bigint;
  sqrtPbX96: bigint;
}

const sqrtRange = (r: SqrtRange) => ({ sqrtPaX96: r.sqrtPaX96.toString(), sqrtPbX96: r.sqrtPbX96.toString() });

/** The tokens `liquidity` in the range holds at a price, rounded down (the core's, as the contracts compute it) */
export function amountsForLiquidity(
  r: SqrtRange,
  sqrtPriceX96: bigint,
  liquidity: bigint,
): { amount0: bigint; amount1: bigint } {
  const { amount0, amount1 } = core.amountsForLiquidity(
    { ...sqrtRange(r), liquidity: liquidity.toString() },
    sqrtPriceX96.toString(),
  );
  return { amount0: BigInt(amount0), amount1: BigInt(amount1) };
}

/** The most liquidity the amounts add in the range at a price, rounded down (the core's, as the contracts compute it) */
export function liquidityForAmounts(r: SqrtRange, sqrtPriceX96: bigint, amount0: bigint, amount1: bigint): bigint {
  return BigInt(
    core.liquidityForAmounts(sqrtRange(r), sqrtPriceX96.toString(), amount0.toString(), amount1.toString()),
  );
}

type Amounts = { amount0: bigint; amount1: bigint };
const amounts = (a: { amount0: string; amount1: string }): Amounts => ({
  amount0: BigInt(a.amount0),
  amount1: BigInt(a.amount1),
});
const band = (r: SqrtRange, sqrtPriceX96: bigint, slippageBps: bigint) => ({
  ...sqrtRange(r),
  sqrtPriceX96: sqrtPriceX96.toString(),
  slippageBps: slippageBps.toString(),
});

/** The least of each token a deposit of up to `amount0` and `amount1` takes anywhere in the slippage band (the core's) */
export function depositMinimums(
  r: SqrtRange,
  sqrtPriceX96: bigint,
  amount0: bigint,
  amount1: bigint,
  slippageBps: bigint,
): { min0: bigint; min1: bigint } {
  const min = amounts(
    core.depositMinimums({
      ...band(r, sqrtPriceX96, slippageBps),
      amount0: amount0.toString(),
      amount1: amount1.toString(),
    }),
  );
  return { min0: min.amount0, min1: min.amount1 };
}

/** The most of each token minting `liquidity` takes anywhere in the slippage band, plus one wei (the core's) */
export function depositMaximums(
  r: SqrtRange,
  sqrtPriceX96: bigint,
  liquidity: bigint,
  slippageBps: bigint,
): { max0: bigint; max1: bigint } {
  const max = amounts(core.depositMaximums({ ...band(r, sqrtPriceX96, slippageBps), liquidity: liquidity.toString() }));
  return { max0: max.amount0, max1: max.amount1 };
}

/** What redeeming `liquidity` pays out at the low and the high end of the slippage band (the core's) */
export function withdrawEnds(r: SqrtRange, sqrtPriceX96: bigint, liquidity: bigint, slippageBps: bigint): Amounts[] {
  const { low, high } = core.withdrawEnds({ ...band(r, sqrtPriceX96, slippageBps), liquidity: liquidity.toString() });
  return [amounts(low), amounts(high)];
}

/** The least of each token redeeming `liquidity` pays anywhere in the slippage band (the core's) */
export function withdrawMinimums(
  r: SqrtRange,
  sqrtPriceX96: bigint,
  liquidity: bigint,
  slippageBps: bigint,
): { min0: bigint; min1: bigint } {
  const min = amounts(
    core.withdrawMinimums({ ...band(r, sqrtPriceX96, slippageBps), liquidity: liquidity.toString() }),
  );
  return { min0: min.amount0, min1: min.amount1 };
}

/** token1 per token0 (e.g. USDG per ETH) at a tick. For display */
export function tickToPrice(tick: number, decimals0: number, decimals1: number): number {
  return core.tickToPrice(tick, decimals0, decimals1);
}

/** token1 per token0 at an exact sqrt price; show prices from this, not from ticks (a tick floors the price) */
export function sqrtPriceToPrice(sqrtPriceX96: bigint, decimals0: number, decimals1: number): number {
  return core.sqrtPriceToPrice(sqrtPriceX96.toString(), decimals0, decimals1);
}

/** A sqrt price as a raw number: token1 base units per token0 base unit, square-rooted (for liquidity charts) */
export function rawSqrtPrice(sqrtPriceX96: bigint): number {
  return core.rawSqrtPrice(sqrtPriceX96.toString());
}

/**
 * The sqrt price (X96) at a pool price (token1 per token0, whole tokens), rounded down. For display and approximate
 * inputs (an indexer's float price), not for exact amounts; throws for a negative or non-finite price
 */
export function sqrtPriceX96AtPrice(price: number, decimals0: number, decimals1: number): bigint {
  return BigInt(core.sqrtPriceX96AtPrice(price, decimals0, decimals1));
}

/** The tick whose price is nearest `price` (token1 per token0, human units); align it to the pool's spacing before use */
export function priceToTick(price: number, decimals0: number, decimals1: number): number {
  return core.priceToTick(price, decimals0, decimals1);
}

/** `tick` moved down or up to the pool's tick spacing, kept inside the ticks a pool allows */
export function alignTick(tick: number, spacing: number, direction: "down" | "up"): number {
  return core.alignTick(tick, spacing, direction);
}

/** The multiple of the pool's tick spacing nearest `tick`, kept inside the ticks a pool allows */
export function nearestUsableTick(tick: number, spacing: number): number {
  return core.nearestUsableTick(tick, spacing);
}

/** The pool price as a fractional tick: where inside its tick the price sits, which `tickAtSqrtPrice` rounds down */
export function exactTickAtSqrtPrice(sqrtPriceX96: bigint): number {
  return core.exactTickAtSqrtPrice(sqrtPriceX96.toString());
}

/** The widest range a pool with this tick spacing allows */
export function fullRange(spacing: number): { tickLower: number; tickUpper: number } {
  return core.fullRange(spacing);
}

/** Whether a range is the widest a pool with this tick spacing allows (`fullRange`), or reaches past it */
export function isFullRange(range: { tickLower: number; tickUpper: number }, spacing: number): boolean {
  return core.isFullRange(range.tickLower, range.tickUpper, spacing);
}

/**
 * Whether the pool price is inside a range, as the pool counts it: from the range's lower end up to, and not including,
 * its upper end. There the position's liquidity is active and earns fees. All three are sqrt prices (Q96); the ends
 * come in either order
 */
export function inRange(sqrtPriceX96: bigint, sqrtPaX96: bigint, sqrtPbX96: bigint): boolean {
  return core.inRange(sqrtPriceX96.toString(), sqrtPaX96.toString(), sqrtPbX96.toString());
}

/** The tick a sqrt price (Q96) sits in, exactly as the contracts compute it (rounded down) */
export function tickAtSqrtPrice(sqrtPriceX96: bigint): number {
  return core.tickAtSqrtPrice(sqrtPriceX96.toString());
}

/** Without a swap, the amount of the other token that fits `amount` of `from` in the range at the pool price (0 out of range) */
export function pairedAmount(
  range: { tickLower: number; tickUpper: number },
  poolSqrtPriceX96: bigint,
  from: 0 | 1,
  amount: bigint,
): bigint {
  return BigInt(
    core.pairedAmount({
      range: { tickLower: range.tickLower, tickUpper: range.tickUpper },
      poolSqrtPriceX96: poolSqrtPriceX96.toString(),
      from: from === 0 ? "token0" : "token1",
      amount: amount.toString(),
    }),
  );
}

/** Which tokens a range takes at the pool's tick: only token0 above the price, only token1 below it, both in range */
export function acceptedTokens(
  range: { tickLower: number; tickUpper: number },
  poolTick: number,
): { token0: boolean; token1: boolean } {
  return core.acceptedTokens({ tickLower: range.tickLower, tickUpper: range.tickUpper }, poolTick);
}

const MAX_SQRT_CACHE = 512;
const sqrtCache = new Map<number, bigint>();
/** The sqrt price (Q96) at a tick, exactly as the contracts compute it */
export function sqrtAt(tick: number): bigint {
  let sqrt = sqrtCache.get(tick);
  if (sqrt === undefined) {
    if (sqrtCache.size >= MAX_SQRT_CACHE) {
      const oldest = sqrtCache.keys().next().value;
      if (oldest !== undefined) sqrtCache.delete(oldest);
    }
    sqrt = BigInt(core.sqrtPriceAtTick(tick));
    sqrtCache.set(tick, sqrt);
  }
  return sqrt;
}
