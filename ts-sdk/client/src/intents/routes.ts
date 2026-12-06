import type { Address } from "viem";
import {
  type Aggregator,
  aggregatorQuoter,
  type GasCost,
  gasCostOf,
  rankAfterGas,
  type UsdValue,
} from "../aggregators";
import type { BaseClient } from "../client";
import { bestQuote, type ResolvedPool, routePools } from "../dexes";
import { type PlanContext, type QuoteSwap, type SwapQuote, type SwapRequest, swapKey } from "../router";

export type { QuoteSwap };

/**
 * Builds a plan with each of its swaps on its best quoted route: once to learn the swaps the plan makes, then again
 * with a quote for each (a quoted swap's minimum output comes from its quote). A plan without swaps, or without any
 * quote, is the first build.
 */
export async function withBestRoutes<C extends object, T>(
  context: C,
  build: (context: C & Pick<PlanContext, "quotes" | "wanted">) => T,
  quote: QuoteSwap,
): Promise<T> {
  const wanted: SwapRequest[] = [];
  const first = build({ ...context, wanted });
  if (wanted.length === 0) return first;
  const quotes = new Map<string, SwapQuote>();
  await Promise.all(
    wanted.map(async (swap) => {
      const found = swap.amountIn > 0n ? await quote(swap) : null;
      if (found) quotes.set(swapKey(swap), found);
    }),
  );
  return quotes.size === 0 ? first : build({ ...context, quotes });
}

/**
 * The best of several quoters' answers for each swap: after gas when `cost` gives a gas cost (`rankAfterGas`), else the
 * most output; null when none answers
 */
export const bestOfQuoters =
  (quoters: readonly QuoteSwap[], cost?: () => Promise<GasCost | undefined>): QuoteSwap =>
  async (swap) => {
    const [quotes, gas] = await Promise.all([
      Promise.all(quoters.map((quote) => quote(swap).catch(() => null))),
      cost?.().catch(() => undefined),
    ]);
    const found = quotes.filter((q): q is SwapQuote => q !== null);
    return rankAfterGas(found, swap.tokenOut, gas)[0] ?? null;
  };

/** How an intent's swaps are routed */
export interface Routing {
  /** Quotes the intent's swaps yourself; replaces the default (the DEX's best pool, or the aggregators') */
  quoteSwap?: QuoteSwap;
  /**
   * Aggregators (`createAggregators`) quoted next to the DEX's pools; each swap takes whichever pays more after gas
   * (by output without `usd`). Needs the
   * sending `account`, and the router's list of aggregators: a router without one keeps the pools
   */
  aggregators?: readonly Aggregator[];
  /**
   * Prices tokens, to drop an aggregator quote paying out over 1% more than it takes in (`soundQuote`): such a quote
   * can't be right, and its swap would revert. Also weighs each route's gas. Without it the aggregators' quotes go
   * unchecked and routes are weighed by output
   */
  usd?: UsdValue;
}

/** How intents route swaps: `quoteSwap` when the caller brings one, else the DEX's best pool or an aggregator */
export function quoterFor(
  client: BaseClient,
  pool: ResolvedPool,
  routing: Routing & { account?: Address },
  slippageBps: bigint,
): QuoteSwap {
  if (routing.quoteSwap) return routing.quoteSwap;
  const pools: QuoteSwap = (swap) => bestQuote(client, routePools(client, pool), swap);
  if (!routing.aggregators?.length || !routing.account) return pools;
  return bestOfQuoters(
    [pools, aggregatorQuoter(client, routing.aggregators, { origin: routing.account, slippageBps, usd: routing.usd })],
    () => gasCostOf(client, routing.usd),
  );
}
