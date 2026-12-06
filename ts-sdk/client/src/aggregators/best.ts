import type { Address, PublicClient } from "viem";
import { kyber } from "./kyber";
import { oneInch } from "./one-inch";
import { openOcean } from "./open-ocean";
import type { Aggregator, AggregatorQuote, KeyedAccess, SwapAsk } from "./types";
import { velora } from "./velora";
import { zeroEx } from "./zero-ex";

/**
 * Which aggregators to quote, and how to reach each. None is on unless named here: with none, intents route through
 * the DEX's own pools and need no setup at all
 */
export interface AggregatorsConfig {
  chainId: number;
  /** Reads decimals (Velora) and the gas price (OpenOcean) */
  publicClient: PublicClient;
  /** KyberSwap, keyless: your client id */
  kyber?: { clientId: string };
  /** 0x: an API key (servers) or your `zeroExProxy`'s URL (browsers) */
  zeroEx?: KeyedAccess;
  /** 1inch: an API key (servers) or your `oneInchProxy`'s URL (browsers) */
  oneInch?: KeyedAccess;
  /** Velora, keyless: `true`, or your partner name */
  velora?: true | { partner: string };
  /** OpenOcean, keyless: `true` from a server, or your `openOceanProxy`'s URL in a browser */
  openOcean?: true | { proxyUrl: string };
}

/**
 * The aggregators `config` turns on, each held to its contract on the chain (`AGGREGATOR_CHAINS`)
 *
 * ```ts
 * const aggregators = createAggregators({ chainId: 4663, publicClient, kyber: { clientId: "my-app" }, velora: true });
 * const [best] = await bestQuotes(aggregators, { tokenIn, tokenOut, amountIn });
 * ```
 *
 * @throws TriptychError INVALID_INPUT for a chain the aggregators aren't wired for
 */
export function createAggregators(config: AggregatorsConfig): Aggregator[] {
  const { chainId, publicClient } = config;
  const list: Aggregator[] = [];
  if (config.kyber) list.push(kyber({ chainId, clientId: config.kyber.clientId }));
  if (config.zeroEx) list.push(zeroEx({ chainId, ...config.zeroEx }));
  if (config.oneInch) list.push(oneInch({ chainId, ...config.oneInch }));
  if (config.velora)
    list.push(velora({ chainId, publicClient, partner: config.velora === true ? undefined : config.velora.partner }));
  if (config.openOcean)
    list.push(
      openOcean({ chainId, publicClient, proxyUrl: config.openOcean === true ? undefined : config.openOcean.proxyUrl }),
    );
  return list;
}

/**
 * A quote paying more than this over what it takes, at market prices, can't be right: an aggregator misreading a pool
 * (KyberSwap's model of one v4 pool, 2026-11-15, quoted 22% over and its own router reverted)
 */
export const MAX_GAIN = 0.01;
/** How many times a quote is asked again without the sources of one that failed */
export const RETRIES = 3;

/** Values `amount` of `token` in USD; undefined for a token you can't price (its quotes go unchecked) */
export type UsdValue = (token: Address, amount: bigint) => number | undefined;

/** Whether `amountOut` of `tokenOut` is within `MAX_GAIN` of `amountIn` of `tokenIn` at `usd`'s prices */
export function isPlausibleQuote(
  usd: UsdValue | undefined,
  tokenIn: Address,
  amountIn: bigint,
  tokenOut: Address,
  amountOut: bigint,
): boolean {
  const paid = usd?.(tokenIn, amountIn);
  if (paid === undefined || !Number.isFinite(paid) || paid <= 0) return true;
  const got = usd?.(tokenOut, amountOut);
  return got === undefined || !Number.isFinite(got) || got <= paid * (1 + MAX_GAIN);
}

/**
 * One aggregator's quote that doesn't pay out more than `MAX_GAIN` over what it takes in at `usd`'s prices, asked
 * again (up to `RETRIES` times) without the sources of one that does; null when it has none. Without `usd`, unchecked
 */
export async function soundQuote(
  aggregator: Aggregator,
  ask: SwapAsk,
  usd?: UsdValue,
): Promise<AggregatorQuote | null> {
  const paid = usd?.(ask.tokenIn, ask.amountIn);
  const plausible = (q: AggregatorQuote) => {
    if (paid === undefined || !Number.isFinite(paid) || paid <= 0) return true;
    const got = usd?.(ask.tokenOut, q.amountOut);
    return got === undefined || !Number.isFinite(got) || got <= paid * (1 + MAX_GAIN);
  };
  let q = await aggregator.quote(ask);
  for (let i = 0; q && !plausible(q) && i < RETRIES; i++) q = await q.without().catch(() => null);
  return q && plausible(q) ? q : null;
}

/** What a quote says of its gas: the network fee in wei, the gas it estimates, or failing both its USD value */
export interface QuotedGas {
  amountOut: bigint;
  gasWei?: bigint;
  gasUnits?: bigint;
  gasUsd?: number;
}

/** What quotes are ranked after gas with: the chain's gas price, and prices for the token bought and for ETH */
export interface GasCost {
  gasPrice: bigint;
  /** WETH, which ETH is priced as */
  weth: Address;
  usd: UsdValue;
}

/** `quote`'s gas in USD at `cost`'s gas price; undefined when it gives none, or ETH has no price */
export function gasUsdOf(quote: QuotedGas, cost: GasCost): number | undefined {
  const wei = quote.gasWei ?? (quote.gasUnits === undefined ? undefined : quote.gasUnits * cost.gasPrice);
  if (wei !== undefined) return cost.usd(cost.weth, wei);
  return quote.gasUsd || undefined;
}

const byOutput = (a: QuotedGas, b: QuotedGas) => (b.amountOut > a.amountOut ? 1 : b.amountOut < a.amountOut ? -1 : 0);

/** A quote weighed after gas, in USD */
export interface WeighedQuote<Q> {
  quote: Q;
  /** What it pays out */
  worthUsd: number;
  /** Its own gas estimate; undefined when it gives none */
  gasUsd: number | undefined;
  /** What it pays out less the gas it is charged: its own, or the highest of the others' when it gives none */
  netUsd: number;
}

/**
 * `quotes` weighed after gas, best first: each one's output and gas in USD and the two net, as `rankAfterGas` orders
 * them. Undefined while the token bought has no price
 */
export function weighAfterGas<Q extends QuotedGas>(
  quotes: readonly Q[],
  tokenOut: Address,
  cost: GasCost,
): WeighedQuote<Q>[] | undefined {
  const rows = quotes.map((quote) => {
    const gas = gasUsdOf(quote, cost);
    return {
      quote,
      worth: cost.usd(tokenOut, quote.amountOut),
      gas: gas !== undefined && Number.isFinite(gas) ? gas : undefined,
    };
  });
  if (rows.some((r) => r.worth === undefined || !Number.isFinite(r.worth))) return undefined;
  const known = rows.flatMap((r) => (r.gas === undefined ? [] : [r.gas]));
  const missing = known.length > 0 ? Math.max(...known) : 0;
  return rows
    .map((r) => ({
      quote: r.quote,
      worthUsd: r.worth ?? 0,
      gasUsd: r.gas,
      netUsd: (r.worth ?? 0) - (r.gas ?? missing),
    }))
    .sort((a, b) => b.netUsd - a.netUsd || byOutput(a.quote, b.quote));
}

/**
 * `quotes` best first: by what each pays out less its gas, in USD. A small swap split over many pools can cost more gas
 * than its split gains (a $1.49 close swap through 12 pools burnt 2.9M gas, 2026-11-26). A quote without a gas estimate
 * is charged the highest of the others', so leaving it out is never free. By output alone without `cost`, or while the
 * token bought has no price
 */
export function rankAfterGas<Q extends QuotedGas>(quotes: readonly Q[], tokenOut: Address, cost?: GasCost): Q[] {
  const weighed = cost && weighAfterGas(quotes, tokenOut, cost);
  return weighed ? weighed.map((w) => w.quote) : [...quotes].sort(byOutput);
}

/** Every aggregator's sound quote at once, best first: after gas with `cost` (`rankAfterGas`), else the most output */
export async function bestQuotes(
  aggregators: readonly Aggregator[],
  ask: SwapAsk,
  usd?: UsdValue,
  cost?: GasCost,
): Promise<AggregatorQuote[]> {
  const quotes = await Promise.all(aggregators.map((a) => soundQuote(a, ask, usd)));
  return rankAfterGas(
    quotes.filter((q): q is AggregatorQuote => q !== null),
    ask.tokenOut,
    cost,
  );
}
