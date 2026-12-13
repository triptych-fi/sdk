/**
 * Server-side proxies for the aggregators a browser can't ask itself: 0x and 1inch need an API key, which must never
 * reach a page, and OpenOcean refuses browser requests. Each proxy forwards only swap quotes and transactions on its
 * one chain, checks every parameter, and never adds a fee. Mount one as a route of your server (any framework with
 * the web `Request`/`Response`):
 *
 * ```ts
 * import { zeroExProxy } from "@triptych-fi/sdk/proxy";
 * export const GET = zeroExProxy({ apiKey: process.env.ZERO_EX_API_KEY, chainId: 4663 });
 * ```
 *
 * and give its URL to `createAggregators` as `{ proxyUrl }`. Servers can skip the proxy and pass `{ apiKey }`: the SDK
 * then runs the same code in-process. Nothing here imports the rest of the SDK, so a serverless function stays small.
 *
 * @module
 */

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const AMOUNT = /^[1-9][0-9]{0,77}$/;
const SOURCES = /^[A-Za-z0-9_]+(,[A-Za-z0-9_]+){0,49}$/;
const DEX_IDS = /^[0-9]{1,4}(,[0-9]{1,4}){0,99}$/;
/** The widest slippage a proxy forwards, in percent */
const MAX_SLIPPAGE_PCT = 20;
/** How long a proxy waits on an upstream aggregator before giving up */
const UPSTREAM_TIMEOUT_MS = 15_000;

const bad = (what: string) => Response.json({ error: `bad ${what}` }, { status: 400 });
const parseNumber = (raw: string | null): number => (raw !== null && raw.trim() !== "" ? Number(raw) : Number.NaN);
const upstreamSignal = (signal?: AbortSignal): AbortSignal =>
  signal
    ? AbortSignal.any([signal, AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)])
    : AbortSignal.timeout(UPSTREAM_TIMEOUT_MS);
const relay = async (res: Response) =>
  new Response(await res.text(), {
    status: res.status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

/** A proxy's settings: the API key (absent: every request answers 503) and the one chain it serves */
export interface ProxyOptions {
  apiKey: string | undefined;
  chainId: number;
}

/**
 * Forwards a 0x quote (`/swap/allowance-holder`), adding the key. Query: sellToken, buyToken, sellAmount, slippageBps,
 * excludedSources, and taker + txOrigin for a quote with its transaction (without them, a price only)
 */
export async function forwardZeroEx(
  query: URLSearchParams,
  { apiKey, chainId }: ProxyOptions,
  signal?: AbortSignal,
): Promise<Response> {
  if (!apiKey) return Response.json({ error: "no 0x key on the server" }, { status: 503 });
  const out = new URLSearchParams({ chainId: String(chainId) });
  const priceOnly = !query.get("taker");
  for (const name of priceOnly ? ["sellToken", "buyToken"] : ["sellToken", "buyToken", "taker", "txOrigin"]) {
    const v = query.get(name);
    if (!v || !ADDRESS.test(v)) return bad(name);
    out.set(name, v);
  }
  const sellAmount = query.get("sellAmount");
  if (!sellAmount || !AMOUNT.test(sellAmount)) return bad("sellAmount");
  out.set("sellAmount", sellAmount);
  const slippageBps = parseNumber(query.get("slippageBps"));
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > MAX_SLIPPAGE_PCT * 100)
    return bad("slippageBps");
  out.set("slippageBps", String(slippageBps));
  const excluded = query.get("excludedSources");
  if (excluded) {
    if (!SOURCES.test(excluded)) return bad("excludedSources");
    out.set("excludedSources", excluded);
  }
  const res = await fetch(`https://api.0x.org/swap/allowance-holder/${priceOnly ? "price" : "quote"}?${out}`, {
    headers: { "0x-api-key": apiKey, "0x-version": "v2" },
    signal: upstreamSignal(signal),
  });
  return relay(res);
}

/**
 * Forwards a 1inch Classic Swap call, adding the key. Query: op=quote (src, dst, amount, excludedProtocols), op=swap
 * (the same, plus from, origin, slippage in percent and disableEstimate=true to build for a wallet that hasn't
 * approved yet; it pays `from`) or op=spender
 */
export async function forwardOneInch(
  query: URLSearchParams,
  { apiKey, chainId }: ProxyOptions,
  signal?: AbortSignal,
): Promise<Response> {
  if (!apiKey) return Response.json({ error: "no 1inch key on the server" }, { status: 503 });
  const op = query.get("op");
  if (op !== "quote" && op !== "swap" && op !== "spender") return bad("op");
  const out = new URLSearchParams();
  if (op !== "spender") {
    for (const name of ["src", "dst"]) {
      const v = query.get(name);
      if (!v || !ADDRESS.test(v)) return bad(name);
      out.set(name, v);
    }
    const amount = query.get("amount");
    if (!amount || !AMOUNT.test(amount)) return bad("amount");
    out.set("amount", amount);
    const excluded = query.get("excludedProtocols");
    if (excluded) {
      if (!SOURCES.test(excluded)) return bad("excludedProtocols");
      out.set("excludedProtocols", excluded);
    }
    out.set("includeProtocols", "true");
    out.set("includeGas", "true");
  }
  if (op === "swap") {
    const from = query.get("from");
    if (!from || !ADDRESS.test(from)) return bad("from");
    out.set("from", from);
    out.set("receiver", from);
    // A router swapping for a user: 1inch can't check a balance or allowance the router has only mid-call. Nor one a
    // wallet approves just before the swap, which the caller says by asking for it
    const origin = query.get("origin") ?? from;
    if (!ADDRESS.test(origin)) return bad("origin");
    out.set("origin", origin);
    const unchecked = query.get("disableEstimate");
    if (unchecked !== null && unchecked !== "true") return bad("disableEstimate");
    if (unchecked || origin.toLowerCase() !== from.toLowerCase()) out.set("disableEstimate", "true");
    const slippage = parseNumber(query.get("slippage"));
    if (!Number.isFinite(slippage) || slippage < 0 || slippage > MAX_SLIPPAGE_PCT) return bad("slippage");
    out.set("slippage", String(slippage));
  }
  const path = op === "spender" ? "approve/spender" : op;
  const res = await fetch(`https://api.1inch.com/swap/v6.1/${chainId}/${path}?${out}`, {
    headers: { authorization: `Bearer ${apiKey}` },
    signal: upstreamSignal(signal),
  });
  return relay(res);
}

/**
 * Forwards an OpenOcean v4 call. Query: op=quote|swap, inTokenAddress, outTokenAddress, amountDecimals,
 * gasPriceDecimals, disabledDexIds, and for a swap account and slippage in percent
 */
export async function forwardOpenOcean(
  query: URLSearchParams,
  { chainId }: Pick<ProxyOptions, "chainId">,
  signal?: AbortSignal,
): Promise<Response> {
  const op = query.get("op");
  if (op !== "quote" && op !== "swap") return bad("op");
  const out = new URLSearchParams();
  for (const name of ["inTokenAddress", "outTokenAddress"]) {
    const v = query.get(name);
    if (!v || !ADDRESS.test(v)) return bad(name);
    out.set(name, v);
  }
  for (const name of ["amountDecimals", "gasPriceDecimals"]) {
    const v = query.get(name);
    if (!v || !AMOUNT.test(v)) return bad(name);
    out.set(name, v);
  }
  const disabled = query.get("disabledDexIds");
  if (disabled) {
    if (!DEX_IDS.test(disabled)) return bad("disabledDexIds");
    out.set("disabledDexIds", disabled);
  }
  if (op === "swap") {
    const account = query.get("account");
    if (!account || !ADDRESS.test(account)) return bad("account");
    out.set("account", account);
    const slippage = parseNumber(query.get("slippage"));
    if (!Number.isFinite(slippage) || slippage < 0 || slippage > MAX_SLIPPAGE_PCT) return bad("slippage");
    out.set("slippage", String(slippage));
  }
  return relay(
    await fetch(`https://open-api.openocean.finance/v4/${chainId}/${op}?${out}`, { signal: upstreamSignal(signal) }),
  );
}

/** A handler never throws: an aggregator that can't be reached answers 502 */
const unreachable = () => Response.json({ error: "upstream unreachable" }, { status: 502 });

/** A GET handler for 0x quotes, holding the key: give its URL to `createAggregators({ zeroEx: { proxyUrl } })` */
export const zeroExProxy =
  (options: ProxyOptions) =>
  (request: Request): Promise<Response> =>
    forwardZeroEx(new URL(request.url).searchParams, options, request.signal).catch(unreachable);

/** A GET handler for 1inch, holding the key: give its URL to `createAggregators({ oneInch: { proxyUrl } })` */
export const oneInchProxy =
  (options: ProxyOptions) =>
  (request: Request): Promise<Response> =>
    forwardOneInch(new URL(request.url).searchParams, options, request.signal).catch(unreachable);

/** A GET handler for OpenOcean, which refuses browsers: give its URL to `createAggregators({ openOcean: { proxyUrl } })` */
export const openOceanProxy =
  (options: Pick<ProxyOptions, "chainId">) =>
  (request: Request): Promise<Response> =>
    forwardOpenOcean(new URL(request.url).searchParams, options, request.signal).catch(unreachable);
