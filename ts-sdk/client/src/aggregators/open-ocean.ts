import type { Address, Hex, PublicClient } from "viem";
import { TriptychError } from "../errors";
import { aggregatorChain } from "./chains";
import { buildSignal, lessBps, pinned, viaOpenOcean } from "./pin";
import type { AggregatorQuote, RouteSplit, SwapAsk } from "./types";
import { mergeVenues, venueName } from "./venues";

/** OpenOcean: keyless, but it refuses browser requests, so browsers go through `openOceanProxy` */
export interface OpenOceanOptions {
  chainId: number;
  /** Reads the gas price, which OpenOcean asks for */
  publicClient: PublicClient;
  /** Your `openOceanProxy`'s URL; without it OpenOcean is asked from this process (servers only) */
  proxyUrl?: string;
}

interface OpenOceanReply {
  code: number;
  error?: string;
  data?: {
    outAmount: string;
    estimatedGas: string | number;
    exchange?: Address;
    dexes: { dexIndex: number; dexCode: string }[];
    path?: {
      routes: {
        percentage: number;
        subRoutes: { from: Address; to: Address; dexes: { dex: string; percentage: number }[] }[];
      }[];
    };
    to?: Address;
    data?: Hex;
    value?: string;
  };
}

/** OpenOcean v4 on `chainId`. It names its venues by code in the route and excludes them by index */
export function openOcean({ chainId, publicClient, proxyUrl }: OpenOceanOptions) {
  const chain = aggregatorChain(chainId);
  const call = viaOpenOcean(proxyUrl, chainId);

  async function quote(
    ask: SwapAsk & { disabledDexIds?: number[]; gasPrice?: bigint },
  ): Promise<AggregatorQuote | null> {
    const gasPrice = ask.gasPrice ?? (await publicClient.getGasPrice().catch(() => null));
    if (!gasPrice) return null;
    const base = {
      inTokenAddress: ask.tokenIn,
      outTokenAddress: ask.tokenOut,
      amountDecimals: ask.amountIn.toString(),
      gasPriceDecimals: gasPrice.toString(),
    };
    const request = async (op: "quote" | "swap", query: URLSearchParams, signal = ask.signal) => {
      if (ask.disabledDexIds?.length) query.set("disabledDexIds", ask.disabledDexIds.join(","));
      query.set("op", op);
      const res = await call(query, signal).catch(() => null);
      const reply = (await res?.json().catch(() => null)) as OpenOceanReply | null;
      return res?.ok && reply?.code === 200 && reply.data ? reply.data : null;
    };
    const quoted = await request("quote", new URLSearchParams(base));
    if (!quoted?.exchange || !quoted.outAmount || quoted.outAmount === "0") return null;
    const spender = quoted.exchange;
    const route: RouteSplit[] = (quoted.path?.routes ?? []).map((split) => ({
      share: split.percentage / 100,
      hops: split.subRoutes.map((hop) => {
        const total = hop.dexes.reduce((a, d) => a + d.percentage, 0) || 100;
        return {
          tokenIn: hop.from,
          tokenOut: hop.to,
          venues: mergeVenues(hop.dexes.map((d) => ({ name: venueName(d.dex), share: d.percentage / total }))),
        };
      }),
    }));
    const used = new Set(
      (quoted.path?.routes ?? []).flatMap((split) =>
        split.subRoutes.flatMap((hop) => hop.dexes.map((d) => d.dex.toLowerCase())),
      ),
    );
    const usedIds = quoted.dexes.filter((d) => used.has(d.dexCode.toLowerCase())).map((d) => d.dexIndex);
    return {
      source: "openocean",
      amountOut: BigInt(quoted.outAmount),
      amountInUsd: 0,
      amountOutUsd: 0,
      gasUsd: 0,
      gasUnits: BigInt(quoted.estimatedGas || 0),
      route,
      spender,
      async build(sender, slippageBps) {
        const swap = await request(
          "swap",
          new URLSearchParams({ ...base, account: sender, slippage: String(slippageBps / 100) }),
          buildSignal(ask.signal),
        );
        if (!swap?.to || !swap.data) throw new Error("OpenOcean: no transaction");
        // The approval went to this spender: a transaction to another contract would pull from an unapproved one
        if (swap.to.toLowerCase() !== spender.toLowerCase())
          throw new TriptychError("UNSAFE_ROUTE", "OpenOcean changed its contract", { to: swap.to, expected: spender });
        return {
          to: swap.to,
          data: swap.data,
          value: BigInt(swap.value ?? "0"),
          amountOut: BigInt(swap.outAmount),
          amountOutMin: lessBps(BigInt(swap.outAmount), slippageBps),
        };
      },
      without: () =>
        usedIds.length
          ? quote({ ...ask, gasPrice, disabledDexIds: [...(ask.disabledDexIds ?? []), ...usedIds] })
          : Promise.resolve(null),
    };
  }

  return pinned("openocean", "OpenOcean", "https://openocean.finance", chain.contracts.openocean, quote);
}
