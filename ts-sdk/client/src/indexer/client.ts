import type { Address } from "viem";
import { TriptychError } from "../errors";
import type { AccountValuePoint } from "./account-value";
import type { BadDebt, LendEvent, LenderFlow, MarketPoint } from "./lending";
import type {
  Candle,
  CandleInterval,
  FablesPoolNow,
  FablesStakedRange,
  FeeGrowthInterval,
  GlobalLpSummary,
  GlobalLpsFilter,
  GlobalLpsPage,
  GlobalPositionsFilter,
  GlobalPositionsPage,
  LiquidityCurve,
  LpSort,
  LpVsHoldHistory,
  PoolDay,
  PoolFeeGrowthPoint,
  PoolFeeGrowthWindows,
  PoolLp,
  PoolStats,
  PoolSwap,
} from "./pools";
import {
  type Borrower,
  type HeldPosition,
  type LeaderboardFilter,
  type LeaderboardPage,
  type LiquidatedPosition,
  type OpenPositionRow,
  type PositionFlow,
  type Trade,
  type TradingAccount,
  tradeCursor,
} from "./positions";
import type { DeploymentTvl, ProtocolDay } from "./protocol";

/**
 * Where the indexer lives and how to reach it. The indexer is the protocol's history: what the chain cannot answer in
 * one call (which positions an account holds, what it paid in, candles, trades). Nothing that signs depends on it.
 */
export interface IndexerConfig {
  /** The indexer's base URL, e.g. `https://indexer.example.com` */
  url: string;
  /** A `fetch` to use instead of the global one (a server-side proxy, a test double) */
  fetch?: typeof fetch;
  /** Gives up on a request after this long. Default 15,000 ms */
  timeoutMs?: number;
}

/** How far the indexer has read the chain */
export interface IndexerStatus {
  /** The last block indexed */
  block: bigint;
  /** That block's time, unix seconds */
  timestamp: number;
}

type Query = Record<string, string | number | boolean | undefined>;

/** What `indexer.trades` narrows to */
export interface TradesFilter {
  account?: string;
  deployment?: string;
  pairKey?: string;
  /** Only trades at or after this time, unix seconds */
  since?: number;
  /** Start after this trade (`tradeCursor`): the next page */
  before?: string;
  /** Default 50, at most 1000 */
  limit?: number;
}

/** A pool address (20 bytes: v3) or pool id (32 bytes: v4) */
const POOL_KEY = /^0x([0-9a-fA-F]{40}|[0-9a-fA-F]{64})$/;

/**
 * A typed client for the Triptych indexer's REST API. Amounts too large for a JSON number come as decimal strings
 * (`BigInt(x)` them); USD figures and prices are plain numbers.
 *
 * Every method throws `TriptychError` `INDEXER_UNAVAILABLE` when the indexer cannot be reached or answers with an
 * error, so a caller can fall back (the chain is always the source of truth for live state), and `INVALID_INPUT`
 * when a pool key is neither a 20-byte address nor a 32-byte pool id.
 *
 * @example
 * const indexer = createIndexerClient({ url: "https://indexer.example.com" });
 * const ids = await positionIds(indexer, triptych, account);
 * const flows = await indexer.flows(account);
 */
export function createIndexerClient(config: IndexerConfig) {
  const base = config.url.replace(/\/+$/, "");
  const send = config.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const timeoutMs = config.timeoutMs ?? 15_000;

  /** GET `path` with `query` (undefined values left out) and parse the JSON answer. For endpoints this client has no method for */
  async function get<T>(path: string, query: Query = {}): Promise<T> {
    const search = new URLSearchParams();
    for (const [name, value] of Object.entries(query)) if (value !== undefined) search.set(name, String(value));
    const target = `${base}${path}${search.size ? `?${search}` : ""}`;
    let response: Response;
    try {
      response = await send(target, { signal: AbortSignal.timeout(timeoutMs) });
    } catch (cause) {
      throw new TriptychError("INDEXER_UNAVAILABLE", "The indexer could not be reached", { path }, { cause });
    }
    if (!response.ok)
      throw new TriptychError("INDEXER_UNAVAILABLE", `The indexer answered ${response.status}`, {
        path,
        status: response.status,
      });
    try {
      return (await response.json()) as T;
    } catch (cause) {
      throw new TriptychError("INDEXER_UNAVAILABLE", "The indexer's answer was not JSON", { path }, { cause });
    }
  }

  const address = (account: string) => account.toLowerCase();
  const poolKey = (pool: string) => {
    if (!POOL_KEY.test(pool))
      throw new TriptychError("INVALID_INPUT", "Pool must be an address (20 bytes) or pool id (32 bytes)", { pool });
    return pool.toLowerCase();
  };
  const poolGet = async <T>(pool: string, suffix: string, query?: Query): Promise<T> =>
    get<T>(`/pools/${poolKey(pool)}${suffix}`, query);

  /** How far the indexer has read; null before it indexed its first block */
  async function status(): Promise<IndexerStatus | null> {
    const chains = Object.values(
      await get<Record<string, { block?: { number?: number; timestamp?: number } }>>("/status"),
    );
    const block = chains[0]?.block;
    return block?.number === undefined ? null : { block: BigInt(block.number), timestamp: block.timestamp ?? 0 };
  }

  /**
   * Waits until the indexer has read `block` (pass the block of a transaction just mined, so what follows sees it).
   * Returns whether it got there within `timeoutMs` (default 10,000); the caller decides what a slow indexer means
   */
  async function waitUntilIndexed(
    block: bigint,
    options: { timeoutMs?: number; pollMs?: number } = {},
  ): Promise<boolean> {
    const until = Date.now() + (options.timeoutMs ?? 10_000);
    for (;;) {
      const now = await status();
      if (now && now.block >= block) return true;
      if (Date.now() >= until) return false;
      await new Promise((resolve) => setTimeout(resolve, options.pollMs ?? 1_000));
    }
  }

  return {
    /** The base URL requests go to */
    url: base,
    get,
    status,
    waitUntilIndexed,

    /** Every listed pool with its price, TVL and 24h volume, fees and change */
    pools: () => get<PoolStats[]>("/pools"),

    /**
     * A pool's candles, oldest first: the latest `limit` (default 300, at most 1000), or the page ending just before
     * `before` (unix seconds). Buckets without a swap come back flat at the last close
     */
    candles: (pool: string, options: { interval?: CandleInterval; limit?: number; before?: number } = {}) =>
      poolGet<Candle[]>(pool, "/candles", options),

    /** A pool's days, oldest first: TVL, volume, fees and fee APR for the latest `limit` (default 90, at most 365) */
    days: (pool: string, options: { limit?: number } = {}) => poolGet<PoolDay[]>(pool, "/days", options),

    /**
     * A pool's fee growth, oldest first: what it paid each unit of liquidity in range in each of the latest `limit`
     * buckets (default 168, at most 1000) of `interval` seconds (default an hour), with the price after each. A
     * range's fee APR over time: `fullRangeApr` of each point, times the range's `concentration`
     */
    feeGrowth: (pool: string, options: { interval?: FeeGrowthInterval; limit?: number } = {}) =>
      poolGet<PoolFeeGrowthPoint[]>(pool, "/fee-growth", options),

    /**
     * What every listed pool paid each unit of liquidity in range in each of its last `count` windows (default 1) of
     * `hours` (default 24), oldest first, the last ending now; at most 720 hours in all. A range's fee APR over them:
     * `poolFeeGrowth` of each, then `fullRangeApr` or `typicalFullRangeApr`. Empty while the indexer stores none
     *
     * @example
     * const days = await indexer.feeGrowthOver({ hours: 24, count: 7 });
     */
    feeGrowthOver: (options: { hours?: number; count?: number } = {}) =>
      get<PoolFeeGrowthWindows[]>("/fee-growth", options),

    /** A pool's latest swaps (`kind: "swap"`, the default) or liquidity changes (`"liquidity"`), newest first; `limit` default 50, at most 200 */
    swaps: (pool: string, options: { kind?: "swap" | "liquidity"; limit?: number } = {}) =>
      poolGet<PoolSwap[]>(pool, "/swaps", options),

    /** A pool's liquidity profile around its price (refreshed every few minutes); null when there is none yet */
    liquidity: async (pool: string) => get<LiquidityCurve | null>("/liquidity", { pool: poolKey(pool) }),

    /** A pool's largest direct liquidity providers by `sort` (default "value"); `limit` default 25, at most 100; `openOnly` leaves out wallets with nothing left */
    poolLps: (
      pool: string,
      options: { sort?: LpSort; direction?: "asc" | "desc"; limit?: number; openOnly?: boolean } = {},
    ) =>
      poolGet<PoolLp[]>(pool, "/lps", {
        sort: options.sort,
        dir: options.direction,
        limit: options.limit,
        open: options.openOnly ? 1 : undefined,
      }),

    /** Pre-computed LP market pulse, range strategy cohorts, and capital tier rollups */
    lpSummary: () => get<GlobalLpSummary>("/lps/summary"),

    /**
     * Paginated global LP leaderboard across every supported pool, pre-indexed on the server.
     * `limit` default 50 (max 200), `offset` default 0; filterable by `dex`, `pools`, `range`, `minValue`, `maxValue`, `beatingHold`, `owners` and `q`
     */
    lps: (filter: GlobalLpsFilter = {}) =>
      get<GlobalLpsPage>("/lps", {
        period: filter.period && filter.period !== "all" ? filter.period : undefined,
        sort: filter.sort,
        dir: filter.direction,
        limit: filter.limit,
        offset: filter.offset,
        range: filter.range,
        inRange: !filter.range && filter.inRange ? 1 : undefined,
        minValue: filter.minValue && filter.minValue > 0 ? filter.minValue : undefined,
        maxValue: filter.maxValue && filter.maxValue > 0 ? filter.maxValue : undefined,
        beatingHold: filter.beatingHold ? 1 : undefined,
        owners: filter.owners?.length ? filter.owners.map(address).join(",") : undefined,
        dex: typeof filter.dex === "string" ? filter.dex : filter.dex?.length ? filter.dex.join(",") : undefined,
        pools: filter.pools?.length ? filter.pools.map(poolKey).join(",") : undefined,
        q: filter.q?.trim() || undefined,
      }),

    /**
     * Paginated global open LP positions (1 row = 1 NFT/position) across every supported pool.
     * `limit` default 50 (max 200), `offset` default 0; filterable by `dex`, `pools`, `range`, `strategy`, `minValue`, `maxValue`, `beatingHold`, `owners` and wallet/tokenId `q`
     */
    lpPositions: (filter: GlobalPositionsFilter = {}) =>
      get<GlobalPositionsPage>("/lps/positions", {
        period: filter.period && filter.period !== "all" ? filter.period : undefined,
        sort: filter.sort,
        dir: filter.direction,
        limit: filter.limit,
        offset: filter.offset,
        range: filter.range,
        inRange: !filter.range && filter.inRange ? 1 : undefined,
        strategy: filter.strategy,
        minValue: filter.minValue && filter.minValue > 0 ? filter.minValue : undefined,
        maxValue: filter.maxValue && filter.maxValue > 0 ? filter.maxValue : undefined,
        beatingHold: filter.beatingHold ? 1 : undefined,
        owners: filter.owners?.length ? filter.owners.map(address).join(",") : undefined,
        dex: typeof filter.dex === "string" ? filter.dex : filter.dex?.length ? filter.dex.join(",") : undefined,
        pools: filter.pools?.length ? filter.pools.map(poolKey).join(",") : undefined,
        q: filter.q?.trim() || undefined,
      }),

    /**
     * vs holding over time: one open position's (by its id), or the sum of a wallet's open positions. From `from`
     * (seconds) when given, else from the first opening
     */
    lpHistory: (of: { position: string } | { owner: Address }, from?: number) =>
      get<LpVsHoldHistory>("/lps/history", {
        ...("position" in of ? { position: of.position } : { owner: address(of.owner) }),
        from,
      }),

    /**
     * The liquidity staked in each range of every Fables pool, by pool id (lowercase), from the hooks' stake events:
     * what `fablesStream` takes as a pool's `ranges`
     */
    fablesStaked: async () => {
      const byPool = await get<Record<string, FablesStakedRange[]>>("/fables/staked");
      return new Map(Object.entries(byPool).map(([id, ranges]) => [id.toLowerCase(), ranges]));
    },

    /**
     * Every Fables pool as the indexer read it from the chain within the last half minute, by pool id (lowercase):
     * one answer in place of the chain reads of `fablesPoolState` and the hooks' `currentFee` for each pool
     */
    fablesPools: async () => {
      const byPool = await get<Record<string, FablesPoolNow>>("/fables/pools");
      return new Map(Object.entries(byPool).map(([id, pool]) => [id.toLowerCase(), pool]));
    },

    /** One Fables pool's staked ranges */
    fablesPoolStaked: (poolId: string) => get<FablesStakedRange[]>(`/fables/pools/${poolId.toLowerCase()}/staked`),

    /**
     * Triptych trades, newest first, narrowed by any of account, deployment ("uniswap-v3"), pair and `since` (unix
     * seconds); `limit` default 50, at most 1000. `before` (a `tradeCursor`) starts after that trade: the next page
     */
    trades: (filter: TradesFilter = {}) =>
      get<Trade[]>("/trades", {
        ...filter,
        account: filter.account && address(filter.account),
        pairKey: filter.pairKey?.toLowerCase(),
      }),

    /**
     * Server-ranked leaderboard over `[since, now]` computed at request time with `@triptych-fi/sdk-core` math.
     * `limit` default 100 (max 500), `offset` default 0
     */
    leaderboard: (filter: LeaderboardFilter = {}) =>
      get<LeaderboardPage>("/leaderboard", {
        since: filter.since,
        order: filter.order,
        limit: filter.limit,
        offset: filter.offset,
        deployment: filter.deployment,
        pairKeys: filter.pairKeys?.length ? filter.pairKeys.map((k) => k.toLowerCase()).join(",") : undefined,
        q: filter.q?.trim() || undefined,
      }),

    /**
     * Every trade since `since` (unix seconds), newest first, read a page at a time: a window's activity or
     * leaderboard. Stops after `maxPages` pages of 1000 (default 20), so an absurd window can't run forever
     */
    tradesSince: async (
      since: number,
      filter: Omit<TradesFilter, "since" | "before" | "limit"> = {},
      maxPages = 20,
    ) => {
      const all: Trade[] = [];
      let before: string | undefined;
      for (let page = 0; page < maxPages; page++) {
        const rows = await get<Trade[]>("/trades", {
          ...filter,
          account: filter.account && address(filter.account),
          pairKey: filter.pairKey?.toLowerCase(),
          since,
          before,
          limit: 1000,
        });
        all.push(...rows);
        const last = rows.at(-1);
        const next = last && tradeCursor(last);
        if (rows.length < 1000 || !next) break;
        before = next;
      }
      return all;
    },

    /** Every open position across the protocol (a holder's part each), with range, liquidity and debts */
    openPositions: () => get<OpenPositionRow[]>("/positions/open"),

    /** The cash flows of every position an account ever had, closed ones included */
    flows: (account: string) => get<PositionFlow[]>("/flows", { account: address(account) }),

    /** The positions an account holds now, in every deployment. See {@link positionIds} for one deployment's ids */
    heldPositions: (account: string) => get<HeldPosition[]>("/positions", { account: address(account) }),

    /** Positions an account was liquidated in, held or not, in every deployment; read what is left with `leftover` */
    liquidatedPositions: (account: string) => get<LiquidatedPosition[]>("/liquidated", { account: address(account) }),

    /**
     * Positions with debt, lowest health first; `dex` narrows to one deployment or a list, `asset` to positions owing
     * that token. Health is as of the last indexed change, so read the live one (`triptych.position`) before liquidating
     */
    borrowers: (filter: { dex?: string | readonly string[]; asset?: Address } = {}) =>
      get<Borrower[]>("/borrowers", {
        dex: typeof filter.dex === "string" ? filter.dex : filter.dex?.length ? filter.dex.join(",") : undefined,
        asset: filter.asset && address(filter.asset),
      }),

    /**
     * The smart accounts a wallet owns (a one-click trading account among them): what it trades through them is under
     * their addresses, not its own. Empty for a wallet with none
     */
    tradingAccounts: (owner: string) => get<TradingAccount[]>("/trading-accounts", { owner: address(owner) }),

    /**
     * Net value through time, oldest first: one account's, or several added up into one line (a wallet and its smart
     * account). A point every hour, and one on each side of every block an account moved in (a deposit, a trade), so
     * the line jumps exactly there. Unclaimed staking rewards are not in it. Empty for accounts that never held anything
     */
    accountValues: (accounts: string | readonly string[]) =>
      get<AccountValuePoint[]>("/account-value", {
        account: (typeof accounts === "string" ? [accounts] : accounts).map(address).join(","),
      }),

    /** An account's lender shares per market, with what its interest is computed from */
    lenders: (account: string) => get<LenderFlow[]>("/lenders", { account: address(account) }),

    /** An account's lending history, newest first; `limit` default 200, at most 1000 */
    lendEvents: (account: string, options: { limit?: number } = {}) =>
      get<LendEvent[]>("/lend-events", { account: address(account), ...options }),

    /**
     * A lending market's history, oldest first: hourly (default) or daily points; `limit` default 168, at most 1000.
     * `deployment` is the market's set (a deployment's `setKey`); a DEX's `key` names its set's market too
     */
    marketHistory: (
      market: { deployment: string; asset: string },
      options: { interval?: 3600 | 86_400; limit?: number } = {},
    ) =>
      get<MarketPoint[]>("/markets/history", {
        deployment: market.deployment,
        asset: address(market.asset),
        ...options,
      }),

    /** Bad debt written off, for every market that ever had any */
    badDebt: () => get<BadDebt[]>("/bad-debt"),

    /** The protocol by day over the last `days` (default 90), oldest first */
    protocolDays: (days?: number) => get<ProtocolDay[]>("/stats/days", { days }),

    /** The LP collateral in each deployment at today's pool prices; refreshed every minute */
    tvl: () => get<DeploymentTvl[]>("/tvl"),
  };
}

/** What `createIndexerClient` returns */
export type IndexerClient = ReturnType<typeof createIndexerClient>;
