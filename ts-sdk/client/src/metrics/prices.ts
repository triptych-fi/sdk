import * as core from "@triptych-fi/sdk-core";

function poolPrices(
  sqrtPriceX96: bigint,
  known: "token0" | "token1",
  knownPriceWad: bigint,
  decimals0: number,
  decimals1: number,
) {
  const prices = core.poolPrices({
    poolSqrtPriceX96: sqrtPriceX96.toString(),
    known,
    knownPriceWad: knownPriceWad.toString(),
    decimals0,
    decimals1,
  });
  return { price0Wad: BigInt(prices.price0Wad), price1Wad: BigInt(prices.price1Wad) };
}

/** token0's USD price (WAD) a pool price implies from token1's: token1's price times token1 per token0, rounded down */
export function poolPrice0Usd(sqrtPriceX96: bigint, price1Wad: bigint, decimals0: number, decimals1: number): bigint {
  return poolPrices(sqrtPriceX96, "token1", price1Wad, decimals0, decimals1).price0Wad;
}

/** token1's USD price (WAD) a pool price implies from token0's, rounded down; 0 at a zero pool price */
export function poolPrice1Usd(sqrtPriceX96: bigint, price0Wad: bigint, decimals0: number, decimals1: number): bigint {
  return poolPrices(sqrtPriceX96, "token0", price0Wad, decimals0, decimals1).price1Wad;
}

/** USD value (WAD) of `amount` of a token with `decimals` at its USD price (WAD), rounded down */
export const usdValue = (amount: bigint, decimals: number, priceWad: bigint): bigint =>
  BigInt(core.usdValue(amount.toString(), decimals, priceWad.toString()));

/** The amount of a token with `decimals` worth `usdWad` at its USD price (WAD), rounded down; 0 at a zero price */
export const amountForUsd = (usdWad: bigint, decimals: number, priceWad: bigint): bigint =>
  BigInt(core.amountForUsd(usdWad.toString(), decimals, priceWad.toString()));
