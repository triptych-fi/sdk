import * as core from "@triptych-fi/sdk-core";
import type { Address } from "viem";
import { isAggregatorRoute } from "../../aggregators";
import type { MarketView, PositionView } from "../../client";
import { TriptychError } from "../../errors";
import type { PlanContext } from "../../router";
import { ALL, maxBigInt, minBigInt, minOut, quotedOut, RouterPlan, routeFor } from "../../router";
import { debtSwaps } from "../close";
import { addSwap, type BorrowMode, minimumsAfterSwap, withQuote } from "../open";
import { withdrawEnds } from "../range";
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
  context: PlanContext & { poolSqrtPriceX96: bigint; repayAtLeast?: boolean },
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
  const target = redeemable(p);
  const out = core.redeemShare({
    position: target,
    fractionWad: change.redeemWad.toString(),
    slippageBps: context.slippageBps.toString(),
  });
  const [min0, min1] = [BigInt(out.min0), BigInt(out.min1)];
  plan.redeem(p.id, BigInt(out.units), min0, min1);
  const units = BigInt(out.units);
  if (units === 0n || (change.repay0 === 0n && change.repay1 === 0n))
    throw new TriptychError("NOTHING_TO_DO", "This reduction is too small to redeem and repay");

  const minimum = repaymentMinimums(p, change, context.slippageBps);
  // Fixed repayment fails atomically if the router cannot pay it. ALL then applies any
  // better fill. The market caps both at actual debt and ALL skips an already-paid debt.
  const repay = (token: Address, floor: bigint) => {
    if (floor === 0n) return;
    if (context.repayAtLeast) plan.repayAtLeast(p.id, token, floor);
    else plan.repay(p.id, token, floor).repay(p.id, token, ALL);
  };
  const repayBoth = () => {
    repay(p.token0, minimum.repay0);
    repay(p.token1, minimum.repay1);
    return plan;
  };
  if (noSwap) return repayBoth();

  const expected = core.redeemedAmounts({
    position: target,
    fractionWad: change.redeemWad.toString(),
    slippageBps: "0",
  });
  const surplus0 = BigInt(expected.token0) - change.repay0;
  const surplus1 = BigInt(expected.token1) - change.repay1;
  if (change.repay0 > 0n && change.repay1 > 0n && surplus0 <= 0n && surplus1 <= 0n) return repayBoth();

  // Reserve the seller's own repayment before selling anything. If the actual redeem
  // cannot fund it, revert instead of using the other debt's share. A one-sided
  // position can enter the range during execution even when today's payout is zero.
  const sell0 = change.repay0 === 0n || (change.repay1 > 0n && surplus0 > 0n);
  const [sell, buy] = sell0 ? [p.token0, p.token1] : [p.token1, p.token0];
  const reserve = sell0 ? change.repay0 : change.repay1;
  const expectedSell = sell0 ? surplus0 : surplus1;
  const minSell = maxBigInt(0n, (sell0 ? min0 : min1) - reserve);
  const minBuy = sell0 ? min1 : min0;
  const repayBuy = sell0 ? change.repay1 : change.repay0;
  if (reserve > 0n) plan.repay(p.id, sell, reserve);
  const possible =
    expectedSell > 0n ||
    withdrawEnds(p, p.poolSqrtPriceX96, (p.liquidity * units) / p.units, context.slippageBps).some(
      (a) => (sell0 ? a.amount0 : a.amount1) > reserve,
    );
  if (possible) {
    const held = new Map<Address, bigint>([
      [sell, minSell],
      [buy, minBuy],
    ]);
    const floor =
      minSell > 0n ? debtSwaps(held, [{ asset: buy, assets: repayBuy }], p, markets, context)[0] : undefined;
    const exact = !!floor && floor.minOut > 0n;
    const request = { tokenIn: sell, tokenOut: buy, amountIn: exact ? floor.amountIn : expectedSell, exact };
    const route = request.amountIn > 0n ? routeFor(context, request) : context.route(sell, buy);
    if (isAggregatorRoute(route) && exact) {
      const quoted = quotedOut(context, request) ?? 0n;
      plan.swap(sell, buy, floor.amountIn, maxBigInt(floor.minOut, minOut(quoted, context.slippageBps)), route);
      plan.swap(sell, buy, ALL, 0n, context.route(sell, buy));
    } else {
      plan.swap(sell, buy, ALL, floor?.minOut ?? 0n, isAggregatorRoute(route) ? context.route(sell, buy) : route);
    }
  }
  repay(buy, sell0 ? minimum.repay1 : minimum.repay0);
  return plan;
}

/**
 * Bound the combined proceeds (redeemed debt token + all swap fills). At unchanged
 * prices, shortfall may consume at most the selected percentage of the cut or the
 * margin, whichever is smaller. Also keep at least half the improvement in debt
 * relative to collateral. Round each required payment up in token units.
 */
export function repaymentMinimums(p: PositionView, change: LeverageChange, bps: bigint) {
  const wad = 10n ** 18n;
  const size = p.collateralUsdWad;
  const margin = maxBigInt(0n, size - p.debtUsdWad);
  const cut = (size * change.redeemWad) / wad;
  const tolerance = (bps * wad) / 10000n;
  const loss =
    size > 0n && cut > 0n
      ? minBigInt(minBigInt(tolerance, (margin * tolerance) / cut), (margin * wad) / (2n * size))
      : 0n;
  const required = (amount: bigint) => amount - (amount * loss) / wad;
  return { repay0: required(change.repay0), repay1: required(change.repay1) };
}

/** Highest leverage (WAD) the position's range takes keeping the 2% safety buffer */
export function maxLeverageFor(c: EditContext, mode: BorrowMode, borrowFeeWad: bigint): bigint {
  return BigInt(
    core.editMaxLeverage({ position: editPosition(c), borrow: mode, borrowFeeWad: borrowFeeWad.toString() }),
  );
}
