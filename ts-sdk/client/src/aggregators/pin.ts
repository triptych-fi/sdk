import type { Address } from "viem";
import { loadCore } from "../client";
import { TriptychError } from "../errors";
import { minOut } from "../router";
import { forwardOneInch, forwardOpenOcean, forwardZeroEx, type ProxyOptions } from "./proxy";
import type { Aggregator, AggregatorId, AggregatorQuote, KeyedAccess, SwapAsk } from "./types";

const same = (a: string | undefined, b: string) => typeof a === "string" && a.toLowerCase() === b.toLowerCase();

/**
 * An aggregator held to its pinned `contract`: a quote naming another spender is dropped, a build sending anywhere
 * else throws, and its retries (`without`) are held the same way
 */
export function pinned(
  id: AggregatorId,
  name: string,
  website: string,
  contract: Address,
  quote: (ask: SwapAsk) => Promise<AggregatorQuote | null>,
): Aggregator {
  const pin = (q: AggregatorQuote | null): AggregatorQuote | null =>
    q && same(q.spender, contract)
      ? {
          ...q,
          spender: contract,
          async build(sender, slippageBps, deadline, origin, options) {
            // Builds set their minimum with the core's math: loaded once, so a plain script can build too
            await loadCore();
            const tx = await q.build(sender, slippageBps, deadline, origin, options);
            if (!same(tx.to, contract))
              throw new TriptychError("UNSAFE_ROUTE", `${name}: transaction to an unknown contract`, {
                to: tx.to,
                expected: contract,
              });
            return { ...tx, to: contract };
          },
          without: () => q.without().then(pin),
        }
      : null;
  return { id, name, website, contract, quote: (ask) => quote(ask).then(pin, () => null) };
}

/** Slippage off `amount`, rounded down, as the aggregators apply it */
export const lessBps = (amount: bigint, slippageBps: number): bigint => minOut(amount, slippageBps);

/** How long an aggregator build waits before giving up */
const BUILD_TIMEOUT_MS = 15_000;

/** Combines a caller's abort signal with a default timeout for aggregator build requests */
export function buildSignal(signal?: AbortSignal): AbortSignal | undefined {
  const timeout = typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(BUILD_TIMEOUT_MS) : undefined;
  if (!signal) return timeout;
  if (!timeout) return signal;
  return typeof AbortSignal.any === "function" ? AbortSignal.any([signal, timeout]) : signal;
}

type Forward = (query: URLSearchParams, options: ProxyOptions, signal?: AbortSignal) => Promise<Response>;

/** Calls an aggregator through its proxy, or in-process with the key */
const keyed =
  (access: KeyedAccess, forward: Forward, chainId: number) =>
  (query: URLSearchParams, signal?: AbortSignal): Promise<Response> =>
    "proxyUrl" in access
      ? fetch(`${access.proxyUrl}?${query}`, { signal })
      : forward(query, { apiKey: access.apiKey, chainId }, signal);

export const keyedZeroEx = (access: KeyedAccess, chainId: number) => keyed(access, forwardZeroEx, chainId);
export const keyedOneInch = (access: KeyedAccess, chainId: number) => keyed(access, forwardOneInch, chainId);
/** OpenOcean through a proxy (browsers), or asked from this process */
export const viaOpenOcean = (proxyUrl: string | undefined, chainId: number) =>
  proxyUrl
    ? keyed({ proxyUrl }, forwardOpenOcean, chainId)
    : (query: URLSearchParams, signal?: AbortSignal) => forwardOpenOcean(query, { chainId }, signal);
