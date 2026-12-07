import type { Address } from "viem";

/** A listed pool's market numbers. Everything past `indexed` is absent until the indexer has seen the pool */
export interface PoolStats {
  /** The pool's address (v3) or pool id (v4), lowercase */
  key: string;
  exchange: string;
  label: string;
  indexed: boolean;
  /** Token1 per token0, human units */
  price?: number;
  /** null for v4 (its PoolManager holds every pool's tokens together) */
  tvlUsd?: number | null;
  /**
   * The pool's in-range TVL: what its open positions holding the current tick are worth. Null while none does;
   * absent from an indexer older than December 2026
   */
  activeTvlUsd?: number | null;
  /** The pool's token balances behind the TVL (v3), token units as decimal strings */
  balance0?: string | null;
  balance1?: string | null;
  /** token1's USD price (the oracle's) */
  token1Usd?: number;
  volume24hUsd?: number;
  fees24hUsd?: number;
  swaps24h?: number;
  /** Seconds the volume, fees and swaps cover: 86400 once a full day is indexed */
  windowSeconds?: number;
  change24hPct?: number | null;
  /** Fees over TVL, annualized, as a fraction (0.25 = 25%) */
  feeApr?: number | null;
  /**
   * Fees over `activeTvlUsd`, annualized: what liquidity in range earns, the rate Fables' app quotes. Null without
   * liquidity in range; absent from an indexer older than December 2026
   */
  activeFeeApr?: number | null;
  /** Unix seconds */
  updatedAt?: number;
}

/** The liquidity staked in one range of a Fables pool */
export interface FablesStakedRange {
  tickLower: number;
  tickUpper: number;
  /** Liquidity, as a decimal string */
  staked: string;
}

/**
 * A Fables pool as the indexer read it from the chain a moment ago: its price, liquidity, claim fee, FABLES rate and
 * swap fee. `fablesPoolStateOf` makes the `FablesPoolState` of it that `fablesPoolState` reads from the chain
 */
export interface FablesPoolNow {
  /** As a decimal string */
  sqrtPriceX96: string;
  tick: number;
  /** All the pool's liquidity in range, as a decimal string */
  liquidity: string;
  /** Fables' claim fee on unstaked LPs' swap fees, in bps */
  claimFeeBps: number;
  /** The pool's share of a week's FABLES (1e18-scaled, a decimal string) in the last settled week, `epoch` */
  shareWad: string;
  epoch: string;
  /** The current week's FABLES for every pool together (base units, a decimal string) */
  budget: string;
  /** The swap fee now (pips), token0 for token1 and the other way; absent when the hook didn't answer */
  fees?: [number, number];
}

/** One OHLC candle: `time` is the bucket start (unix seconds), prices are token1 per token0 */
export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volumeUsd: number;
  /** The part of `volumeUsd` from swaps that sold token0 in (the rest sold token1) */
  volume0Usd: number;
  /** Token units sold in on each side */
  in0: number;
  in1: number;
  feesUsd: number;
  swaps: number;
}

/** One UTC day of a pool: `time` is the day's start (unix seconds) */
export interface PoolDay {
  time: number;
  /** At the day's start; today's is the live TVL */
  tvlUsd: number;
  /** token0's part of `tvlUsd` */
  tvl0Usd: number;
  /** The pool's token units */
  amount0: number;
  amount1: number;
  volumeUsd: number;
  feesUsd: number;
  /** The day's fees over its TVL, for a year of such days; null for today (still running) and a day without TVL */
  feeApr: number | null;
}

/** The candle sizes the indexer stores, in seconds: 1m, 5m, 15m, 1h, 4h, 1d, 1w */
export type CandleInterval = 60 | 300 | 900 | 3600 | 14_400 | 86_400 | 604_800;

/** A pool's liquidity profile around its price: bands of [tickLower, tickUpper, active liquidity as a decimal string], lowest first */
export interface LiquidityCurve {
  tick: number;
  segments: [number, number, string][];
  /** Unix seconds */
  updatedAt: number;
}

/** What a row of a pool's feed is */
export type FeedKind = "swap" | "add" | "remove";

/** One swap in a pool, or one liquidity change */
export interface PoolSwap {
  /** `${txHash}:${logIndex}` */
  id: string;
  /** Unix seconds */
  time: number;
  txHash: string;
  /** Missing from an indexer before liquidity changes were kept: a swap */
  kind?: FeedKind;
  /** Just-in-time liquidity: added and removed by one position in the same block */
  jit?: boolean;
  /** The swapper received token0 */
  buy0: boolean;
  /** Execution price, token1 per token0 */
  price: number;
  /** Token0 and token1 traded, or added / removed, in human units */
  amount0: number;
  amount1: number;
  /** What the swapper paid, or the liquidity's value, in USD */
  usd: number;
}

/** A wallet's positions in a pool held directly on the DEX, summed */
export interface PoolLp {
  owner: Address;
  positions: number;
  /** Of them, still holding liquidity */
  open: number;
  /** What its open positions hold now, at the pool's last price */
  valueUsd: number;
  depositedUsd: number;
  /** Fees paid out (collected), USD when collected */
  feesUsd: number;
  /** Fees earned and not collected yet, at the pool's last price */
  uncollectedFeesUsd?: number;
  /** Of the open positions, those in range at the pool's last price (earning fees); missing from older servers */
  inRange?: number;
  /** What those in range hold now, at the pool's last price */
  inRangeUsd?: number;
  /** Fables: FABLES earned on the pool's ranges since the first stake, claimed or not; missing from older servers */
  rewardsFables?: number;
  /** Their USD at DefiLlama's price; null while it can't be read, and then left out of the PnLs */
  rewardsUsd?: number | null;
  /** Value now plus uncollected fees and rewards plus withdrawn plus collected fees less deposited */
  pnlUsd: number;
  /** Against holding instead: value now plus all fees less the deposited tokens net of withdrawn ones at today's prices */
  lpPnlUsd?: number;
  /** Unix seconds its oldest open position in the pool opened; null with none open, missing from indexers before 2026-11-16 */
  openedAt?: number | null;
}

/** What `poolLps` orders by */
export type LpSort = "value" | "deposited" | "pnl" | "lppnl";
