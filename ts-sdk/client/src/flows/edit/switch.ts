import * as core from "@triptych-fi/sdk-core";
import type { Address } from "viem";
import { isAggregatorRoute } from "../../aggregators";
import { TriptychError } from "../../errors";
import { ALL, type PlanContext, quotedOut, RouterPlan, routeFor } from "../../router";
import { sideOf, tokenOf } from "../shared";
import { type EditContext, type EditState, fromCoreState, toCoreState } from "./shared";
import { currentState } from "./state";

/** How a debt moves into the pair's other token: `state` is where the position ends, the rest what moves (token units) */
export interface DebtSwitch {
  state: EditState;
  /** The token owed now */
  from: Address;
  /** The pair's other token, owed after */
  to: Address;
  /** Debt repaid in `from` */
  repay: bigint;
  /** The whole debt moves: it is bought to the unit, and what is left of the borrow is repaid at once */
  whole: boolean;
  /** Borrowed in `to`. A whole switch borrows headroom for slippage and interest, and repays what it did not need */
  borrow: bigint;
  /** What the repayment costs in `to` at the oracle, the pool's fee included: what a fixed-amount swap sells */
  exactIn: bigint;
  /** Least that swap must buy when it has no quote */
  minOut: bigint;
  /** The fee on the borrow, in `to` */
  borrowFee: bigint;
}

/** What a debt switch pays on top of the price */
export interface SwitchCosts {
  slippageBps: bigint;
  /** The pool's fee, 1e18 = 100% */
  swapFeeWad: bigint;
  /** The fee on a borrow, 1e18 = 100% */
  borrowFeeWad: bigint;
}

/**
 * What it takes to move `amount` of the position's debt in `from` into the pair's other token (the debt or more moves
 * all of it): a borrow of the other token, sold for `from`, which is repaid. Build the transaction with
 * `debtSwitchPlan`
 */
export function debtSwitch(c: EditContext, from: Address, amount: bigint, costs: SwitchCosts): DebtSwitch {
  const side = sideOf(c.position, from);
  if (!side)
    throw new TriptychError("INVALID_INPUT", "A debt switch moves a debt in one of the position's two tokens", {
      token: from,
    });
  const s = core.debtSwitch({
    state: toCoreState(currentState(c)),
    from: side,
    amount: amount.toString(),
    prices: {
      token0: { priceWad: c.pairView.price0Wad.toString(), decimals: c.decimals0 },
      token1: { priceWad: c.pairView.price1Wad.toString(), decimals: c.decimals1 },
    },
    slippageBps: costs.slippageBps.toString(),
    swapFeeWad: costs.swapFeeWad.toString(),
    borrowFeeWad: costs.borrowFeeWad.toString(),
  });
  const borrow = BigInt(s.borrow);
  return {
    state: fromCoreState(s.state),
    from,
    to: tokenOf(c.position, side === "token0" ? "token1" : "token0"),
    repay: BigInt(s.repay),
    whole: s.whole,
    borrow,
    exactIn: BigInt(s.exactIn),
    minOut: BigInt(s.minOut),
    borrowFee: BigInt(core.borrowFee(borrow.toString(), costs.borrowFeeWad.toString())),
  };
}

/**
 * The plan that carries out a `debtSwitch`. Part of a debt: borrow, sell it all, repay. The whole debt: borrow, buy
 * the debt to the unit (after an aggregator's fill, only what it left short), repay it, and repay what is left of
 * the borrow
 */
export function debtSwitchPlan(id: bigint, s: DebtSwitch, context: PlanContext): RouterPlan {
  const plan = new RouterPlan().borrow(id, s.to, s.borrow);
  const swap = { tokenIn: s.to, tokenOut: s.from, amountIn: s.exactIn, exact: true };
  const route = routeFor(context, swap);
  const quoted = quotedOut(context, swap);
  const minOut =
    quoted && quoted > 0n ? BigInt(core.minOut(quoted.toString(), context.slippageBps.toString())) : s.minOut;
  if (!s.whole) return plan.swap(s.to, s.from, s.exactIn, minOut, route).repay(id, s.from, ALL);

  // The borrow is the most the switch may sell: SwapForDebt takes pool routes only
  if (isAggregatorRoute(route) && minOut > 0n) {
    plan.swap(s.to, s.from, s.exactIn, minOut, route).swapForDebt(id, s.from, s.to, ALL, context.route(s.to, s.from));
  } else {
    plan.swapForDebt(id, s.from, s.to, ALL, isAggregatorRoute(route) ? context.route(s.to, s.from) : route);
  }
  return plan.repay(id, s.from, ALL).repay(id, s.to, ALL);
}
