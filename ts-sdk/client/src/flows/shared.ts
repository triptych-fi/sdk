import type * as core from "@triptych-fi/sdk-core";
import type { Address } from "viem";
import type { MarketView } from "../client";
import { sameToken } from "../router";

/** The swap that brings a deposit to the ratio its range holds */
export interface RangeSwap {
  tokenIn: Address;
  tokenOut: Address;
  amountIn: bigint;
  minOut: bigint;
}

/** A market's price and decimals as the core reads them; undefined without the market */
export const priced = (m: MarketView | undefined): core.Priced | undefined =>
  m && { priceWad: m.priceWad.toString(), decimals: m.decimals };

export const marketOf = (markets: readonly MarketView[], asset: Address): MarketView | undefined =>
  markets.find((m) => sameToken(m.asset, asset));

/** The pair token `asset` is, or undefined for a token outside the pair */
export const sideOf = (pair: { token0: Address; token1: Address }, asset: Address): core.Side | undefined =>
  sameToken(asset, pair.token0) ? "token0" : sameToken(asset, pair.token1) ? "token1" : undefined;

export const tokenOf = (pair: { token0: Address; token1: Address }, side: core.Side): Address =>
  side === "token0" ? pair.token0 : pair.token1;

type Pair = { token0: Address; token1: Address };

export const toCoreSwap = (s: RangeSwap, pair: Pair): core.RangeSwap => ({
  sell: sameToken(s.tokenIn, pair.token0) ? "token0" : "token1",
  amountIn: s.amountIn.toString(),
  minOut: s.minOut.toString(),
});

export function fromCoreSwap(s: core.RangeSwap | undefined, pair: Pair): RangeSwap | null {
  if (!s) return null;
  const tokenIn = tokenOf(pair, s.sell);
  const tokenOut = tokenOf(pair, s.sell === "token0" ? "token1" : "token0");
  return { tokenIn, tokenOut, amountIn: BigInt(s.amountIn), minOut: BigInt(s.minOut) };
}
