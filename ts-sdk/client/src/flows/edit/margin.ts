import * as core from "@triptych-fi/sdk-core";
import type { PositionView } from "../../client";
import type { PlanContext } from "../../router";
import { ALL, RouterPlan } from "../../router";
import { addSwap, fundMargin, minimumsAfterSwap, rangeSwap, withQuote } from "../open";
import { type EditContext, rangeOf, redeemable } from "./shared";

/** The plan that adds margin to a position, swapped into its range's ratio when `swap`, and the ETH to send with it */
export function addMarginPlan(
  p: PositionView,
  margin0: bigint,
  margin1: bigint,
  swap: boolean,
  context: PlanContext & { poolSqrtPriceX96: bigint },
): { plan: RouterPlan; value: bigint } {
  const plan = new RouterPlan();
  const value = fundMargin(plan, p.token0, p.token1, margin0, margin1, context.native);
  const s = withQuote(
    swap
      ? rangeSwap(rangeOf(p), margin0, margin1, context.poolSqrtPriceX96, context.swapFeeWad, context.slippageBps)
      : null,
    context,
  );
  if (s) addSwap(plan, s, context);
  const min = minimumsAfterSwap(
    rangeOf(p),
    context.poolSqrtPriceX96,
    p.token0,
    margin0,
    margin1,
    s,
    context.slippageBps,
  );
  plan.increase(p.id, ALL, ALL, min.min0, min.min1);
  return { plan, value };
}

/** The plan that redeems `fractionWad` of a position to its owner */
export function removeMarginPlan(p: PositionView, fractionWad: bigint, slippageBps: bigint): RouterPlan {
  const out = core.redeemShare({
    position: redeemable(p),
    fractionWad: fractionWad.toString(),
    slippageBps: slippageBps.toString(),
  });
  return new RouterPlan().redeem(p.id, out.all ? ALL : BigInt(out.units), BigInt(out.min0), BigInt(out.min1));
}

/** Tokens a redemption of `fractionWad` of the liquidity returns, at the pool price (what the pool pays out) */
export function redeemedAmounts(c: EditContext, fractionWad: bigint): { amount0: bigint; amount1: bigint } {
  const out = core.redeemedAmounts({
    position: redeemable(c.position),
    fractionWad: fractionWad.toString(),
    slippageBps: "0",
  });
  return { amount0: BigInt(out.token0), amount1: BigInt(out.token1) };
}
