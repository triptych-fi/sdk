import type { Address } from "viem";
import { TriptychError } from "../../errors";
import { nearestUsableTick, priceToTick } from "../../flows";
import { sameToken } from "../../router";
import type { RangeInput } from "./types";

export const sorted = (a: Address, b: Address): [Address, Address] =>
  a.toLowerCase() < b.toLowerCase() ? [a, b] : [b, a];
export const big = (value: string | undefined) => (value === undefined ? undefined : BigInt(value));

export function ticksOf(
  range: RangeInput,
  token0: Address,
  token1: Address,
  decimals0: number,
  decimals1: number,
  spacing: number,
) {
  if ("tickLower" in range) {
    if (range.tickLower % spacing !== 0 || range.tickUpper % spacing !== 0) {
      throw new TriptychError("INVALID_RANGE", `Ticks must be multiples of the pool's tick spacing (${spacing})`, {
        ...range,
        tickSpacing: spacing,
      });
    }
    return { tickLower: range.tickLower, tickUpper: range.tickUpper, quote: token1 };
  }
  const quote = range.quote ?? token1;
  if (!sameToken(quote, token0) && !sameToken(quote, token1))
    throw new TriptychError("INVALID_INPUT", "A range is quoted in one of the pair's tokens", { quote });
  if (
    !Number.isFinite(range.lowerPrice) ||
    !Number.isFinite(range.upperPrice) ||
    !(range.lowerPrice > 0) ||
    !(range.upperPrice > range.lowerPrice)
  ) {
    throw new TriptychError("INVALID_RANGE", "A range needs 0 < lowerPrice < upperPrice", {
      lowerPrice: range.lowerPrice,
      upperPrice: range.upperPrice,
    });
  }
  // Quoted in token0, the prices are token0 per token1: the pool's price inverted, so the ends swap
  const [low, high] = sameToken(quote, token1)
    ? [range.lowerPrice, range.upperPrice]
    : [1 / range.upperPrice, 1 / range.lowerPrice];
  return {
    tickLower: nearestUsableTick(priceToTick(low, decimals0, decimals1), spacing),
    tickUpper: nearestUsableTick(priceToTick(high, decimals0, decimals1), spacing),
    quote,
  };
}
