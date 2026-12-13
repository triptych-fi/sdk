import * as core from "@triptych-fi/sdk-core";

/**
 * The share of a swap's value lost between what is paid and what is received, both in USD at market prices (0.01 is 1%).
 * 0 for a swap that receives more than it pays
 */
export const priceImpact = (paidUsd: number, receivedUsd: number): number => core.priceImpact(paidUsd, receivedUsd);

/**
 * A pool's spread as a share of its price: the gap between what a buy pays, `price / (1 - fee)`, and what a sell gets,
 * `price · (1 - fee)`. About twice the fee. `fee` is a share (0.003 is 0.3%)
 */
export const spread = (fee: number): number => core.spread(fee);

/**
 * About what to sell to receive `wanted` of another token, from the two tokens' USD prices alone, with 0.3% on top for
 * fees and price impact. A first guess before any quote: with a quote, use `inputForOutput`
 */
export const inputForOutputAtPrices = (
  wanted: bigint,
  out: { decimals: number; priceUsd: number },
  sold: { decimals: number; priceUsd: number },
): bigint =>
  BigInt(core.inputForOutputAtPrices(wanted.toString(), out.decimals, sold.decimals, out.priceUsd, sold.priceUsd));
