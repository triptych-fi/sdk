import * as core from "@triptych-fi/sdk-core";
import { maxBigInt } from "../router";

/** A market's yearly rates (WAD, 1e18 = 100%) at a utilization */
export interface MarketAprs {
  utilizationWad: bigint;
  /** What borrowers pay */
  borrowAprWad: bigint;
  /** What lenders earn: the borrow rate on the lent part, less the reserve factor */
  supplyAprWad: bigint;
}

const aprs = (a: core.MarketAprs): MarketAprs => ({
  utilizationWad: BigInt(a.utilizationWad),
  borrowAprWad: BigInt(a.borrowAprWad),
  supplyAprWad: BigInt(a.supplyAprWad),
});

/** Borrows over cash plus borrows (WAD), rounded down; 0 for an empty market */
export const utilizationOf = (cash: bigint, borrows: bigint): bigint =>
  BigInt(core.utilization(cash.toString(), borrows.toString()));

/** A market's rates at `utilizationWad`: the contract's adaptive curve around its yearly rate at target */
export function marketAprs(rateAtTargetAprWad: bigint, reserveFactorWad: bigint, utilizationWad: bigint): MarketAprs {
  return aprs(
    core.marketAprs({
      rateAtTargetAprWad: rateAtTargetAprWad.toString(),
      reserveFactorWad: reserveFactorWad.toString(),
      utilizationWad: utilizationWad.toString(),
    }),
  );
}

/** A market's rates after its cash moves by `cashDelta`: a supply adds, a withdrawal or a borrow takes (never under 0) */
export function marketAprsAfter(
  market: { cash: bigint; borrowAssets: bigint; rateAtTargetAprWad: bigint; reserveFactorWad: bigint },
  cashDelta: bigint,
): MarketAprs {
  return aprs(
    core.marketAprsAfter({
      cash: market.cash.toString(),
      borrows: market.borrowAssets.toString(),
      rateAtTargetAprWad: market.rateAtTargetAprWad.toString(),
      reserveFactorWad: market.reserveFactorWad.toString(),
      cashAdded: maxBigInt(cashDelta, 0n).toString(),
      cashTaken: (cashDelta < 0n ? -cashDelta : 0n).toString(),
    }),
  );
}

/**
 * A debt grown by the interest `elapsedSeconds` add after its read, as the contract accrues it: its market's rate
 * adapting at its utilization, or without `market` the debt's yearly rate at the read
 */
export function accrueDebt(
  debt: { assets: bigint; valueUsdWad: bigint; borrowAprWad: bigint },
  market: { rateAtTargetAprWad: bigint; utilizationWad: bigint } | undefined,
  elapsedSeconds: number,
): { assets: bigint; valueUsdWad: bigint } {
  const grown = core.accrueDebt({
    rate: {
      borrowAprWad: debt.borrowAprWad.toString(),
      rateAtTargetAprWad: market?.rateAtTargetAprWad.toString(),
      utilizationWad: (market?.utilizationWad ?? 0n).toString(),
    },
    elapsed: Math.max(0, Math.floor(elapsedSeconds)).toString(),
    assets: debt.assets.toString(),
    valueUsdWad: debt.valueUsdWad.toString(),
  });
  return { assets: BigInt(grown.assets), valueUsdWad: BigInt(grown.valueUsdWad) };
}

/** The utilization the rate at target applies at (`Market.TARGET_UTILIZATION`): 90% */
export const TARGET_UTILIZATION_WAD = 900_000_000_000_000_000n;

/** What a borrow of `assets` owes: the assets plus their opening fee, rounded up as the contract charges it */
export const debtWithFee = (assets: bigint, borrowFeeWad: bigint): bigint =>
  BigInt(core.debtWithFee(assets.toString(), borrowFeeWad.toString()));

/** The opening fee on a borrow of `assets`, rounded up as the contract charges it */
export const borrowFee = (assets: bigint, borrowFeeWad: bigint): bigint =>
  BigInt(core.borrowFee(assets.toString(), borrowFeeWad.toString()));
