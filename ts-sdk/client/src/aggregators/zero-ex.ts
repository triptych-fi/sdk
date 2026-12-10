import type { Address, Hex } from "viem";
import { TriptychError } from "../errors";
import { aggregatorChain } from "./chains";
import { buildSignal, keyedZeroEx, pinned } from "./pin";
import { type AggregatorQuote, type KeyedAccess, NATIVE_ETH, type RouteSplit, type SwapAsk } from "./types";
import { groupSplits, type RoutePath } from "./venues";

/** 0x: needs an API key, so browsers go through `zeroExProxy` */
export type ZeroExOptions = { chainId: number } & KeyedAccess;

interface ZeroExFill {
  from: Address;
  to: Address;
  source: string;
  proportionBps: string;
}
interface ZeroExReply {
  liquidityAvailable: boolean;
  buyAmount: string;
  minBuyAmount: string;
  allowanceTarget: Address | null;
  totalNetworkFee: string | null;
  route: { fills: ZeroExFill[]; tokens: { address: string; symbol: string }[] };
  issues?: { simulationIncomplete?: boolean };
  transaction?: { to: Address; data: Hex; value: string };
}

/** 0x's cap on slippage, in basis points */
const MAX_SLIPPAGE_BPS = 1_000;
/** A price is asked at this slippage; the transaction is asked again at the caller's */
const PRICE_SLIPPAGE_BPS = 50;

/** 0x lists fills by edge (share of the whole trade): straight edges, and two-step paths through a middle token */
function zeroExSplits(fills: ZeroExFill[], start: string | undefined, end: string): RouteSplit[] {
  const head = fills[0];
  if (!head) return [];
  const from = (start ?? head.from).toLowerCase();
  const to = end.toLowerCase();
  const share = (fill: ZeroExFill) => Number(fill.proportionBps) / 10_000;
  const paths: RoutePath[] = [];
  for (const fill of fills.filter((f) => f.from.toLowerCase() === from && f.to.toLowerCase() === to))
    paths.push({
      share: share(fill),
      steps: [{ tokenIn: fill.from, tokenOut: fill.to, venue: fill.source, share: share(fill) }],
    });
  const middles = new Set(
    fills.filter((f) => f.from.toLowerCase() === from && f.to.toLowerCase() !== to).map((f) => f.to.toLowerCase()),
  );
  for (const middle of middles) {
    const first = fills.filter((f) => f.from.toLowerCase() === from && f.to.toLowerCase() === middle);
    const second = fills.filter((f) => f.from.toLowerCase() === middle && f.to.toLowerCase() === to);
    if (!second.length) continue;
    const total = first.reduce((a, f) => a + share(f), 0);
    const secondTotal = second.reduce((x, f) => x + share(f), 0);
    if (secondTotal <= 0) continue;
    for (const a of first)
      for (const b of second)
        paths.push({
          share: share(a) * (share(b) / secondTotal),
          steps: [
            { tokenIn: a.from, tokenOut: a.to, venue: a.source, share: share(a) },
            { tokenIn: b.from, tokenOut: b.to, venue: b.source, share: share(b) * total },
          ],
        });
  }
  const covered = paths.reduce((a, p) => a + p.share, 0);
  // A deeper route than two steps: shown as one path through each edge in order
  if (covered < 0.99)
    return groupSplits([
      { share: 1, steps: fills.map((f) => ({ tokenIn: f.from, tokenOut: f.to, venue: f.source, share: share(f) })) },
    ]);
  return groupSplits(paths);
}

/** 0x's AllowanceHolder on `chainId`: the quote's own transaction, asked again at build with the slippage and wallet */
export function zeroEx(options: ZeroExOptions) {
  const chain = aggregatorChain(options.chainId);
  const call = keyedZeroEx(options, options.chainId);

  async function ask0x(
    ask: SwapAsk,
    taker: Address | undefined,
    slippageBps: number,
    origin = taker,
    signal = ask.signal,
  ) {
    const query = new URLSearchParams({
      sellToken: ask.tokenIn,
      buyToken: ask.tokenOut,
      sellAmount: ask.amountIn.toString(),
      slippageBps: String(Math.min(slippageBps, MAX_SLIPPAGE_BPS)),
    });
    if (taker && origin) {
      query.set("taker", taker);
      query.set("txOrigin", origin);
    }
    if (ask.exclude?.length) query.set("excludedSources", ask.exclude.join(","));
    const res = await call(query, signal).catch(() => null);
    if (!res?.ok) return null;
    const reply = (await res.json().catch(() => null)) as ZeroExReply | null;
    return reply?.liquidityAvailable && !reply.issues?.simulationIncomplete ? reply : null;
  }

  async function quote(ask: SwapAsk): Promise<AggregatorQuote | null> {
    const reply = await ask0x(ask, ask.origin, PRICE_SLIPPAGE_BPS);
    if (!reply) return null;
    const sources = [...new Set(reply.route.fills.map((fill) => fill.source))];
    const spender = reply.allowanceTarget ?? chain.contracts["0x"];
    const end =
      ask.tokenOut.toLowerCase() === NATIVE_ETH.toLowerCase()
        ? (reply.route.tokens.at(-1)?.address ?? ask.tokenOut)
        : ask.tokenOut;
    return {
      source: "0x",
      amountOut: BigInt(reply.buyAmount),
      amountInUsd: 0,
      amountOutUsd: 0,
      gasUsd: 0,
      gasWei: reply.totalNetworkFee ? BigInt(reply.totalNetworkFee) : undefined,
      route: zeroExSplits(reply.route.fills, reply.route.tokens[0]?.address, end),
      symbols: Object.fromEntries(reply.route.tokens.map((token) => [token.address.toLowerCase(), token.symbol])),
      spender,
      async build(sender, slippageBps, _deadline, origin = sender) {
        const fresh = await ask0x(ask, sender, slippageBps, origin, buildSignal(ask.signal));
        if (!fresh?.transaction) throw new Error("0x: no route");
        // The approval went to this spender: a quote naming another would pull from an unapproved one
        if (fresh.allowanceTarget && fresh.allowanceTarget.toLowerCase() !== spender.toLowerCase())
          throw new TriptychError("UNSAFE_ROUTE", "0x changed its spender", {
            spender: fresh.allowanceTarget,
            expected: spender,
          });
        const tx = fresh.transaction;
        return {
          to: tx.to,
          data: tx.data,
          value: BigInt(tx.value),
          amountOut: BigInt(fresh.buyAmount),
          amountOutMin: BigInt(fresh.minBuyAmount),
        };
      },
      without: () => quote({ ...ask, exclude: [...(ask.exclude ?? []), ...sources] }),
    };
  }

  return pinned("0x", "0x", "https://0x.org", chain.contracts["0x"], quote);
}
