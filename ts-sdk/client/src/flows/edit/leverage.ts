import * as core from "@triptych-fi/sdk-core";
import type { Address } from "viem";
import type { MarketView, PositionView } from "../../client";
import { TriptychError } from "../../errors";
import type { PlanContext } from "../../router";
import { ALL, RouterPlan } from "../../router";
import { swapIntoDebts } from "../close";
import { addSwap, type BorrowMode, minimumsAfterSwap, withQuote } from "../open";
import { fromCoreSwap } from "../shared";
import {
  type EditContext,
  type EditState,
  editPosition,
  fromCoreState,
  rangeOf,
  redeemable,
  toCoreState,
} from "./shared";
import { currentState } from "./state";

/** How a position gets to a target leverage: `state` is where it ends, the rest what moves (token units) */
export interface LeverageChange {
  state: EditState;
  /** Up: what is borrowed */
  borrow0: bigint;
  borrow1: bigint;
  /** Down: share of the liquidity redeemed, and what is repaid */
  redeemWad: bigint;
  repay0: bigint;
  repay1: bigint;
}

/**
 * What it takes to bring the position to `targetLeverage` (size over margin, to four decimals). Up: a borrow of the
 * difference, split by `mode` at `splitSqrtPriceX96` (default: the pool price). Down: a redeem of part of the
 * liquidity and a repayment of each debt in proportion. Build the transaction with `leveragePlan`
 */
export function leverageChange(
  c: EditContext,
  targetLeverage: number,
  mode: BorrowMode,
  splitSqrtPriceX96: bigint = c.position.poolSqrtPriceX96,
): LeverageChange {
  if (!Number.isFinite(targetLeverage) || targetLeverage < 1)
    throw new TriptychError("INVALID_INPUT", "Leverage starts at 1 (no debt)", { leverage: targetLeverage });
  return fromCoreChange(
    core.leverageChange({
      position: editPosition(c),
      state: toCoreState(currentState(c)),
      targetLeverageWad: leverageWad(targetLeverage),
      borrow: mode,
      splitSqrtPriceX96: splitSqrtPriceX96.toString(),
    }),
  );
}

/**
 * A leverage decrease that swaps nothing: part of the liquidity is redeemed and each debt repaid with its own token
 * only. It stops at `targetLeverage`, or sooner, where a token the position holds has paid its debt off: `state` is
 * the position there. Out of range that is the whole debt in the token held, and nothing when the debt is all in the
 * other one
 */
export function leverageDownNoSwap(c: EditContext, targetLeverage: number): LeverageChange {
  if (!Number.isFinite(targetLeverage) || targetLeverage < 1)
    throw new TriptychError("INVALID_INPUT", "Leverage starts at 1 (no debt)", { leverage: targetLeverage });
  return fromCoreChange(
    core.leverageDownNoSwap({
      position: editPosition(c),
      state: toCoreState(currentState(c)),
      targetLeverageWad: leverageWad(targetLeverage),
      poolSqrtPriceX96: c.position.poolSqrtPriceX96.toString(),
    }),
  );
}

const leverageWad = (leverage: number): string => (BigInt(Math.round(leverage * 10_000)) * 10n ** 14n).toString();

const fromCoreChange = (change: core.LeverageChange): LeverageChange => ({
  state: fromCoreState(change.state),
  borrow0: BigInt(change.borrow.token0),
  borrow1: BigInt(change.borrow.token1),
  redeemWad: BigInt(change.redeemWad),
  repay0: BigInt(change.repay.token0),
  repay1: BigInt(change.repay.token1),
});

/**
 * The plan that carries out a `leverageChange`: up borrows into the range, down redeems and repays. `noSwap` for a
 * change from `leverageDownNoSwap`: what the redeem pays goes to its own debt, nothing is swapped
 */
export function leveragePlan(
  p: PositionView,
  change: LeverageChange,
  markets: readonly MarketView[],
  context: PlanContext & { poolSqrtPriceX96: bigint },
  noSwap = false,
): RouterPlan {
  const plan = new RouterPlan();
  if (change.borrow0 > 0n || change.borrow1 > 0n) {
    if (change.borrow0 > 0n) plan.borrow(p.id, p.token0, change.borrow0);
    if (change.borrow1 > 0n) plan.borrow(p.id, p.token1, change.borrow1);
    const { swap: sized } = core.leverageUpSwap({
      sqrtPaX96: p.sqrtPaX96.toString(),
      sqrtPbX96: p.sqrtPbX96.toString(),
      borrow: { token0: change.borrow0.toString(), token1: change.borrow1.toString() },
      poolSqrtPriceX96: context.poolSqrtPriceX96.toString(),
      swapFeeWad: context.swapFeeWad.toString(),
      slippageBps: context.slippageBps.toString(),
    });
    const swap = withQuote(fromCoreSwap(sized, p), context);
    if (swap) addSwap(plan, swap, context);
    const min = minimumsAfterSwap(
      rangeOf(p),
      context.poolSqrtPriceX96,
      p.token0,
      change.borrow0,
      change.borrow1,
      swap,
      context.slippageBps,
    );
    return plan.increase(p.id, ALL, ALL, min.min0, min.min1).repay(p.id, p.token0, ALL).repay(p.id, p.token1, ALL);
  }
  if (change.redeemWad === 0n) return plan;
  const out = core.redeemShare({
    position: redeemable(p),
    fractionWad: change.redeemWad.toString(),
    slippageBps: context.slippageBps.toString(),
  });
  const [min0, min1] = [BigInt(out.min0), BigInt(out.min1)];
  plan.redeem(p.id, BigInt(out.units), min0, min1);
  // A narrow range's payout moves several times faster than the price: swap only what the redeem surely pays
  const held = new Map<Address, bigint>([
    [p.token0, min0],
    [p.token1, min1],
  ]);
  const repays = [
    { asset: p.token0, assets: change.repay0 },
    { asset: p.token1, assets: change.repay1 },
  ];
  if (!noSwap) swapIntoDebts(plan, held, repays, p, markets, context);
  for (const r of repays) if (r.assets > 0n) plan.repay(p.id, r.asset, ALL);
  return plan;
}

/** Highest leverage (WAD) the position's range takes keeping the 2% safety buffer */
export function maxLeverageFor(c: EditContext, mode: BorrowMode, borrowFeeWad: bigint): bigint {
  return BigInt(
    core.editMaxLeverage({ position: editPosition(c), borrow: mode, borrowFeeWad: borrowFeeWad.toString() }),
  );
}
