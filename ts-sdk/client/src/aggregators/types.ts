import type { Address, Hex } from "viem";

/** The aggregators the SDK quotes */
export type AggregatorId = "kyber" | "0x" | "1inch" | "velora" | "openocean";

/** Native ETH, as aggregators take it: ask with this address to sell or buy ETH itself rather than WETH */
export const NATIVE_ETH: Address = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE";

/** A swap to quote: an exact input for as much output as the aggregator finds */
export interface SwapAsk {
  /** The token sold; `NATIVE_ETH` for ETH */
  tokenIn: Address;
  /** The token bought; `NATIVE_ETH` for ETH */
  tokenOut: Address;
  /** Sold, in `tokenIn` units */
  amountIn: bigint;
  /** The wallet behind the swap: some aggregators route better (or only) knowing it. Optional for a price */
  origin?: Address;
  /** Liquidity sources to route around, in the aggregator's own names */
  exclude?: readonly string[];
  /** Cancels the quote's requests once a newer one replaces it */
  signal?: AbortSignal;
}

/** A swap transaction an aggregator built */
export interface SwapTx {
  /** The aggregator's contract (pinned: see `AGGREGATOR_CONTRACTS`) */
  to: Address;
  data: Hex;
  /** ETH sent with it: the input, when it is `NATIVE_ETH` */
  value: bigint;
  /** What the aggregator quoted when it built this (0x, KyberSwap, 1inch and OpenOcean quote again at build) */
  amountOut: bigint;
  /** At least this arrives, or the swap reverts */
  amountOutMin: bigint;
}

/** One step of a route between two tokens, filled across one or more venues (`share` of this step, 0..1) */
export interface RouteHop {
  tokenIn: Address;
  tokenOut: Address;
  venues: { name: string; share: number }[];
}

/** A slice of the input (`share`, 0..1) that takes the same path of tokens */
export interface RouteSplit {
  share: number;
  hops: RouteHop[];
}

/** How a quote's transaction is built */
export interface BuildOptions {
  /**
   * Builds without the aggregator's own balance and allowance checks (Velora and 1inch refuse a wallet that hasn't
   * approved yet). Only when you simulate the swap yourself before it is signed
   */
  skipChecks?: boolean;
}

/** One aggregator's answer for a `SwapAsk` */
export interface AggregatorQuote {
  source: AggregatorId;
  amountOut: bigint;
  /** The aggregator's own USD values; 0 when it gives none (price both sides yourself) */
  amountInUsd: number;
  amountOutUsd: number;
  gasUsd: number;
  /** The network fee in wei, for an aggregator that quotes it without a USD value */
  gasWei?: bigint;
  /** The gas it estimates, for an aggregator that quotes neither (price it at the chain's gas price) */
  gasUnits?: bigint;
  /** How the swap fills: the input's splits, each a path of hops */
  route: RouteSplit[];
  /** Symbols the aggregator gave for the route's tokens, by lowercase address */
  symbols?: Record<string, string>;
  /** What to approve for an ERC-20 input: always the aggregator's pinned contract */
  spender: Address;
  /**
   * The transaction for this quote, sent by `sender` and paying it, with `slippageBps` off the quoted output as its
   * minimum (0x quotes again here: its minimum can come in under). `origin` is the wallet behind it when that isn't
   * the sender (a router swapping for a user): the aggregator then skips its balance and allowance checks. So does
   * `skipChecks`, for a sender that hasn't approved yet: simulate the swap yourself, with the approval (`simulateSwap`)
   *
   * @throws Error when the aggregator can't build it, or names a contract other than its pinned one
   */
  build(
    sender: Address,
    slippageBps: number,
    deadline: number,
    origin?: Address,
    options?: BuildOptions,
  ): Promise<SwapTx>;
  /** The same aggregator's quote without this one's liquidity sources: for a quote that can't be right or reverts */
  without(): Promise<AggregatorQuote | null>;
}

/** One aggregator, configured: `createAggregators` makes them */
export interface Aggregator {
  id: AggregatorId;
  /** Its name, for people */
  name: string;
  /** Its website, to link a route to */
  website: string;
  /** The one contract it may be approved or sent to on this chain */
  contract: Address;
  /** Its best route for `ask`; null when it has none, is down, or names another contract */
  quote(ask: SwapAsk): Promise<AggregatorQuote | null>;
}

/**
 * How to reach an aggregator that needs an API key: the key itself (servers: it is sent from your process), or the
 * URL of a proxy holding it (browsers: see `@triptych-fi/sdk/proxy`)
 */
export type KeyedAccess = { apiKey: string } | { proxyUrl: string };
