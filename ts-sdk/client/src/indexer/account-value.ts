import type { PositionFlow } from "./positions";

/** One position's value inside a point: its size less its debt (none below zero) plus the fees it is owed */
export interface PositionValuePoint {
  /** Holder of this share. Older indexers omit it. */
  account?: string;
  /** The deployment's key, which is its exchange's ("uniswap-v3"), as on a `Trade` */
  deployment: string;
  /** A decimal string, as on a `Trade` */
  positionId: string;
  usd: number;
  /**
   * Its liquidity's value and what it owed: its leverage then is `sizeUsd / (sizeUsd - debtUsd)`. Absent on a point
   * the indexer wrote before it kept them
   */
  sizeUsd?: number;
  debtUsd?: number;
  /** Token0's and token1's USD price it was valued at. Absent on a point the indexer wrote before it kept them */
  usd0?: number;
  usd1?: number;
  /**
   * The holder's token ledger in the position as of the point's block: with the two prices, what holding those
   * tokens was worth then (`tokenFlows` reads it as it reads a `PositionFlow`). Absent where the ledger moved after
   * the block: the indexer keeps only its running total, so an older state can't be read back
   */
  ledger?: PositionLedger;
}

/** A position's token ledger: the fields of a `PositionFlow` that `tokenFlows` reads */
export type PositionLedger = Required<
  Pick<PositionFlow, "added0" | "added1" | "removed0" | "removed1" | "borrowedNet" | "borrowFees">
>;

/** What is lent in one market inside a point, with the interest to that block */
export interface MarketValuePoint {
  /** The market's set: a deployment's `setKey`, as on a `LendEvent` */
  deployment: string;
  /** The token lent, lowercase */
  asset: string;
  usd: number;
}

/**
 * What accounts held in the protocol at one block, in USD: one point of the net value chart. The indexer read it from
 * the chain at that block; it is never worked out from deposits and withdrawals
 */
export interface AccountValuePoint {
  blockNumber: number;
  /** Unix seconds */
  timestamp: number;
  /** Positions, at their pools' prices: each one's size less its debt (none below zero) plus the fees it is owed */
  lpsUsd: number;
  /**
   * What `lpsUsd` is made of, position by position. Empty on a point the indexer wrote before it kept them; absent
   * from an older indexer
   */
  positions?: PositionValuePoint[];
  /** What is lent, with the interest to that block */
  lendingUsd: number;
  /** What `lendingUsd` is made of, market by market. Empty or absent as `positions` is */
  markets?: MarketValuePoint[];
}
