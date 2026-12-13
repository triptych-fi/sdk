import * as core from "@triptych-fi/sdk-core";
import type { Address } from "viem";
import type { MarketView } from "../../client";
import { sqrtAt } from "../range";
import type { OpenInputs } from "./inputs";
import { borrowSplit, fromPerToken, perToken, pricedRange } from "./shared";

export function collateralInput(
  i: Pick<OpenInputs, "tickLower" | "tickUpper" | "pairView" | "decimals0" | "decimals1">,
  liquidity = 0n,
): core.CollateralInput {
  return {
    sqrtPaX96: sqrtAt(i.tickLower).toString(),
    sqrtPbX96: sqrtAt(i.tickUpper).toString(),
    liquidity: liquidity.toString(),
    token0: {
      priceWad: i.pairView.price0Wad.toString(),
      decimals: i.decimals0,
      sigmaWad: i.pairView.sigma0Wad.toString(),
    },
    token1: {
      priceWad: i.pairView.price1Wad.toString(),
      decimals: i.decimals1,
      sigmaWad: i.pairView.sigma1Wad.toString(),
    },
  };
}

/** A liquidation penalty (1e18) with the 2% safety buffer every "max" the SDK offers keeps, as the core's string */
export const bufferedPenalty = (penaltyWad: bigint): string => core.bufferedPenalty(penaltyWad.toString());

/** The borrow index's scale (`RAY`): a principal of 1 owes 1 at this index */
const RAY = 10n ** 27n;

/**
 * A market's totals as the core's `Market`, for previews (no time has passed, so the accrual fields are zero): its
 * principal and its index with interest to now, as the lens reads them
 */
export function bookOf(m: MarketView | undefined): core.Market {
  return {
    totalSupplyAssets: (m?.supplyAssets ?? 0n).toString(),
    totalBorrowPrincipal: (m?.borrowPrincipal ?? 0n).toString(),
    borrowIndex: (m?.borrowIndex ?? RAY).toString(),
    lastAccrual: "0",
    reserveFactorWad: (m?.reserveFactorWad ?? 0n).toString(),
    rateAtTarget: "0",
  };
}

/** Margin value in USD (WAD) */
export function marginUsd(i: OpenInputs): bigint {
  return BigInt(core.marginUsd({ prices: pricedRange(i).prices, margin: perToken(i.margin0, i.margin1) }));
}

/**
 * What an open borrows, in token units, before the opening fee: the margin's value times (leverage - 1), split by
 * `i.borrow`. `"pair"` splits it in the ratio the range holds at `splitSqrtPriceX96` (default: the pool price)
 */
export function borrowAmounts(
  i: OpenInputs,
  splitSqrtPriceX96: bigint = i.poolSqrtPriceX96 ?? i.pairView.oracleSqrtPriceX96,
): { debt0: bigint; debt1: bigint } {
  return fromPerToken(
    core.borrowAmounts({
      range: pricedRange(i),
      margin: perToken(i.margin0, i.margin1),
      leverageWad: i.leverageWad.toString(),
      borrow: borrowSplit(i.borrow),
      splitSqrtPriceX96: splitSqrtPriceX96.toString(),
    }),
  );
}

/** The share of the range's value held in token0 at a price, in bps (fractional): what "pair" borrows; null for an empty range */
export function pairToken0Bps(
  i: Pick<OpenInputs, "tickLower" | "tickUpper" | "pairView" | "decimals0" | "decimals1" | "poolSqrtPriceX96">,
  splitSqrtPriceX96: bigint = i.poolSqrtPriceX96 ?? i.pairView.oracleSqrtPriceX96,
): number | null {
  const share = core.pairToken0Share({ range: pricedRange(i), sqrtPriceX96: splitSqrtPriceX96.toString() });
  return share === undefined ? null : Number(BigInt(share)) / 1e6;
}

function openParams(i: OpenInputs, debts = borrowAmounts(i)): core.OpenParams {
  const { debt0, debt1 } = debts;
  let deposit = perToken(i.margin0, i.margin1);
  let swap = i.swap;
  if (!swap && i.poolSqrtPriceX96) {
    const { sqrtPaX96, sqrtPbX96 } = pricedRange(i);
    deposit = core.fitToRange({ sqrtPaX96, sqrtPbX96, sqrtPriceX96: i.poolSqrtPriceX96.toString(), amounts: deposit });
    swap = true;
  }
  const market = (token: Address) => bookOf(i.markets?.find((m) => m.asset.toLowerCase() === token.toLowerCase()));
  const borrows: core.OpenBorrow[] = [];
  if (debt0 > 0n) borrows.push({ asset: "token0", amount: debt0.toString(), market: market(i.pair.token0) });
  if (debt1 > 0n) borrows.push({ asset: "token1", amount: debt1.toString(), market: market(i.pair.token1) });
  return {
    collateral: collateralInput(i),
    deposit0: deposit.token0,
    deposit1: deposit.token1,
    borrows,
    swap,
    penaltyWad: i.pairView.penaltyWad.toString(),
    borrowFeeWad: i.borrowFeeWad.toString(),
  };
}

/** The preview without liquidation prices; pass `debts` when `borrowAmounts(i)` is already computed */
export function previewSummary(i: OpenInputs, debts?: { debt0: bigint; debt1: bigint }): core.OpenSummary {
  return core.previewOpenSummary(openParams(i, debts));
}

/** Where the opened position would get liquidated: the USD price (1e18) of the pair's more volatile token, below and above its price now */
export function previewLiquidation(i: OpenInputs, debts?: { debt0: bigint; debt1: bigint }): core.LiquidationPrices {
  return core.openLiquidationPrices(openParams(i, debts));
}
