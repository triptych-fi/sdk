import type { Address } from "viem";

/**
 * An account's lender shares in one market as last indexed, decimal strings. Interest earned to date =
 * `earnedAssets` + `shares` × (live rate − `lastRate`) / 1e36, the live rate being assets per 1e36 shares now
 */
export interface LenderFlow {
  /** The market's set: a deployment's `setKey` ("core" for the DEXes that share Core) */
  deployment: string;
  asset: string;
  shares: string;
  /** Assets per 1e36 shares at the account's last change */
  lastRate: string;
  /** Interest booked by then, in asset units */
  earnedAssets: string;
}

/** One lender share movement. Amounts are decimal strings of raw units */
export interface LendEvent {
  /** The market's set: a deployment's `setKey` */
  deployment: string;
  asset: Address;
  kind: "supply" | "withdraw" | "transfer_in" | "transfer_out";
  shares: string;
  assets: string;
  /** Its USD value then */
  usd: number;
  /** The interest booked to the account in that market after it */
  earnedAssets: string;
  /** The shares the account holds after it */
  sharesAfter: string;
  txHash: string;
  /** Unix seconds */
  timestamp: number;
}

/** One point of a lending market's history. Rates are fractions per year (0.05 = 5%) */
export interface MarketPoint {
  /** The bucket's start, unix seconds */
  time: number;
  /** Raw units, decimal strings */
  supplyAssets: string;
  borrowAssets: string;
  utilization: number;
  supplyApr: number;
  borrowApr: number;
  /** The adaptive curve's rate at its 90% utilization target */
  rateAtTargetApr: number;
  priceUsd: number;
}

/** Bad debt a market has written off */
export interface BadDebt {
  /** The market's set: a deployment's `setKey` */
  deployment: string;
  asset: string;
  /** In the asset's raw units, decimal string */
  badDebtAssets: string;
}
