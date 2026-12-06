import type { BaseClient } from "../../client";
import { TriptychError } from "../../errors";
import { maxRemovableWad, redeemedAmounts, removeMarginPlan, removeMarginState } from "../../flows";
import { type EditIntentPreview, editPreview, loadPosition } from "../position";
import { type Prepared, prepared } from "../prepared";
import { DEFAULT_SLIPPAGE_BPS, slippageOf } from "../slippage";
import type { PositionArgs, Tolerant } from "./args";
import { WAD } from "./shared";

/** What `removeMargin` takes */
export interface RemoveMarginArgs extends PositionArgs, Tolerant {
  /** The share of the position's liquidity to take out, above 0 and up to 1 (1 redeems everything: only without debt) */
  fraction: number;
}

/** A removal's preview: the edit, what it pays out, and how much could be removed */
export interface RemoveMarginPreview extends EditIntentPreview {
  /** What the wallet receives, in token units, at the pool price */
  receive0: bigint;
  receive1: bigint;
  /** The largest fraction that still keeps a 2% buffer above the liquidation line */
  maxFraction: number;
}

/**
 * Prepares taking margin out of a position: less liquidity, the same debt, so higher leverage. The payout goes to the
 * owner in the pool's current ratio.
 *
 * @example
 * const remove = await removeMargin(triptych, { account, id: 42n, fraction: 0.25 });
 * if (remove.preview.after.withinMargin) await remove.send(wallet);
 *
 * @throws TriptychError `POSITION_NOT_FOUND`, `UNPRICED`, `INVALID_INPUT`
 */
export async function removeMargin(client: BaseClient, args: RemoveMarginArgs): Promise<Prepared<RemoveMarginPreview>> {
  if (!(args.fraction > 0 && args.fraction <= 1))
    throw new TriptychError("INVALID_INPUT", "A fraction is above 0 and at most 1", { fraction: args.fraction });
  const slippageBps = slippageOf(args.slippageBps, DEFAULT_SLIPPAGE_BPS);
  const { position, context } = await loadPosition(client, args.account, args.id, { withPool: false });
  const fractionWad = args.fraction === 1 ? WAD : BigInt(Math.round(args.fraction * 1e9)) * 10n ** 9n;
  const { preview, warnings } = editPreview(context, removeMarginState(context, fractionWad));
  const out = redeemedAmounts(context, fractionWad);
  return prepared(client, {
    preview: {
      ...preview,
      receive0: out.amount0,
      receive1: out.amount1,
      maxFraction: Number(maxRemovableWad(context)) / 1e18,
    },
    warnings,
    plan: removeMarginPlan(position, fractionWad, slippageBps),
    value: 0n,
    account: args.account,
    options: { nativeOut: true, authorize: "positions" },
  });
}
