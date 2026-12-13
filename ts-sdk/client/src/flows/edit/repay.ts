import * as core from "@triptych-fi/sdk-core";
import type { Address } from "viem";
import type { PositionView } from "../../client";
import { ALL, RouterPlan } from "../../router";
import { fundMargin } from "../open";

/** What to pull to repay `repay` of `debt`: paying it off pulls 0.1% and a wei more, at most `balance` but never under `repay` */
export const repayPull = (repay: bigint, debt: bigint, balance: bigint): bigint =>
  BigInt(core.repayPull(repay.toString(), debt.toString(), balance.toString()));

/** The plan that repays a position's debts from the wallet (`native`, the wrapped native token, as ETH), and the ETH to send with it */
export function repayPlan(
  p: PositionView,
  pull0: bigint,
  pull1: bigint,
  native?: Address,
): { plan: RouterPlan; value: bigint } {
  const plan = new RouterPlan();
  const value = fundMargin(plan, p.token0, p.token1, pull0, pull1, native);
  if (pull0 > 0n) plan.repay(p.id, p.token0, ALL);
  if (pull1 > 0n) plan.repay(p.id, p.token1, ALL);
  return { plan, value };
}
