import type { Address } from "viem";
import { triptychRouterAbi } from "../abis";
import { type BaseClient, once } from "../client";
import { minBigInt, type QuoteSwap, quoteForMin, type SwapQuote } from "../router";
import { bestQuotes, type GasCost, isPlausibleQuote, type UsdValue } from "./best";
import { encodeAggregatorRoute } from "./routes";
import type { Aggregator } from "./types";

/** How many of the best quotes are built before giving up: a build can fail where its quote didn't */
const BUILD_TRIES = 2;
/** How long a router's aggregator route stays valid */
const DEFAULT_DEADLINE_SECONDS = 20 * 60;

/** The aggregators the deployment's router swaps through (lowercase), read once; a failed read throws and is asked again */
export function routerAggregators(client: BaseClient): Promise<Set<string>> {
  const router = client.deployment.contracts.router;
  return once(client.publicClient, `routerAggregators:${router.toLowerCase()}`, () =>
    client.publicClient
      .readContract({ address: router, abi: triptychRouterAbi, functionName: "aggregators" })
      .then((list) => new Set(list.map((a) => a.toLowerCase()))),
  );
}

/**
 * What swaps are weighed after gas with on `client`'s chain: its gas price now, `usd`'s prices and the deployment's WETH.
 * Undefined without prices or when the gas price can't be read: swaps are then weighed by output alone
 */
export async function gasCostOf(client: BaseClient, usd: UsdValue | undefined): Promise<GasCost | undefined> {
  if (!usd) return undefined;
  try {
    const gasPrice = await client.publicClient.getGasPrice();
    return gasPrice > 0n ? { gasPrice, weth: client.deployment.external.weth, usd } : undefined;
  } catch {
    return undefined;
  }
}

/** What an aggregator route needs to know of the swap's caller */
export interface AggregatorQuoterOptions {
  /** The wallet sending the router call: the aggregators skip their own checks for it */
  origin: Address;
  /** The plan's slippage tolerance, in basis points: the route's minimum and the plan's agree */
  slippageBps: bigint | number;
  /**
   * Prices tokens to drop quotes paying out more than they take in (`soundQuote`) and to rank them after gas
   * (`rankAfterGas`); without it, unchecked and ranked by output
   */
  usd?: UsdValue;
  /** Seconds the route stays valid; default 20 minutes */
  deadlineSeconds?: number;
}

/**
 * A `QuoteSwap` through the aggregators the router lists: every one is quoted at once, and the best after gas is built with the
 * router as sender and recipient. Exact-input swaps only (`swap.exact`); null when none quotes or builds. Pass it as
 * an intent's `quoteSwap`, or use the intents' `aggregators` option, which also quotes the DEX's pools
 */
export function aggregatorQuoter(
  client: BaseClient,
  aggregators: readonly Aggregator[],
  options: AggregatorQuoterOptions,
): QuoteSwap {
  const slippage = Number(options.slippageBps);
  return async (swap): Promise<SwapQuote | null> => {
    if (!swap.exact || swap.amountIn === 0n) return null;
    const listed = await routerAggregators(client);
    const usable = aggregators.filter((a) => listed.has(a.contract.toLowerCase()));
    if (usable.length === 0) return null;
    const ask = { tokenIn: swap.tokenIn, tokenOut: swap.tokenOut, amountIn: swap.amountIn, origin: options.origin };
    const cost = await gasCostOf(client, options.usd);
    const quotes = await bestQuotes(usable, ask, options.usd, cost);
    const router = client.deployment.contracts.router;
    const deadline = Math.floor(Date.now() / 1000) + (options.deadlineSeconds ?? DEFAULT_DEADLINE_SECONDS);
    for (const quote of quotes.slice(0, BUILD_TRIES)) {
      try {
        const tx = await quote.build(router, slippage, deadline, options.origin);
        // The router sends no value: a route wanting native ETH can't fill
        if (tx.value !== 0n) continue;
        // Re-check plausibility against the firm quote returned by build (e.g. 0x re-quotes on build)
        if (!isPlausibleQuote(options.usd, swap.tokenIn, swap.amountIn, swap.tokenOut, tx.amountOut)) continue;
        // A firm quote (0x asks again at build) can come in under the indicative one: the plan's minimum follows the lower
        const firm = quoteForMin(tx.amountOutMin, slippage);
        const gasUnits =
          quote.gasUnits ?? (quote.gasWei !== undefined && cost ? quote.gasWei / cost.gasPrice : undefined);
        return { route: encodeAggregatorRoute(tx), amountOut: minBigInt(firm, quote.amountOut), gasUnits };
      } catch {
        // The next best
      }
    }
    return null;
  };
}
