import type { BaseClient } from "../../client";
import { TriptychError } from "../../errors";
import type { BorrowMode } from "../../flows";
import {
  currentState,
  leverageChange,
  leverageDownNoSwap,
  leveragePlan,
  maxLeverageFor,
  previewState,
  repaymentMinimums,
} from "../../flows";
import { sameToken } from "../../router";
import { type EditIntentPreview, editPreview, loadPosition } from "../position";
import { type Prepared, prepared } from "../prepared";
import { quoterFor, withBestRoutes } from "../routes";
import { DEFAULT_SLIPPAGE_BPS, slippageOf } from "../slippage";
import type { PositionArgs, Routed, Tolerant } from "./args";
import { lowCash } from "./shared";

/** What `setLeverage` takes */
export interface SetLeverageArgs extends PositionArgs, Tolerant, Routed {
  /** The leverage to reach: size over margin, from 1 */
  leverage: number;
  /** Also bound final leverage, units, health and debt at execution. Requires router action 21. */
  checkPosition?: boolean;
  /**
   * Raising it, what is borrowed: `"pair"` (both tokens in the range's ratio: the default), `"token0"` or `"token1"`.
   * Lowering it repays each debt in proportion
   */
  borrow?: BorrowMode;
  /**
   * Lowering it, `false` repays each debt with its own token only, so nothing is swapped and the position's exposure
   * stays as it is (default true: redeemed tokens are swapped into the debts). It stops where a token the position
   * holds has paid its debt off, which can be above `leverage`: read `preview.after.leverage`. For a position out of
   * range, this stops the interest on the debt in the token it holds
   */
  swap?: boolean;
}

/** A leverage change's preview: the edit, how it gets there, and the ceiling */
export interface SetLeveragePreview extends EditIntentPreview {
  /** Raising: what is borrowed and added as liquidity, in token units */
  borrow0: bigint;
  borrow1: bigint;
  /** Lowering: the share of the liquidity redeemed (1e18 = all), and what it repays */
  redeemWad: bigint;
  repay0: bigint;
  repay1: bigint;
  /** The highest leverage that keeps a 2% buffer above the liquidation line */
  maxLeverage: number;
}

/**
 * Prepares moving a position to a target leverage without touching the wallet: up borrows more and adds it as
 * liquidity; down redeems part of the liquidity and repays debt with it.
 *
 * @example
 * const lever = await setLeverage(triptych, { account, id: 42n, leverage: 2 });
 * console.log(lever.preview.after.liquidation);
 * await lever.send(wallet);
 *
 * @throws TriptychError `POSITION_NOT_FOUND`, `UNPRICED`, `INVALID_INPUT`, `NOTHING_TO_DO` when it is already there, or
 * when `swap: false` finds no debt in a token the position holds
 */
export async function setLeverage(client: BaseClient, args: SetLeverageArgs): Promise<Prepared<SetLeveragePreview>> {
  if (!Number.isFinite(args.leverage) || args.leverage < 1)
    throw new TriptychError("INVALID_INPUT", "Leverage starts at 1 (no debt)", { leverage: args.leverage });
  const slippageBps = slippageOf(args.slippageBps, DEFAULT_SLIPPAGE_BPS);
  const [{ position, markets, pool, context }, borrowFeeWad] = await Promise.all([
    loadPosition(client, args.account, args.id),
    client.borrowFeeWad(),
  ]);
  const mode = args.borrow ?? "pair";
  const now = previewState(context, currentState(context), false).leverage;
  const noSwap = args.swap === false && args.leverage < now;
  const change = noSwap ? leverageDownNoSwap(context, args.leverage) : leverageChange(context, args.leverage, mode);
  const { state, ...moves } = change;
  const unmoved = Object.values(moves).every((amount) => amount === 0n);
  if (Math.abs(args.leverage - now) < 0.0005 || (unmoved && !noSwap))
    throw new TriptychError("NOTHING_TO_DO", "The position is already at this leverage", { leverage: args.leverage });
  if (unmoved)
    throw new TriptychError(
      "NOTHING_TO_DO",
      "Without a swap there is nothing to repay: the debt is in a token the position does not hold",
      {
        leverage: args.leverage,
      },
    );
  const base = {
    repayAtLeast: client.deployment.repayAtLeast,
    slippageBps,
    swapFeeWad: pool.swapFeeWad,
    route: pool.route,
    poolSqrtPriceX96: position.poolSqrtPriceX96,
  };
  const plan = await withBestRoutes(
    base,
    (c) => leveragePlan(position, change, markets, c, noSwap),
    quoterFor(client, pool, args, slippageBps),
  );
  const { preview, warnings } = editPreview(context, state);
  if (args.checkPosition) {
    if (!client.deployment.checkPosition || change.redeemWad === 0n)
      throw new TriptychError(
        "INVALID_INPUT",
        "Final position checks require a supported router and a leverage decrease",
      );
    const min = repaymentMinimums(position, change, slippageBps);
    const { before, after } = preview;
    // Allow for interest between the snapshot and inclusion. The fixed repayments
    // still have to succeed independently of the ceilings.
    const cap = (debt: bigint, paid: bigint) => debt - paid + debt / 10000n + 2n;
    const marginFloor = (after.marginUsdWad * (10000n - slippageBps)) / 10000n;
    if (marginFloor <= 0n) throw new TriptychError("INVALID_INPUT", "Cannot bound leverage without positive margin");
    const wad = 10n ** 18n;
    plan.checkPosition(position.id, {
      maxDebt0: cap(before.debt0, min.repay0),
      maxDebt1: cap(before.debt1, min.repay1),
      minUnits: position.units - (position.units * change.redeemWad) / wad,
      minHealthWad: wad,
      maxLeverageWad: (after.collateralUsdWad * wad + marginFloor - 1n) / marginFloor,
    });
  }
  if (noSwap && preview.after.leverage - args.leverage >= 0.005)
    warnings.push({
      code: "TARGET_NOT_REACHED",
      message: `Without a swap the leverage stops at ${preview.after.leverage.toFixed(2)}x: the rest of the debt is in a token the position does not hold`,
    });
  for (const [token, amount] of [
    [position.token0, change.borrow0],
    [position.token1, change.borrow1],
  ] as const) {
    const market = markets.find((m) => sameToken(m.asset, token));
    if (amount > 0n && (!market || market.cash < amount)) warnings.push(lowCash(token));
  }
  return prepared(client, {
    preview: { ...preview, ...moves, maxLeverage: Number(maxLeverageFor(context, mode, borrowFeeWad)) / 1e18 },
    warnings,
    plan,
    value: 0n,
    account: args.account,
    options: { nativeOut: true, authorize: "positions" },
  });
}
