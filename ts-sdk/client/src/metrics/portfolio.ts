import * as core from "@triptych-fi/sdk-core";
import { lenderTotals } from "./lending";

/** One position, as its mark (`markPosition`) and the lens value it */
export interface SummaryPosition {
  /** Its size (USD, WAD) */
  sizeUsdWad: bigint;
  /** Size less debt; negative once the debt is worth more */
  equityUsdWad: bigint;
  debtUsdWad: bigint;
  /** Fees it has earned and not collected */
  feesUsdWad: bigint;
  /** Its health (WAD, 1e18 = 1, where liquidation starts); ignored without debt */
  healthWad: bigint;
  /** Whether the pool price is inside its range */
  inRange: boolean;
}

/** An account's positions added up */
export interface PositionsSummary {
  count: number;
  /** How many have the pool price inside their range */
  inRange: number;
  /** Their margin (USD, WAD): each position's equity, none counted below zero */
  marginUsdWad: bigint;
  sizeUsdWad: bigint;
  debtUsdWad: bigint;
  /** Their uncollected fees */
  feesUsdWad: bigint;
  /** Size over margin (WAD, 1e18 = 1x); 0 without margin */
  leverageWad: bigint;
  /** The lowest health among the positions with debt; null when none has any */
  minHealthWad: bigint | null;
}

/**
 * An account's positions as one line, for a portfolio page or a bot's status: margin, size, debt, uncollected fees,
 * the leverage of the whole and its weakest health
 */
export function positionsSummary(positions: readonly SummaryPosition[]): PositionsSummary {
  const total = core.positionsSummary({
    positions: positions.map((p) => ({
      sizeUsdWad: p.sizeUsdWad.toString(),
      equityUsdWad: p.equityUsdWad.toString(),
      debtUsdWad: p.debtUsdWad.toString(),
      feesUsdWad: p.feesUsdWad.toString(),
      healthWad: p.healthWad.toString(),
      inRange: p.inRange,
    })),
  });
  return {
    count: total.count,
    inRange: total.inRange,
    marginUsdWad: BigInt(total.marginUsdWad),
    sizeUsdWad: BigInt(total.sizeUsdWad),
    debtUsdWad: BigInt(total.debtUsdWad),
    feesUsdWad: BigInt(total.feesUsdWad),
    leverageWad: BigInt(total.leverageWad),
    minHealthWad: total.minHealthWad === undefined ? null : BigInt(total.minHealthWad),
  };
}

/** One position's part in an account's value (USD, WAD): its mark's figures */
export interface NetValuePosition {
  /** Size less debt; negative once the debt is worth more */
  equityUsdWad: bigint;
  debtUsdWad: bigint;
  /** Fees it has earned and not collected */
  feesUsdWad: bigint;
  /** Rewards it has earned and not claimed; leave out while they have no price */
  rewardsUsdWad?: bigint | null;
}

/** What an account holds in the protocol (USD, WAD) */
export interface AccountNetValue {
  /** Its positions' margin: each one's equity, none counted below zero */
  marginUsdWad: bigint;
  /** Fees and rewards its positions have earned and not collected */
  pendingUsdWad: bigint;
  /** Its positions in all: margin and what is pending */
  lpsUsdWad: bigint;
  /** What its positions owe (already taken off the margin) */
  borrowedUsdWad: bigint;
  /** What it has supplied to lending markets */
  lendingUsdWad: bigint;
  /** Everything: positions and lending */
  netUsdWad: bigint;
}

/**
 * An account's net value, for a portfolio page or a wallet menu: its positions' margin with their uncollected fees and
 * rewards and what it lends. `lending` takes one entry per lending deployment (its
 * `client.lender(account)` and `client.markets()`), added up by `lenderTotals`
 */
export function accountNetValue(account: {
  positions: readonly NetValuePosition[];
  lending?: readonly { lenders: Parameters<typeof lenderTotals>[0]; markets: Parameters<typeof lenderTotals>[1] }[];
}): AccountNetValue {
  const total = core.accountNetValue({
    positions: account.positions.map((p) => ({
      equityUsdWad: p.equityUsdWad.toString(),
      debtUsdWad: p.debtUsdWad.toString(),
      feesUsdWad: p.feesUsdWad.toString(),
      rewardsUsdWad: (p.rewardsUsdWad ?? 0n).toString(),
    })),
    lendingUsdWad: (account.lending ?? []).map(({ lenders, markets }) =>
      lenderTotals(lenders, markets).suppliedUsdWad.toString(),
    ),
  });
  return {
    marginUsdWad: BigInt(total.marginUsdWad),
    pendingUsdWad: BigInt(total.pendingUsdWad),
    lpsUsdWad: BigInt(total.lpsUsdWad),
    borrowedUsdWad: BigInt(total.borrowedUsdWad),
    lendingUsdWad: BigInt(total.lendingUsdWad),
    netUsdWad: BigInt(total.netUsdWad),
  };
}

/**
 * The share of a price history (0 to 1) a range held the price: each step between two points counts for its time when
 * the price at its end is in `[lower, upper)`. `points` are `[time, price]`, oldest first (a pool's candle closes since
 * the position opened); 0 without two points
 */
export function timeInRange(points: readonly (readonly [number, number])[], lower: number, upper: number): number {
  const times = Float64Array.from(points, (point) => point[0]);
  const prices = Float64Array.from(points, (point) => point[1]);
  return core.timeInRange(times, prices, lower, upper);
}
