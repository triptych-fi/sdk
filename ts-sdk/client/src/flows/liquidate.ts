import * as core from "@triptych-fi/sdk-core";
import type { Address } from "viem";
import type { PositionView } from "../client";
import { ALL, type PlanContext, quotedOut, RouterPlan, routeFor } from "../router";
import { sideOf, tokenOf } from "./shared";

/** The position's debt worth the most (a tie goes to the later one) */
export function largestDebt(v: PositionView): PositionView["debts"][number] | undefined {
  const index = core.largestDebt({
    debts: v.debts.map((d) => ({ assets: d.assets.toString(), valueUsdWad: d.valueUsdWad.toString() })),
  });
  return index < 0 ? undefined : v.debts[index];
}

/**
 * The share of the position's liquidity (1e18 = all) that repaying `debtUsdWad` seizes, as the contract sizes it: the
 * debt's value times the penalty over the collateral's value, the penalty shrunk to what the collateral can bear (not
 * under 1.02) and the share capped at all of it. Taken 0.5% low, so the minimums it sets hold. `penaltyWad` is the
 * repaid debt's own (`repayPenaltyWad`); by default the position's, the highest of its debts'
 */
export function seizedShareWad(
  v: Pick<PositionView, "collateralUsdWad" | "debtUsdWad" | "penaltyWad">,
  debtUsdWad: bigint,
  penaltyWad: bigint = v.penaltyWad,
): bigint {
  return BigInt(
    core.seizedShareWad({
      collateralUsdWad: v.collateralUsdWad.toString(),
      debtUsdWad: v.debtUsdWad.toString(),
      repaidUsdWad: debtUsdWad.toString(),
      penaltyWad: penaltyWad.toString(),
    }),
  );
}

/** USD breakdown of a liquidation at the lens's values (1e18 = $1) */
export interface LiquidationUsd {
  seizedUsdWad: bigint;
  repaidUsdWad: bigint;
  protocolFeeUsdWad: bigint;
  liquidatorIncentiveUsdWad: bigint;
  writtenOffUsdWad: bigint;
}

/**
 * USD breakdown of liquidating `debtUsdWad`: seized collateral, repaid debt, protocol fee, liquidator's net
 * incentive, and any written-off debt (zero protocol fee whenever taking the last unit leaves any debt to write off).
 */
export function liquidationUsd(
  v: Pick<PositionView, "collateralUsdWad" | "debtUsdWad" | "penaltyWad"> & {
    debts?: readonly { assets: bigint }[];
  },
  debtUsdWad: bigint,
  penaltyWad: bigint = v.penaltyWad,
  liquidationFeeWad = 0n,
  hasOtherDebt?: boolean,
): LiquidationUsd {
  const other = hasOtherDebt ?? (v.debts ? v.debts.filter((d) => d.assets > 0n).length > 1 : v.debtUsdWad > debtUsdWad);
  const r = core.liquidationUsd({
    collateralUsdWad: v.collateralUsdWad.toString(),
    debtUsdWad: v.debtUsdWad.toString(),
    repaidUsdWad: debtUsdWad.toString(),
    penaltyWad: penaltyWad.toString(),
    liquidationFeeWad: liquidationFeeWad.toString(),
    hasOtherDebt: other,
  });
  return {
    seizedUsdWad: BigInt(r.seizedUsdWad),
    repaidUsdWad: BigInt(r.repaidUsdWad),
    protocolFeeUsdWad: BigInt(r.protocolFeeUsdWad),
    liquidatorIncentiveUsdWad: BigInt(r.liquidatorIncentiveUsdWad),
    writtenOffUsdWad: BigInt(r.writtenOffUsdWad),
  };
}

/**
 * The debt (USD, 1e18) liquidating `debtUsdWad` of it writes off: zero unless it seizes every unit, then all the
 * position's debt it doesn't repay. An estimate at the lens's values; `penaltyWad` as {@link seizedShareWad}
 */
export function writtenOffUsdWad(
  v: Pick<PositionView, "collateralUsdWad" | "debtUsdWad" | "penaltyWad">,
  debtUsdWad: bigint,
  penaltyWad: bigint = v.penaltyWad,
): bigint {
  return BigInt(
    core.writtenOffUsdWad({
      collateralUsdWad: v.collateralUsdWad.toString(),
      debtUsdWad: v.debtUsdWad.toString(),
      repaidUsdWad: debtUsdWad.toString(),
      penaltyWad: penaltyWad.toString(),
    }),
  );
}

/** The borrower's fees owed that go with `seizedShareWad` of its units, which the liquidator's redeem pays it */
export function seizedFees(
  v: Pick<PositionView, "feesOwed0" | "feesOwed1">,
  seizedShareWad: bigint,
): { fees0: bigint; fees1: bigint } {
  const fees = core.seizedFees({
    feesOwed: { token0: v.feesOwed0.toString(), token1: v.feesOwed1.toString() },
    seizedShareWad: seizedShareWad.toString(),
  });
  return { fees0: BigInt(fees.token0), fees1: BigInt(fees.token1) };
}

/**
 * The plan that repays one whole debt of an unhealthy position, redeems what it seizes and sells the other token for
 * the debt asset. The redeem and the swap carry minimums within `slippageBps`, so a price pushed around the
 * transaction can't take the liquidator's incentive. Give the debt its `penaltyWad` (`repayPenaltyWad`): without it
 * the position's is used, which is higher when its other debt is outside the pair with a higher penalty, and then the
 * minimums would be too high and the liquidation would revert
 */
export function liquidatePlan(
  v: PositionView,
  debt: { asset: Address; valueUsdWad: bigint; penaltyWad?: bigint },
  context: Pick<PlanContext, "route" | "quotes" | "wanted" | "slippageBps" | "swapFeeWad">,
): RouterPlan {
  const slippageBps = context.slippageBps.toString();
  const amounts = core.liquidationAmounts({
    position: {
      sqrtPaX96: v.sqrtPaX96.toString(),
      sqrtPbX96: v.sqrtPbX96.toString(),
      liquidity: v.liquidity.toString(),
      poolSqrtPriceX96: v.poolSqrtPriceX96.toString(),
      collateralUsdWad: v.collateralUsdWad.toString(),
      debtUsdWad: v.debtUsdWad.toString(),
      repaidUsdWad: debt.valueUsdWad.toString(),
      penaltyWad: (debt.penaltyWad ?? v.penaltyWad).toString(),
      repaid: sideOf(v, debt.asset),
    },
    slippageBps,
  });
  const plan = new RouterPlan()
    .liquidate(v.account, v.id, debt.asset, ALL)
    .redeem(v.id, ALL, BigInt(amounts.min0), BigInt(amounts.min1));

  const sellAmount = BigInt(amounts.sellAmount);
  if (sellAmount > 0n) {
    // The router sells all it holds of the token, which the redeem guarantees only down to its minimum
    const other = tokenOf(v, amounts.sell);
    const swap = { tokenIn: other, tokenOut: debt.asset, amountIn: sellAmount };
    const minOut = core.liquidationMinOut({
      amounts,
      quotedOut: quotedOut(context, swap)?.toString(),
      poolSqrtPriceX96: v.poolSqrtPriceX96.toString(),
      swapFeeWad: context.swapFeeWad.toString(),
      slippageBps,
    });
    plan.swap(other, debt.asset, ALL, BigInt(minOut), routeFor(context, swap));
  }
  return plan;
}
