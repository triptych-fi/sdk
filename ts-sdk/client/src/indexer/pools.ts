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
  /** The pool's sqrt price (Q96), as a decimal string; absent from an indexer older than December 2026 */
  sqrtPriceX96?: string;
  /**
   * What the pool paid each unit of liquidity in range over `feeGrowthSeconds`, in token0 and in token1 (base units,
   * times 2^128, as decimal strings), summed from its swaps: for `fullRangeApr` (`poolFeeGrowth` reads them). Null
   * until the indexer has seen a swap in the window; absent from an indexer older than December 2026
   */
  feeGrowth0X128?: string | null;
  feeGrowth1X128?: string | null;
  /** Seconds the fee growth covers: up to a day */
  feeGrowthSeconds?: number | null;
  /**
   * How far the pair moves on a typical day: the day's high over its low, less one (0.055 = 5.5%), the median of the
   * last 30 days in the pair's most-traded pool, so every pool of a pair has the same one. A range that wide either
   * side of the price holds a typical day's whole swing. Null without a full day of candles
   */
  dailySwing?: number | null;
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

/**
 * What a pool paid each unit of liquidity in range in one bucket of time (`PoolStats` has the same for the last day):
 * `time` is the bucket's start (unix seconds). `poolFeeGrowth` and `fullRangeApr` turn it into that bucket's APR
 */
export interface PoolFeeGrowthPoint {
  time: number;
  /** In token0 and in token1 (base units, times 2^128, as decimal strings) */
  feeGrowth0X128: string;
  feeGrowth1X128: string;
  /** The bucket's length; less for the last one, still running, and for the one the indexer's history starts in */
  feeGrowthSeconds: number;
  /** The pool's sqrt price (Q96) after the bucket's last swap, as a decimal string */
  sqrtPriceX96: string;
}

/** What a pool paid each unit of liquidity in range over one window of hours (`poolFeeGrowth` reads it) */
export interface FeeGrowthSpan {
  /** In token0 and in token1 (base units, times 2^128, as decimal strings); "0" with no swap in the window */
  feeGrowth0X128: string;
  feeGrowth1X128: string;
  /** The seconds it covers: the window, less for the last (still running), and 0 before the indexer's history */
  feeGrowthSeconds: number;
}

/**
 * One pool's fee growth in windows the caller picks (`indexer.feeGrowthOver`), oldest first: a range's fee APR is
 * `fullRangeApr` of one window, or `typicalFullRangeApr` of several, at the pool's price (`PoolStats.sqrtPriceX96`)
 */
export interface PoolFeeGrowthWindows {
  /** The pool, as `PoolStats.key` */
  key: string;
  windows: FeeGrowthSpan[];
}

/** The bucket sizes fee growth is served in, in seconds: 1h, 4h, 1d, 1w */
export type FeeGrowthInterval = 3600 | 14_400 | 86_400 | 604_800;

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

/** What global `lps` orders by */
export type GlobalLpSort = "value" | "fees" | "deposited" | "pnl" | "lppnl";

/** One pool an LP holds open liquidity in */
export interface GlobalLpPoolRef {
  key: string;
  dex: string;
  valueUsd: number;
}

/** Largest open position held by a wallet (used for price-vs-range history sparklines) */
export interface GlobalLpLeadPosition {
  pool: string;
  tickLower: number;
  tickUpper: number;
  openedAt: number;
  openPrice: number | null;
  valueUsd: number;
}

/** A wallet's open LP positions summed across all matching indexed pools */
export interface GlobalLpRow extends PoolLp {
  /** Collected fees + uncollected fees + rewards USD: what `sort: "fees"` orders by */
  totalFeesUsd: number;
  /** Pools this wallet holds open liquidity in, largest first */
  pools: GlobalLpPoolRef[];
  /** Largest open position across matching pools; absent on older servers */
  lead?: GlobalLpLeadPosition;
}

/** One page of the global LP leaderboard */
export interface GlobalLpsPage {
  rows: GlobalLpRow[];
  /** Total matching unique LP wallets across all pages */
  total: number;
  /** Indexed pools included in this snapshot/filter */
  poolCount: number;
  /** Unix seconds when the server's snapshot was computed */
  updatedAt: number;
}

/** Active range state filter for global LPs and positions */
export type RangeFilter = "in" | "out";

/** Concentration strategy bucket derived from a position's tick span */
export type RangeStrategy = "tight" | "active" | "wide" | "full";

/** Query options for `indexer.lps()` */
/** A period `lps` and `lpPositions` can show fees, PnL and vs holding over; "all" (the default) is since each opened */
export type LpPeriod = "24h" | "7d" | "30d" | "all";

export interface GlobalLpsFilter {
  /** Fees, PnL and vs holding over this period, and the order by them */
  period?: LpPeriod;
  sort?: GlobalLpSort;
  direction?: "asc" | "desc";
  limit?: number;
  offset?: number;
  inRange?: boolean;
  range?: RangeFilter;
  minValue?: number;
  maxValue?: number;
  beatingHold?: boolean;
  owners?: readonly string[];
  dex?: string | readonly string[];
  pools?: readonly string[];
  q?: string;
}

/** What global `lpPositions` orders by */
export type GlobalPositionSort = "value" | "apr" | "fees" | "pnl" | "lppnl";

/** A single open LP position (NFT or direct range) across all indexed pools */
export interface GlobalPositionRow {
  id: string;
  tokenId: string;
  owner: Address;
  pool: string;
  dex: string;
  tickLower: number;
  tickUpper: number;
  /** Geometric half-width percentage (±X%), or null for full-range positions */
  rangeWidthPct?: number | null;
  /** Concentration strategy bucket derived from tick span */
  strategy?: RangeStrategy;
  valueUsd: number;
  depositedUsd: number;
  feesUsd: number;
  uncollectedFeesUsd: number;
  /** Collected fees + uncollected fees + rewards USD: what `sort: "fees"` orders by */
  totalFeesUsd: number;
  rewardsUsd: number | null;
  pnlUsd: number;
  pnlPct: number;
  lpPnlUsd: number;
  /** Realized fee APR percentage from `@triptych-fi/sdk-core` `lpMetrics` */
  feeApr: number;
  inRange: boolean;
  staked: boolean;
  openedAt: number;
}

/**
 * vs holding over time, in USD: what open ranges are worth plus the fees they earned, less what the tokens put in
 * would be worth held. One position's, or the sum of a wallet's; evenly spaced, the last point now
 */
/** Open positions' history at evenly spaced times, each the sum over the positions (USD) */
export interface LpVsHoldHistory {
  /** Unix seconds */
  times: number[];
  vsHoldUsd: number[];
  /** Dollars made, fees counted when earned, as `pnlUsd` on a position */
  pnlUsd: number[];
  /** Fees and rewards earned so far */
  feesUsd: number[];
}

/** One page of the global LP positions list */
export interface GlobalPositionsPage {
  rows: GlobalPositionRow[];
  /** Total matching open LP positions across all pages */
  total: number;
  /** Indexed pools included in this snapshot/filter */
  poolCount: number;
  /** Unix seconds when the server's snapshot was computed */
  updatedAt: number;
}

/** Query options for `indexer.lpPositions()` */
export interface GlobalPositionsFilter {
  /** Fees, PnL, vs holding and Fee APR over this period, and the order by them */
  period?: LpPeriod;
  sort?: GlobalPositionSort;
  direction?: "asc" | "desc";
  limit?: number;
  offset?: number;
  inRange?: boolean;
  range?: RangeFilter;
  strategy?: RangeStrategy;
  minValue?: number;
  maxValue?: number;
  beatingHold?: boolean;
  owners?: readonly string[];
  dex?: string | readonly string[];
  pools?: readonly string[];
  q?: string;
}

/** One aggregated LP cohort bucket (by range width strategy or wallet capital tier) */
export interface CohortBucket {
  key: string;
  count: number;
  wallets: number;
  valueUsd: number;
  inRangeUsd: number;
  outOfRangeUsd: number;
  inRangeCount: number;
  feesUsd: number;
  pnlUsd: number;
  lpPnlUsd: number;
  beatingHoldCount: number;
  avgFeeApr: number;
}

/** Global LP market pulse and cohort rollups returned by `GET /lps/summary` */
export interface GlobalLpSummary {
  updatedAt: number;
  poolCount: number;
  walletCount: number;
  positionCount: number;
  totalValueUsd: number;
  inRangeUsd: number;
  outOfRangeUsd: number;
  inRangePositions: number;
  outOfRangePositions: number;
  totalFeesUsd: number;
  whalesCount: number;
  whalePositionsCount: number;
  beatingHoldWallets: number;
  beatingHoldPositions: number;
  strategies: CohortBucket[];
  tiers: CohortBucket[];
}
