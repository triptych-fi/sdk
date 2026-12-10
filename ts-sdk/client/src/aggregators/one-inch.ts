import type { Address, Hex } from "viem";
import { TriptychError } from "../errors";
import { aggregatorChain } from "./chains";
import { buildSignal, keyedOneInch, lessBps, pinned } from "./pin";
import type { AggregatorQuote, KeyedAccess, RouteSplit, SwapAsk } from "./types";
import { groupSplits, type RoutePath } from "./venues";

/** 1inch: needs an API key, so browsers go through `oneInchProxy` */
export type OneInchOptions = { chainId: number } & KeyedAccess;

interface OneInchHop {
  part: number;
  dst: Address;
  protocols: { name: string; part: number }[];
}
interface OneInchReply {
  dstAmount: string;
  gas?: number;
  protocols?: { token: Address; hops: OneInchHop[] }[];
  tx?: { to: Address; data: Hex; value: string };
  description?: string;
}

/** Hops deeper than this are drawn as the end of their path */
const MAX_DEPTH = 4;

/** 1inch's route is a graph of hops out of each token (part: share of that token's amount); every path from the input */
function oneInchSplits(graph: NonNullable<OneInchReply["protocols"]>, start: string): RouteSplit[] {
  const out = new Map(graph.map((node) => [node.token.toLowerCase(), node.hops]));
  const paths: RoutePath[] = [];
  const walk = (token: Address, share: number, steps: RoutePath["steps"], depth: number) => {
    const hops = out.get(token.toLowerCase());
    if (!hops?.length || depth > MAX_DEPTH) {
      if (steps.length) paths.push({ share, steps });
      return;
    }
    for (const hop of hops) {
      const next = share * (hop.part / 100);
      // One step per venue would multiply paths: the hop's venues ride on one step each and are merged back by name
      for (const p of hop.protocols)
        walk(
          hop.dst,
          next * (p.part / 100),
          [...steps, { tokenIn: token, tokenOut: hop.dst, venue: p.name, share: next * (p.part / 100) }],
          depth + 1,
        );
    }
  };
  walk(start as Address, 1, [], 0);
  return groupSplits(paths);
}

/** 1inch Classic Swap on `chainId`, through its router; the spender is asked from 1inch itself once */
export function oneInch(options: OneInchOptions) {
  const chain = aggregatorChain(options.chainId);
  const call = keyedOneInch(options, options.chainId);
  const ask1inch = async (query: URLSearchParams, signal?: AbortSignal): Promise<OneInchReply> => {
    const res = await call(query, signal).catch(() => null);
    const reply = (await res?.json().catch(() => null)) as OneInchReply | null;
    if (!res?.ok || !reply?.dstAmount) throw new Error(reply?.description ?? `1inch: ${res?.status ?? "offline"}`);
    return reply;
  };
  let spenderOnce: Promise<Address> | undefined;
  const spenderOf = () => {
    spenderOnce ??= call(new URLSearchParams({ op: "spender" }))
      .then(async (res) => {
        if (!res.ok) throw new Error(`1inch spender: ${res.status}`);
        const body = (await res.json()) as { address?: Address };
        if (!body.address) throw new Error("1inch spender: missing address");
        return body.address;
      })
      .catch((error: unknown) => {
        spenderOnce = undefined;
        throw error;
      });
    return spenderOnce;
  };

  async function quote(ask: SwapAsk): Promise<AggregatorQuote | null> {
    const base = { src: ask.tokenIn, dst: ask.tokenOut, amount: ask.amountIn.toString() };
    const query = new URLSearchParams({ op: "quote", ...base });
    if (ask.exclude?.length) query.set("excludedProtocols", ask.exclude.join(","));
    const [reply, spender] = await Promise.all([
      ask1inch(query, ask.signal).catch(() => null),
      spenderOf().catch(() => null),
    ]);
    if (!reply || !spender) return null;
    const route = reply.protocols ? oneInchSplits(reply.protocols, base.src.toLowerCase()) : [];
    const sources = [
      ...new Set(
        (reply.protocols ?? []).flatMap((node) => node.hops.flatMap((hop) => hop.protocols.map((p) => p.name))),
      ),
    ];
    return {
      source: "1inch",
      amountOut: BigInt(reply.dstAmount),
      amountInUsd: 0,
      amountOutUsd: 0,
      gasUsd: 0,
      gasUnits: reply.gas ? BigInt(reply.gas) : undefined,
      route,
      spender,
      async build(sender, slippageBps, _deadline, origin = sender, options) {
        const swap = new URLSearchParams({
          op: "swap",
          ...base,
          from: sender,
          origin,
          slippage: String(slippageBps / 100),
        });
        if (ask.exclude?.length) swap.set("excludedProtocols", ask.exclude.join(","));
        if (options?.skipChecks) swap.set("disableEstimate", "true");
        const built = await ask1inch(swap, buildSignal(ask.signal));
        if (!built.tx) throw new Error("1inch: no transaction");
        // The approval went to this spender: a swap through another router would pull from an unapproved one
        if (built.tx.to.toLowerCase() !== spender.toLowerCase())
          throw new TriptychError("UNSAFE_ROUTE", "1inch changed its router", { to: built.tx.to, expected: spender });
        return {
          to: built.tx.to,
          data: built.tx.data,
          value: BigInt(built.tx.value),
          amountOut: BigInt(built.dstAmount),
          amountOutMin: lessBps(BigInt(built.dstAmount), slippageBps),
        };
      },
      without: () =>
        sources.length ? quote({ ...ask, exclude: [...(ask.exclude ?? []), ...sources] }) : Promise.resolve(null),
    };
  }

  return pinned("1inch", "1inch", "https://1inch.com", chain.contracts["1inch"], quote);
}
