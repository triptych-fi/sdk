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
  /** What is lent, with the interest to that block */
  lendingUsd: number;
}
