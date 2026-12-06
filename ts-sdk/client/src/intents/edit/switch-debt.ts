import { type Address, maxUint256 } from "viem";
import type { BaseClient } from "../../client";
import { TriptychError } from "../../errors";
import { debtSwitch, debtSwitchPlan } from "../../flows";
import { sameToken } from "../../router";
import { type EditIntentPreview, editPreview, loadPosition } from "../position";
import { type Prepared, prepared } from "../prepared";
import { quoterFor, withBestRoutes } from "../routes";
import { DEFAULT_SLIPPAGE_BPS, slippageOf } from "../slippage";
import type { PositionArgs, Routed, Tolerant } from "./args";
import { lowCash } from "./shared";

/** What `switchDebt` takes */
export interface SwitchDebtArgs extends PositionArgs, Tolerant, Routed {
  /** The token owed now, one of the position's two: its debt moves into the other one */
  from: Address;
  /** How much of that debt moves, in token units. Default: all of it */
  amount?: bigint;
}

/** A debt switch's preview: the edit, and what moves */
export interface SwitchDebtPreview extends EditIntentPreview {
  /** The token owed now */
  from: Address;
  /** The pair's other token, owed after */
  to: Address;
  /** Debt repaid in `from`, in token units */
  repay: bigint;
  /**
   * Borrowed in `to`. Moving a whole debt borrows a little over (slippage, interest) and repays what it did not need
   * in the same transaction
   */
  borrow: bigint;
  /** What the repayment is expected to cost in `to`, the pool's fee included: the new debt before the borrow fee */
  cost: bigint;
  /** The fee on the borrow, in `to`: added to the new debt */
  borrowFee: bigint;
}

/**
 * Prepares moving a position's debt from one of its two tokens into the other without touching the wallet: borrows
 * the other token, sells it for the token owed and repays. The liquidity stays; what changes is the direction (owing
 * the stable token is long the other one, owing the volatile one is hedged).
 *
 * @example
 * const flip = await switchDebt(triptych, { account, id: 42n, from: USDG });
 * console.log(flip.preview.after.debt0, flip.preview.after.healthWad);
 * await flip.send(wallet);
 *
 * @throws TriptychError `POSITION_NOT_FOUND`, `UNPRICED`, `INVALID_INPUT` (a token outside the pair, or a third debt),
 *   `NOTHING_TO_DO` when the position owes none of `from`
 */
export async function switchDebt(client: BaseClient, args: SwitchDebtArgs): Promise<Prepared<SwitchDebtPreview>> {
  if (args.amount !== undefined && args.amount <= 0n)
    throw new TriptychError("INVALID_INPUT", "The debt to move is above zero", { amount: args.amount.toString() });
  const slippageBps = slippageOf(args.slippageBps, DEFAULT_SLIPPAGE_BPS);
  const [{ position, markets, pool, context }, borrowFeeWad] = await Promise.all([
    loadPosition(client, args.account, args.id),
    client.borrowFeeWad(),
  ]);
  const costs = { slippageBps, swapFeeWad: pool.swapFeeWad, borrowFeeWad };
  const change = debtSwitch(context, args.from, args.amount ?? maxUint256, costs);
  const { from, to, repay, borrow, exactIn: cost, borrowFee } = change;
  if (repay === 0n) throw new TriptychError("NOTHING_TO_DO", "The position owes none of this token", { token: from });
  const owed = position.debts.filter((d) => d.assets > 0n);
  if (owed.length >= 2 && !owed.some((d) => sameToken(d.asset, to)))
    throw new TriptychError("INVALID_INPUT", "A position owes at most two tokens: repay one of its debts first", {
      token: to,
    });
  const plan = await withBestRoutes(
    { slippageBps, swapFeeWad: pool.swapFeeWad, route: pool.route },
    (c) => debtSwitchPlan(position.id, change, c),
    quoterFor(client, pool, args, slippageBps),
  );
  const { preview, warnings } = editPreview(context, change.state);
  const market = markets.find((m) => sameToken(m.asset, to));
  if (!market || market.cash < borrow) warnings.push(lowCash(to));
  return prepared(client, {
    preview: { ...preview, from, to, repay, borrow, cost, borrowFee },
    warnings,
    plan,
    value: 0n,
    account: args.account,
    options: { nativeOut: true, authorize: "positions" },
  });
}
