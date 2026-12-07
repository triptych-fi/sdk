/** One position's value inside a point: its size less its debt (none below zero) plus the fees it is owed */
export interface PositionValuePoint {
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
}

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
