import type { Address } from "viem";
import type { BaseClient } from "../client";
import { TriptychError, type Warning } from "../errors";
import { largestDebt, liquidatePlan, liquidationUsd, seizedFees, seizedShareWad } from "../flows";
import { sameToken } from "../router";
import { loadPosition } from "./position";
import { type Prepared, prepared } from "./prepared";
import { quoterFor, type Routing, withBestRoutes } from "./routes";
import { DEFAULT_SLIPPAGE_BPS, slippageOf } from "./slippage";

const WAD = 10n ** 18n;

/** What `liquidate` takes */
export interface LiquidateArgs extends Routing {
  /** The owner of the unhealthy position */
  borrower: Address;
  /** The position id */
  id: bigint;
  /** Which of its debts to repay (default: the one worth the most) */
  repay?: Address;
  /** The liquidator: the wallet that will send */
  account?: Address;
  /** Slippage tolerance of the redeem's and the swap's minimums, in basis points (default 50: 0.5%) */
  slippageBps?: bigint;
}

/** What a liquidation acts on */
export interface LiquidatePreview {
  borrower: Address;
  id: bigint;
  token0: Address;
  token1: Address;
  /** Under 1e18 the position can be liquidated */
  healthWad: bigint;
  collateralUsdWad: bigint;
  debtUsdWad: bigint;
  /** The debt repaid, whole */
  repayAsset: Address;
  repayAssets: bigint;
  /** The DEX's live protocol share of the liquidation bonus (1e18 = 100%) */
  liquidationFeeWad: bigint;
  /** Estimated USD values at the lens's prices (1e18 = $1) */
  seizedUsdWad: bigint;
  repaidUsdWad: bigint;
  protocolFeeUsdWad: bigint;
  liquidatorIncentiveUsdWad: bigint;
  writtenOffUsdWad: bigint;
  /** At least this much of the borrower's uncollected fees goes with the seized units, paid to the liquidator's wallet */
  fees0: bigint;
  fees1: bigint;
}

/**
 * Prepares liquidating an unhealthy position with no capital: the collateral is seized first, redeemed, and its other
 * token sold for the debt asset, all in one transaction. What is left after the debt is the liquidator's, in the
 * debt asset.
 *
 * @example
 * const liquidation = await liquidate(triptych, { borrower, id: 42n, account });
 * if (liquidation.warnings.length === 0) await liquidation.send(wallet);
 *
 * @throws TriptychError `POSITION_NOT_FOUND`, `UNPRICED`, `INVALID_INPUT`, `NOTHING_TO_DO` when the position has no such debt
 */
export async function liquidate(client: BaseClient, args: LiquidateArgs): Promise<Prepared<LiquidatePreview>> {
  const slippageBps = slippageOf(args.slippageBps, DEFAULT_SLIPPAGE_BPS);
  const [{ position, pairView, pool }, liquidationFeeWad] = await Promise.all([
    loadPosition(client, args.borrower, args.id),
    client.liquidationFeeWad(),
  ]);
  const debt = args.repay
    ? position.debts.find((d) => sameToken(d.asset, args.repay) && d.assets > 0n)
    : largestDebt(position);
  if (!debt) throw new TriptychError("NOTHING_TO_DO", "The position has no such debt to repay", { repay: args.repay });
  const base = { slippageBps, swapFeeWad: pool.swapFeeWad, route: pool.route };
  const penaltyWad = await client.repayPenaltyWad(pairView, debt.asset);
  const usd = liquidationUsd(position, debt.valueUsdWad, penaltyWad, liquidationFeeWad);
  const plan = await withBestRoutes(
    base,
    (c) => liquidatePlan(position, { ...debt, penaltyWad }, c),
    quoterFor(client, pool, args, slippageBps),
  );
  const warnings: Warning[] =
    position.healthWad >= WAD
      ? [{ code: "WOULD_REVERT", message: "The position is healthy: it cannot be liquidated now" }]
      : [];
  return prepared(client, {
    preview: {
      borrower: position.account,
      id: position.id,
      token0: position.token0,
      token1: position.token1,
      healthWad: position.healthWad,
      collateralUsdWad: position.collateralUsdWad,
      debtUsdWad: position.debtUsdWad,
      repayAsset: debt.asset,
      repayAssets: debt.assets,
      liquidationFeeWad,
      ...usd,
      ...seizedFees(position, seizedShareWad(position, debt.valueUsdWad, penaltyWad)),
    },
    warnings,
    plan,
    value: 0n,
    account: args.account,
    options: { nativeOut: true, authorize: "positions" },
  });
}
