import type { Address } from "viem";

/** What a trade did to a position */
export type TradeKind =
  | "open"
  | "add_margin"
  | "leverage_up"
  | "compound"
  | "borrow"
  | "remove_margin"
  | "leverage_down"
  | "repay"
  | "close"
  | "liquidation"
  | "collect"
  | "claim";

/** One change to a Triptych position, as it happened */
export interface Trade {
  id: string;
  /** The deployment's key, which is its exchange's ("uniswap-v3") */
  deployment: string;
  pairKey: string | null;
  /**
   * The pool the position sits in, as its adapter names it: a v4 pool id, or a v3 pool's address left-padded
   * to 32 bytes; lowercase. It tells a pair's pools apart where `pairKey` can't (the Uniswap v4 adapter serves a
   * pair's hookless pools and its hooked ones under one key). Null before the indexer read it; absent from an older indexer
   */
  pool?: string | null;
  /** A Uniswap v4 position's pool hook (the zero address for none), lowercase; null on other adapters and before the indexer read it */
  hooks?: string | null;
  /** The position's range as sqrt prices (Q64.96, decimal strings); null before the indexer read it, absent from an older indexer */
  sqrtPaX96?: string | null;
  sqrtPbX96?: string | null;
  positionId: string;
  account: string;
  kind: TradeKind;
  /** Which way the position leans on token0 (long: it gains when token0 rises) */
  side: "long" | "short" | "balanced" | null;
  sizeUsd: number;
  leverage: number | null;
  /** Pool price, token1 per token0 */
  price: number | null;
  /** USD the account put into the position in this trade (negative: took out) */
  netInUsd: number;
  /** Realized PnL when the trade ended the position */
  pnlUsd: number | null;
  pnlPct: number | null;
  /** Fees the trade collected or compounded (a close's included), USD as of its block; absent from an older indexer */
  feesEarnedUsd?: number;
  /** A liquidation: USD of collateral it took (debt repaid plus the penalty) */
  seizedUsd?: number | null;
  /** A liquidation: USD of the owner's margin it cost (the penalty); not in pnlUsd, which the ending close counts */
  lossUsd?: number | null;
  /** A claim: the reward token paid (18 decimals) and its USD (null while it can't be priced) */
  rewards?: string;
  rewardsUsd?: number | null;
  txHash: string;
  /** The trade's block; absent from an older indexer */
  blockNumber?: number;
  /** Unix seconds */
  timestamp: number;
}

/** Where the next page of `indexer.trades` starts: after this trade. Null from an older indexer (no `blockNumber`) */
export const tradeCursor = (trade: Trade): string | null =>
  trade.blockNumber === undefined ? null : `${trade.blockNumber}:${trade.id}`;

/**
 * An open position, or one holder's part of it (a position split between holders is an entry each): its range,
 * liquidity and debts as of the last indexed change. Value it at the pool's price now (`openByMarket`)
 */
export interface OpenPositionRow {
  deployment: string;
  /** Decimal string */
  positionId: string;
  /** The pool it sits in and its hook: see `Trade.pool` and `Trade.hooks` */
  pool: string | null;
  hooks: string | null;
  /** The holder, lowercase */
  account: Address;
  pairKey: string | null;
  token0: Address | null;
  token1: Address | null;
  /** Decimal strings */
  sqrtPaX96: string;
  sqrtPbX96: string;
  liquidity: string;
  /** What it owes (`assets`: a decimal string) */
  debts: { asset: Address; assets: string }[];
}

/**
 * A position's cash flows: USD put in and taken out since it opened, each valued when it moved. With the position's
 * live value: PnL = value now + `withdrawnUsd` − `depositedUsd`
 */
export interface PositionFlow {
  deployment: string;
  positionId: string;
  /** The pool the position sits in and its hook: see `Trade.pool` and `Trade.hooks` */
  pool?: string | null;
  hooks?: string | null;
  depositedUsd: number;
  withdrawnUsd: number;
  /** The part of `withdrawnUsd` that was collected fees: the rest is liquidity taken out (absent from an older indexer) */
  feesWithdrawnUsd?: number;
  /** Fees collected or compounded so far (pending ones are read live) */
  feesEarnedUsd: number;
  /** ... in raw units of the pair's token0 and token1 (decimal strings) */
  feesEarned0: string;
  feesEarned1: string;
  closed: boolean;
  /** keccak256(adapter, token0, token1), lowercase (null before the indexer saw the open) */
  pairKey: string | null;
  /** The pool price right after the open (decimal string), the entry price */
  entrySqrtPriceX96: string | null;
  /** The pair's quote token in USD at the opening block */
  entryQuoteUsd: number | null;
  openedBlock?: string | null;
  /** Unix seconds */
  openedAt?: number | null;
  openTx?: string | null;
  openLogIndex?: number | null;
  /** Rewards the adapter paid the owner (decimal string) */
  rewardsClaimed?: string;
  /** Margin put in by the opening transaction: [token (lowercase), amount (decimal string)] */
  entryDeposits?: [string, string][] | null;
  /** Borrowed less repaid, per asset: [asset (lowercase), signed amount (decimal string)] */
  borrowedNet?: [string, string][] | null;
  /**
   * The fee each borrow charged, summed per asset: [asset (lowercase), amount (decimal string)]. It joins the debt and
   * never reaches the borrower, so `borrowedNet` leaves it out; absent from an indexer older than it
   */
  borrowFees?: [string, string][] | null;
  /**
   * The account's token ledger in the position (decimal strings, pair tokens): liquidity added (opens, increases,
   * units received in a liquidation) and taken out (redeems, fees paid out, and of units seized the part that paid the
   * debt: the penalty stays in, a loss). See `tokenFlows`
   */
  added0?: string;
  added1?: string;
  removed0?: string;
  removed1?: string;
}

/** A position an account holds. The position manager (ERC-6909) cannot list an account's ids on chain: this is where they come from */
export interface HeldPosition {
  deployment: string;
  /** The position manager, lowercase */
  positionManager: string;
  positionId: string;
  /** Decimal string */
  units: string;
}

/** A smart account and the wallet that owns it (ZeroDev's ECDSA validator registered them) */
export interface TradingAccount {
  /** The smart account, lowercase: positions and trades made through it are under this address */
  account: string;
  /** The wallet that controls it, lowercase */
  owner: string;
  /** Unix seconds */
  registeredAt: number;
}

/** A position an account was liquidated in, held or not: what it earned before stays its own (see `leftover`) */
export interface LiquidatedPosition {
  deployment: string;
  /** The position manager, lowercase */
  positionManager: string;
  positionId: string;
}

/** An open position with debt, as last indexed (`GET /borrowers`) */
export interface Borrower {
  deployment: string;
  /** Decimal string */
  positionId: string;
  /** The position's owner, lowercase */
  account: Address;
  pairKey: string | null;
  token0: Address | null;
  token1: Address | null;
  /** Decimal strings */
  sqrtPaX96: string;
  sqrtPbX96: string;
  liquidity: string;
  /** Debts as of the last indexed change (`principal` and `assets` are decimal strings) */
  debts: { asset: Address; principal: string; assets: string; usd: number }[];
  collateralUsd: number;
  debtUsd: number;
  /** Health as of the last indexed change; null when unpriced */
  health: number | null;
  /** Unix seconds */
  updatedAt: number;
}

/** One point of a top account's leaderboard curve */
export interface LeaderboardPoint {
  /** Unix seconds */
  time: number;
  value: number;
}

/** One account's row returned by `GET /leaderboard` */
export interface LeaderboardRow {
  rank: number;
  account: string;
  feesEarnedUsd: number;
  pnlUsd: number;
  closed: number;
  closedInProfit: number;
  profitShare: number | null;
  trades: number;
  volumeUsd: number;
  topPairs: string[];
  style: "balanced" | "long" | "short" | null;
  curve: LeaderboardPoint[];
}

/** One page returned by `GET /leaderboard` */
export interface LeaderboardPage {
  leaders: LeaderboardRow[];
  total: number;
  totals: {
    trades: number;
    volumeUsd: number;
    feesEarnedUsd: number;
    liquidations: number;
    accounts: number;
  };
}

/** Query options for `indexer.leaderboard()` */
export interface LeaderboardFilter {
  since?: number;
  order?: "feesEarned" | "pnl";
  limit?: number;
  offset?: number;
  deployment?: string;
  pairKeys?: readonly string[];
  q?: string;
}
