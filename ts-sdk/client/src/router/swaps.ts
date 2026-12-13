import * as core from "@triptych-fi/sdk-core";
import type { Address, Hex } from "viem";

/** The least a swap quoted at `amount` may pay within `slippageBps`: `amount · (1 - s)`, rounded down */
export const minOut = (amount: bigint, slippageBps: bigint | number): bigint =>
  BigInt(core.minOut(amount.toString(), slippageBps.toString()));

/**
 * The quote a minimum was written from within `slippageBps`: `minOut / (1 - s)`, rounded down. A firm quote can come
 * in under an indicative one; this reads it back from the minimum a quote API returns
 */
export const quoteForMin = (min: bigint, slippageBps: bigint | number): bigint =>
  BigInt(core.quoteForMin(min.toString(), slippageBps.toString()));

/** What to pay for `wanted` at a quote's rate (`amountIn` for `amountOut`), rounded up; 0 for a quote paying nothing */
export const inputForOutput = (wanted: bigint, amountIn: bigint, amountOut: bigint): bigint =>
  BigInt(core.inputForOutput(wanted.toString(), amountIn.toString(), amountOut.toString()));

/** What a plan builder needs from its caller: the tolerance behind every minimum it sets, and how its swaps are routed */
export interface PlanContext {
  /** Slippage tolerance in basis points: every minimum the plan sets allows the price this much either way */
  slippageBps: bigint;
  /** The wrapped native token: the wallet pays amounts of it as ETH sent with the call. Absent, it is pulled like any token */
  native?: Address;
  /** The default pool's fee, for sizing a swap before it is quoted */
  swapFeeWad: bigint;
  /** The default pool, as a route either way */
  route: (tokenIn: Address, tokenOut: Address) => Hex;
  /** A quote for each of the plan's swaps, by `swapKey`: its route replaces the default pool, its output sets the minimum */
  quotes?: ReadonlyMap<string, SwapQuote>;
  /** While a plan is built for quoting: every swap it makes, by exact input */
  wanted?: SwapRequest[];
}

/** A swap a plan makes */
export interface SwapRequest {
  tokenIn: Address;
  tokenOut: Address;
  amountIn: bigint;
  /** The router sells exactly amountIn with a minimum output (not ALL), so 0x may fill it */
  exact?: boolean;
}

/** A quote for one swap: the route to take and what it pays */
export interface SwapQuote {
  route: Hex;
  amountOut: bigint;
  /** The gas the swap is estimated to use, when its quoter gives one: how a pool and an aggregator are weighed */
  gasUnits?: bigint;
}

/** Quotes one swap, or null to leave it on the default pool: plug in an aggregator here */
export type QuoteSwap = (swap: SwapRequest) => Promise<SwapQuote | null>;

/** The key a swap's quote is stored under in `PlanContext.quotes` */
export const swapKey = (s: SwapRequest) => `${s.tokenIn}:${s.tokenOut}:${s.amountIn}`.toLowerCase();

/** The route a plan's swap takes: its quote's when there is one, else the default pool's. Records the swap in `wanted` */
export function routeFor(context: Pick<PlanContext, "route" | "quotes" | "wanted">, swap: SwapRequest): Hex {
  context.wanted?.push(swap);
  return context.quotes?.get(swapKey(swap))?.route ?? context.route(swap.tokenIn, swap.tokenOut);
}

/** What the context's quote for `swap` pays, when it has one */
export const quotedOut = (context: Pick<PlanContext, "quotes">, swap: SwapRequest): bigint | undefined =>
  context.quotes?.get(swapKey(swap))?.amountOut;

/** Whether two addresses are the same token, whatever their letter case; false when `b` is absent */
export const sameToken = (a: Address, b: Address | undefined): boolean =>
  b !== undefined && a.toLowerCase() === b.toLowerCase();

/** Smaller of two `bigint` values (`Math.min` only accepts `number`) */
export function minBigInt(a: bigint, b: bigint): bigint {
  if (a < b) return a;
  return b;
}

/** Larger of two `bigint` values (`Math.max` only accepts `number`) */
export function maxBigInt(a: bigint, b: bigint): bigint {
  if (a > b) return a;
  return b;
}
