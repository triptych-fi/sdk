import type { BaseClient } from "../../client";
import { TriptychError } from "../../errors";
import { addMarginPlan, addMarginState } from "../../flows";
import { funding } from "../funding";
import { type EditIntentPreview, editPreview, loadPosition } from "../position";
import { type Payment, type Prepared, prepared } from "../prepared";
import { quoterFor, withBestRoutes } from "../routes";
import { DEFAULT_SLIPPAGE_BPS, slippageOf } from "../slippage";
import type { Native, PositionArgs, Routed, Tolerant } from "./args";
import { nativeOf, split } from "./shared";

/** What `addMargin` takes */
export interface AddMarginArgs extends PositionArgs, Tolerant, Routed, Native {
  /** What the wallet adds, in token units: one of the position's tokens, or both */
  margin: Payment | readonly Payment[];
  /** Swap the margin into the range's ratio (default). False adds only what fits and returns the rest */
  swap?: boolean;
}

/**
 * Prepares adding margin to a position: more liquidity, the same debt, so lower leverage and a safer health.
 *
 * @example
 * const add = await addMargin(triptych, { account, id: 42n, margin: { token: usdg, amount: 500_000000n } });
 * console.log(add.preview.before.leverage, "→", add.preview.after.leverage);
 * await add.send(wallet);
 *
 * @throws TriptychError `POSITION_NOT_FOUND`, `UNPRICED`, `INVALID_INPUT`
 */
export async function addMargin(client: BaseClient, args: AddMarginArgs): Promise<Prepared<EditIntentPreview>> {
  const slippageBps = slippageOf(args.slippageBps, DEFAULT_SLIPPAGE_BPS);
  const { position, pool, context } = await loadPosition(client, args.account, args.id);
  const [margin0, margin1] = split(args.margin, position.token0, position.token1, "margin");
  if (margin0 === 0n && margin1 === 0n) throw new TriptychError("INVALID_INPUT", "Adding margin needs an amount");
  const native = nativeOf(client, args.payNative);
  const base = {
    slippageBps,
    native,
    swapFeeWad: pool.swapFeeWad,
    route: pool.route,
    poolSqrtPriceX96: position.poolSqrtPriceX96,
  };
  const [{ plan, value }, funds] = await Promise.all([
    withBestRoutes(
      base,
      (c) => addMarginPlan(position, margin0, margin1, args.swap ?? true, c),
      quoterFor(client, pool, args, slippageBps),
    ),
    funding(
      client,
      args.account,
      [
        { token: position.token0, amount: margin0 },
        { token: position.token1, amount: margin1 },
      ],
      native,
    ),
  ]);
  const { preview, warnings } = editPreview(context, addMarginState(context, margin0, margin1));
  return prepared(client, {
    preview,
    warnings: [...warnings, ...funds.warnings],
    plan,
    value,
    pulls: funds.pulls,
    account: args.account,
    options: { nativeOut: true, authorize: "positions" },
  });
}
