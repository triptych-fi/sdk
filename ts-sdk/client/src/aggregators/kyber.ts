import type { Address, Hex } from "viem";
import { TriptychError } from "../errors";
import { aggregatorChain } from "./chains";
import { buildSignal, lessBps, pinned } from "./pin";
import type { Aggregator, AggregatorQuote, RouteSplit, SwapAsk } from "./types";
import { groupSplits } from "./venues";

/** KyberSwap: keyless, asked straight from the browser (each user gets their own rate limit) */
export interface KyberOptions {
  chainId: number;
  /** Your name for KyberSwap (`x-client-id`): it asks every integrator for one */
  clientId: string;
}

interface KyberResponse<T> {
  code: number;
  message?: string;
  data?: T;
}
interface KyberStep {
  exchange: string;
  tokenIn: Address;
  tokenOut: Address;
  swapAmount: string;
}
interface KyberSummary {
  amountIn: string;
  amountOut: string;
  amountInUsd: string;
  amountOutUsd: string;
  gas?: string;
  gasUsd: string;
  route: KyberStep[][];
}
interface KyberBuilt {
  amountOut: string;
  data: Hex;
  routerAddress: Address;
  transactionValue: string;
}

/**
 * Kyber's paths come in stages: some leave the token sold for a token in between, others carry on from that token
 * (their amounts in its units). Each path that ends at a token others leave from is joined to those, in proportion to
 * what each of them takes, so every chain runs from the token sold to the token bought with its share of the sale
 */
function kyberSplits(summary: KyberSummary): RouteSplit[] {
  const key = (token: Address) => token.toLowerCase();
  const paths = summary.route.filter((path) => path.length > 0);
  const first = (path: KyberStep[]) => path[0] as KyberStep;
  const last = (path: KyberStep[]) => path[path.length - 1] as KyberStep;
  const leaving = new Map<string, { path: KyberStep[]; amount: number }[]>();
  for (const path of paths) {
    const from = key(first(path).tokenIn);
    leaving.set(from, [...(leaving.get(from) ?? []), { path, amount: Number(first(path).swapAmount) || 0 }]);
  }
  const ends = new Set(paths.map((path) => key(last(path).tokenOut)));
  const root = [...leaving.keys()].find((token) => !ends.has(token)) ?? (paths[0] ? key(first(paths[0]).tokenIn) : "");
  const chains: { share: number; steps: KyberStep[] }[] = [];
  const expand = (token: string, share: number, before: KyberStep[], seen: Set<string>) => {
    const next = leaving.get(token) ?? [];
    const total = next.reduce((sum, p) => sum + p.amount, 0);
    for (const { path, amount } of next) {
      const part = total > 0 ? (share * amount) / total : 0;
      const end = key(last(path).tokenOut);
      const steps = [...before, ...path];
      if (leaving.has(end) && !seen.has(end)) expand(end, part, steps, new Set([...seen, end]));
      else chains.push({ share: part, steps });
    }
  };
  expand(root, 1, [], new Set([root]));
  return groupSplits(
    chains.map(({ share, steps }) => ({
      share,
      steps: steps.map((step) => ({ tokenIn: step.tokenIn, tokenOut: step.tokenOut, venue: step.exchange, share })),
    })),
  );
}

/** KyberSwap's aggregator on `chainId` */
export function kyber({ chainId, clientId }: KyberOptions): Aggregator {
  const chain = aggregatorChain(chainId);
  const api = `https://aggregator-api.kyberswap.com/${chain.kyber}/api/v1`;
  const headers = { "x-client-id": clientId };

  async function quote(ask: SwapAsk): Promise<AggregatorQuote | null> {
    const query = new URLSearchParams({
      tokenIn: ask.tokenIn,
      tokenOut: ask.tokenOut,
      amountIn: ask.amountIn.toString(),
      gasInclude: "true",
    });
    if (ask.origin) query.set("origin", ask.origin);
    if (ask.exclude?.length) query.set("excludedSources", ask.exclude.join(","));
    const res = await fetch(`${api}/routes?${query}`, { headers, signal: ask.signal }).catch(() => null);
    if (!res?.ok) return null;
    const body = (await res.json().catch(() => null)) as KyberResponse<{
      routeSummary: KyberSummary;
      routerAddress: Address;
    }> | null;
    if (body?.code !== 0 || !body.data) return null;
    const { routeSummary, routerAddress } = body.data;
    const sources = [...new Set(routeSummary.route.flat().map((step) => step.exchange))];
    return {
      source: "kyber",
      amountOut: BigInt(routeSummary.amountOut),
      amountInUsd: Number(routeSummary.amountInUsd),
      amountOutUsd: Number(routeSummary.amountOutUsd),
      gasUsd: Number(routeSummary.gasUsd),
      gasUnits: routeSummary.gas ? BigInt(routeSummary.gas) : undefined,
      route: kyberSplits(routeSummary),
      spender: routerAddress,
      async build(sender, slippageBps, deadline, origin = sender) {
        const built = await fetch(`${api}/route/build`, {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          signal: buildSignal(ask.signal),
          body: JSON.stringify({
            routeSummary,
            sender,
            recipient: sender,
            origin,
            slippageTolerance: slippageBps,
            deadline,
            source: clientId,
          }),
        });
        const reply = (await built.json().catch(() => null)) as KyberResponse<KyberBuilt> | null;
        if (!built.ok || reply?.code !== 0 || !reply.data)
          throw new Error(reply?.message ?? `KyberSwap: ${built.status}`);
        const tx = reply.data;
        // The approval went to the route's router: a build naming another would pull from an unapproved spender
        if (tx.routerAddress.toLowerCase() !== routerAddress.toLowerCase())
          throw new TriptychError("UNSAFE_ROUTE", "KyberSwap changed its router", {
            to: tx.routerAddress,
            expected: routerAddress,
          });
        return {
          to: tx.routerAddress,
          data: tx.data,
          value: BigInt(tx.transactionValue),
          amountOut: BigInt(tx.amountOut),
          amountOutMin: lessBps(BigInt(tx.amountOut), slippageBps),
        };
      },
      without: () => quote({ ...ask, exclude: [...(ask.exclude ?? []), ...sources] }),
    };
  }

  return pinned("kyber", "KyberSwap", "https://kyberswap.com", chain.contracts.kyber, quote);
}
