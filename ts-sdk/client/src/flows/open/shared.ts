import type * as core from "@triptych-fi/sdk-core";
import { TriptychError } from "../../errors";
import type { PlanContext } from "../../router";
import { sqrtAt } from "../range";
import type { OpenBorrow, OpenInputs } from "./inputs";

export const perToken = (amount0: bigint, amount1: bigint): core.PerToken<string> => ({
  token0: amount0.toString(),
  token1: amount1.toString(),
});

export const fromPerToken = (amounts: core.PerToken<string>) => ({
  debt0: BigInt(amounts.token0),
  debt1: BigInt(amounts.token1),
});

/** The range and the pair's oracle prices, as the core reads them */
export function pricedRange(
  i: Pick<OpenInputs, "tickLower" | "tickUpper" | "pairView" | "decimals0" | "decimals1">,
): core.PricedRange {
  return {
    sqrtPaX96: sqrtAt(i.tickLower).toString(),
    sqrtPbX96: sqrtAt(i.tickUpper).toString(),
    prices: {
      token0: { priceWad: i.pairView.price0Wad.toString(), decimals: i.decimals0 },
      token1: { priceWad: i.pairView.price1Wad.toString(), decimals: i.decimals1 },
    },
  };
}

/** A borrow choice as the core reads it: a mix's share in basis points with six decimals */
export function borrowSplit(borrow: OpenBorrow): core.BorrowSplit {
  if (typeof borrow !== "object") return borrow;
  if (!Number.isFinite(borrow.token0Bps) || borrow.token0Bps < 0 || borrow.token0Bps > 10_000)
    throw new TriptychError("INVALID_INPUT", "token0Bps must be between 0 and 10,000", { token0Bps: borrow.token0Bps });
  return { mix: { token0Share: BigInt(Math.round(borrow.token0Bps * 1e6)).toString() } };
}

/** Everything the core sizes an open from */
export function openSizing(i: OpenInputs, context: PlanContext & { poolSqrtPriceX96: bigint }): core.OpenSizing {
  return {
    range: pricedRange(i),
    margin: perToken(i.margin0, i.margin1),
    leverageWad: i.leverageWad.toString(),
    borrow: borrowSplit(i.borrow),
    swap: i.swap,
    poolSqrtPriceX96: context.poolSqrtPriceX96.toString(),
    swapFeeWad: context.swapFeeWad.toString(),
    slippageBps: context.slippageBps.toString(),
  };
}
