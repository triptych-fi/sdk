import { type Address, erc20Abi, type Hex, type PublicClient } from "viem";
import { once } from "../client";
import { TriptychError } from "../errors";
import { aggregatorChain } from "./chains";
import { buildSignal, lessBps, pinned } from "./pin";
import { type AggregatorQuote, NATIVE_ETH, type RouteSplit, type SwapAsk } from "./types";
import { mergeVenues, venueName } from "./venues";

/** Velora (ParaSwap): keyless, asked straight from the browser */
export interface VeloraOptions {
  chainId: number;
  /** Reads the tokens' decimals, which Velora asks for */
  publicClient: PublicClient;
  /** Your name for Velora (`partner`); default "triptych" */
  partner?: string;
}

interface VeloraRoute {
  destAmount: string;
  srcUSD: string;
  destUSD: string;
  gasCost?: string;
  gasCostUSD: string;
  contractAddress: Address;
  tokenTransferProxy: Address;
  srcToken: Address;
  srcDecimals: number;
  destToken: Address;
  destDecimals: number;
  srcAmount: string;
  bestRoute: {
    percent: number;
    swaps: { srcToken: Address; destToken: Address; swapExchanges: { exchange: string; percent: number }[] }[];
  }[];
}

const API = "https://api.paraswap.io";

/** Velora's Augustus v6.2 on `chainId`: its route is already splits of hops, each hop's venues by percent */
export function velora({ chainId, publicClient, partner = "triptych" }: VeloraOptions) {
  const chain = aggregatorChain(chainId);
  const decimalsOf = (token: Address): Promise<number> => {
    if (token.toLowerCase() === NATIVE_ETH.toLowerCase()) return Promise.resolve(18);
    return once(publicClient, `decimals:${token.toLowerCase()}`, () =>
      publicClient.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }),
    );
  };

  async function quote(ask: SwapAsk): Promise<AggregatorQuote | null> {
    const [srcDecimals, destDecimals] = await Promise.all([decimalsOf(ask.tokenIn), decimalsOf(ask.tokenOut)]);
    const query = new URLSearchParams({
      srcToken: ask.tokenIn,
      srcDecimals: String(srcDecimals),
      destToken: ask.tokenOut,
      destDecimals: String(destDecimals),
      amount: ask.amountIn.toString(),
      side: "SELL",
      network: String(chainId),
      version: "6.2",
      partner,
    });
    if (ask.origin) query.set("userAddress", ask.origin);
    if (ask.exclude?.length) query.set("excludeDEXS", ask.exclude.join(","));
    const res = await fetch(`${API}/prices?${query}`, { signal: ask.signal }).catch(() => null);
    if (!res?.ok) return null;
    const priceRoute = ((await res.json().catch(() => null)) as { priceRoute?: VeloraRoute } | null)?.priceRoute;
    if (!priceRoute) return null;
    const route: RouteSplit[] = priceRoute.bestRoute.map((split) => ({
      share: split.percent / 100,
      hops: split.swaps.map((swap) => {
        const total = swap.swapExchanges.reduce((a, e) => a + e.percent, 0) || 100;
        return {
          tokenIn: swap.srcToken,
          tokenOut: swap.destToken,
          venues: mergeVenues(
            swap.swapExchanges.map((e) => ({ name: venueName(e.exchange), share: e.percent / total })),
          ),
        };
      }),
    }));
    const sources = [
      ...new Set(
        priceRoute.bestRoute.flatMap((split) => split.swaps.flatMap((s) => s.swapExchanges.map((e) => e.exchange))),
      ),
    ];
    const spender = priceRoute.tokenTransferProxy;
    return {
      source: "velora",
      amountOut: BigInt(priceRoute.destAmount),
      amountInUsd: Number(priceRoute.srcUSD),
      amountOutUsd: Number(priceRoute.destUSD),
      gasUsd: Number(priceRoute.gasCostUSD),
      gasUnits: priceRoute.gasCost ? BigInt(priceRoute.gasCost) : undefined,
      route,
      spender,
      async build(sender, slippageBps, deadline, origin = sender, options) {
        const unchecked = options?.skipChecks || origin.toLowerCase() !== sender.toLowerCase();
        const built = await fetch(`${API}/transactions/${chainId}${unchecked ? "?ignoreChecks=true" : ""}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          signal: buildSignal(ask.signal),
          body: JSON.stringify({
            srcToken: priceRoute.srcToken,
            srcDecimals: priceRoute.srcDecimals,
            destToken: priceRoute.destToken,
            destDecimals: priceRoute.destDecimals,
            srcAmount: priceRoute.srcAmount,
            slippage: slippageBps,
            priceRoute,
            userAddress: sender,
            receiver: sender,
            txOrigin: origin,
            deadline,
            partner,
          }),
        });
        const tx = (await built.json().catch(() => null)) as {
          to?: Address;
          data?: Hex;
          value?: string;
          error?: string;
        } | null;
        if (!built.ok || !tx?.to || !tx.data) throw new Error(tx?.error ?? `Velora: ${built.status}`);
        // The approval went to this spender: a transaction to another contract would pull from an unapproved one
        const contract = priceRoute.contractAddress.toLowerCase();
        if (tx.to.toLowerCase() !== contract || spender.toLowerCase() !== contract)
          throw new TriptychError("UNSAFE_ROUTE", "Velora changed its contract", {
            to: tx.to,
            spender,
            expected: priceRoute.contractAddress,
          });
        return {
          to: tx.to,
          data: tx.data,
          value: BigInt(tx.value ?? "0"),
          amountOut: BigInt(priceRoute.destAmount),
          amountOutMin: lessBps(BigInt(priceRoute.destAmount), slippageBps),
        };
      },
      without: () => quote({ ...ask, exclude: [...(ask.exclude ?? []), ...sources] }),
    };
  }

  return pinned("velora", "Velora", "https://www.velora.xyz", chain.contracts.velora, quote);
}
