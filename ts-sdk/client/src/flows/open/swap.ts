import * as core from "@triptych-fi/sdk-core";
import type { Address } from "viem";
import { type PlanContext, quotedOut, type RouterPlan, routeFor } from "../../router";
import type { SqrtRange } from "../range";
import { fromCoreSwap, type RangeSwap, toCoreSwap } from "../shared";

/**
 * The swap that turns `amount0` and `amount1` into the ratio the range holds at the pool price, sized by the core
 * with the pool's fee; its minimum output allows `slippageBps`. Null when the amounts already fit
 */
export function rangeSwap(
  range: { sqrtPaX96: bigint; sqrtPbX96: bigint; token0: Address; token1: Address },
  amount0: bigint,
  amount1: bigint,
  poolSqrtPriceX96: bigint,
  swapFeeWad: bigint,
  slippageBps: bigint,
): RangeSwap | null {
  const { swap } = core.rangeSwap({
    sqrtPaX96: range.sqrtPaX96.toString(),
    sqrtPbX96: range.sqrtPbX96.toString(),
    amounts: { token0: amount0.toString(), token1: amount1.toString() },
    poolSqrtPriceX96: poolSqrtPriceX96.toString(),
    swapFeeWad: swapFeeWad.toString(),
    slippageBps: slippageBps.toString(),
  });
  return fromCoreSwap(swap, range);
}

/**
 * Tilts a swap so that what does not fit the range is left in `debtToken`, where the plan's closing repay returns it
 * to the debt: sells 3% less of the debt token, or 3% more of the other (at most `available`). Without it a price
 * move leaves dust in the token the position did not borrow
 */
export function leanTowardDebt(s: RangeSwap, debtToken: Address, available: bigint): RangeSwap {
  const pair = { token0: s.tokenIn, token1: s.tokenOut };
  const leaned = core.leanTowardDebt({
    swap: toCoreSwap(s, pair),
    debt: debtToken.toLowerCase() === s.tokenIn.toLowerCase() ? "token0" : "token1",
    available: available.toString(),
  });
  return { ...s, amountIn: BigInt(leaned.amountIn), minOut: BigInt(leaned.minOut) };
}

/** The mint's minimum amounts for a deposit of `amount0` and `amount1` after swap `s` pays only its minimum output */
export function minimumsAfterSwap(
  range: SqrtRange,
  sqrtPriceX96: bigint,
  token0: Address,
  amount0: bigint,
  amount1: bigint,
  s: RangeSwap | null,
  slippageBps: bigint,
): { min0: bigint; min1: bigint } {
  const min = core.minimumsAfterSwap({
    sqrtPaX96: range.sqrtPaX96.toString(),
    sqrtPbX96: range.sqrtPbX96.toString(),
    sqrtPriceX96: sqrtPriceX96.toString(),
    amounts: { token0: amount0.toString(), token1: amount1.toString() },
    swap: s ? toCoreSwap(s, { token0, token1: s.tokenIn === token0 ? s.tokenOut : s.tokenIn }) : undefined,
    slippageBps: slippageBps.toString(),
  });
  return { min0: BigInt(min.amount0), min1: BigInt(min.amount1) };
}

/** Adds swap `s` to the plan on its route: its quoted route when the context has one, else the default pool */
export function addSwap(plan: RouterPlan, s: RangeSwap, context: PlanContext): void {
  plan.swap(s.tokenIn, s.tokenOut, s.amountIn, s.minOut, routeFor(context, { ...s, exact: s.minOut > 0n }));
}

/** Swap `s` with its minimum output taken from its quote in the context (less slippage), when it has one */
export function withQuote(s: RangeSwap | null, context: PlanContext): RangeSwap | null {
  if (!s) return s;
  const out = quotedOut(context, s);
  return out === undefined ? s : { ...s, minOut: BigInt(core.minOut(out.toString(), context.slippageBps.toString())) };
}
