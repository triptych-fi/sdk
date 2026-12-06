import type { Address } from "viem";
import type { BaseClient } from "../../client";
import { TriptychError } from "../../errors";
import { collectPlan, compoundPlan, currentState, liquidityForAmounts } from "../../flows";
import { loadPosition, type PositionState, stateOf } from "../position";
import { type Prepared, prepared } from "../prepared";
import { DEFAULT_SLIPPAGE_BPS, slippageOf } from "../slippage";
import type { PositionArgs, Tolerant } from "./args";

/** What a fee collection or compounding acts on */
export interface FeesPreview {
  token0: Address;
  token1: Address;
  /** Fees owed, in token units */
  fees0: bigint;
  fees1: bigint;
  /** Compounding only: the position before and after the fees join its liquidity */
  before?: PositionState;
  after?: PositionState;
}

/**
 * Prepares paying a held position's earned swap fees to its owner.
 *
 * Requires `account` to still hold units of the position (throws `POSITION_NOT_FOUND` with 0 units); an account no
 * longer holding the position (e.g. after a full liquidation) uses {@link collectLeftoverFees}.
 *
 * @example
 * const fees = await collectFees(triptych, { account, id: 42n });
 * console.log(fees.preview.fees0, fees.preview.fees1);
 * await fees.send(wallet);
 *
 * @throws TriptychError `POSITION_NOT_FOUND`, `NOTHING_TO_DO` when no fees are owed
 */
export async function collectFees(client: BaseClient, args: PositionArgs): Promise<Prepared<FeesPreview>> {
  const read = await client.positionsOrUnpriced(args.account, [args.id]);
  const position = read.priced[0] ?? read.unpriced[0];
  if (!position || position.units === 0n)
    throw new TriptychError("POSITION_NOT_FOUND", "The account holds no such position in this deployment", {
      account: args.account,
      id: String(args.id),
    });
  if (position.feesOwed0 === 0n && position.feesOwed1 === 0n)
    throw new TriptychError("NOTHING_TO_DO", "The position has no fees to collect yet");
  return prepared(client, {
    preview: { token0: position.token0, token1: position.token1, fees0: position.feesOwed0, fees1: position.feesOwed1 },
    warnings: [],
    plan: collectPlan(position),
    value: 0n,
    account: args.account,
    options: { nativeOut: true, authorize: "positions" },
  });
}

/**
 * Prepares adding a position's earned fees to its own liquidity: a larger position, the same debt. Fees that do not
 * fit the range's current ratio are returned to the wallet (no swap is performed).
 *
 * @example
 * const compounded = await compound(triptych, { account, id: 42n });
 * await compounded.send(wallet);
 *
 * @throws TriptychError `POSITION_NOT_FOUND`, `UNPRICED`, `INVALID_INPUT`, `NOTHING_TO_DO` when no fees are owed
 */
export async function compound(client: BaseClient, args: PositionArgs & Tolerant): Promise<Prepared<FeesPreview>> {
  const slippageBps = slippageOf(args.slippageBps, DEFAULT_SLIPPAGE_BPS);
  const { position, context } = await loadPosition(client, args.account, args.id, { withPool: false });
  if (position.feesOwed0 === 0n && position.feesOwed1 === 0n)
    throw new TriptychError("NOTHING_TO_DO", "The position has no fees to compound yet");
  const cur = currentState(context);
  // Compounding adds fees directly without swapping: only what fits the range's current ratio becomes liquidity
  const addedLiquidity = liquidityForAmounts(
    { sqrtPaX96: position.sqrtPaX96, sqrtPbX96: position.sqrtPbX96 },
    position.poolSqrtPriceX96,
    position.feesOwed0,
    position.feesOwed1,
  );
  const before = stateOf(context, cur);
  const after =
    addedLiquidity === 0n ? before : stateOf(context, { ...cur, liquidity: cur.liquidity + addedLiquidity });
  return prepared(client, {
    preview: {
      token0: position.token0,
      token1: position.token1,
      fees0: position.feesOwed0,
      fees1: position.feesOwed1,
      before,
      after,
    },
    warnings: [],
    plan: compoundPlan(position, slippageBps),
    value: 0n,
    account: args.account,
    options: { nativeOut: true, authorize: "positions" },
  });
}
