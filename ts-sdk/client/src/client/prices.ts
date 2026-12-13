import type { Address, ContractFunctionReturnType } from "viem";
import { chainlinkAggregatorAbi, type triptychLensAbi } from "../abis";
import { shared } from "./batch";
import type { ClientContext } from "./context";
import type { LastClose, UnpricedPosition } from "./types";

type LensPosition = ContractFunctionReturnType<typeof triptychLensAbi, "view", "getPosition">;

/**
 * When `token`'s feed last answered, unix seconds. A page asks for a stock once per pair it is in and once as a
 * market, all in the same moment: they share one read
 */
const lastAnswerAt = ({ publicClient, oracle }: ClientContext, token: Address): Promise<number> =>
  shared(publicClient, `lastAnswerAt:${oracle.address.toLowerCase()}:${token.toLowerCase()}`, async () => {
    const [aggregator] = await publicClient.readContract({ ...oracle, functionName: "feedOf", args: [token] });
    const round = await publicClient.readContract({
      address: aggregator,
      abi: chainlinkAggregatorAbi,
      functionName: "latestRoundData",
    });
    return Number(round[3]);
  });

/**
 * When each of `tokens`' feeds last answered, for the ones the lens flags `stale` (it prices them at that answer):
 * two batched reads (every feed, then every round), and none while every price is live
 */
export async function lastCloses(
  ctx: ClientContext,
  tokens: readonly { token: Address; priceWad: bigint }[],
): Promise<Map<string, LastClose>> {
  const closes = await Promise.all(
    tokens.map(
      async ({ token, priceWad }) =>
        [token.toLowerCase(), { priceWad, updatedAt: await lastAnswerAt(ctx, token) }] as const,
    ),
  );
  return new Map(closes);
}

/** A position the oracle can't price now, without what depends on that price */
export const unpricedPosition = (v: LensPosition, unpricedToken: Address): UnpricedPosition => ({
  account: v.account,
  id: v.id,
  adapter: v.adapter,
  pairKey: v.pairKey,
  token0: v.token0,
  token1: v.token1,
  sqrtPaX96: v.sqrtPaX96,
  sqrtPbX96: v.sqrtPbX96,
  poolSqrtPriceX96: v.poolSqrtPriceX96,
  inRange: v.inRange,
  units: v.units,
  totalUnits: v.totalUnits,
  liquidity: v.liquidity,
  feesOwed0: v.feesOwed0,
  feesOwed1: v.feesOwed1,
  debts: v.debts.map((d) => ({ asset: d.asset, assets: d.assets, borrowAprWad: d.borrowAprWad })),
  penaltyWad: v.penaltyWad,
  unpricedToken,
});

/** Which of each stale position's tokens the oracle refuses a price for, querying every unique token once */
export async function refusedTokens(
  { publicClient, lens }: ClientContext,
  positions: readonly LensPosition[],
  blockNumber?: bigint,
): Promise<Map<bigint, Address>> {
  const result = new Map<bigint, Address>();
  if (positions.length === 0) return result;
  const unique = new Map<string, Address>();
  for (const v of positions) {
    for (const token of [v.token0, v.token1, ...v.debts.map((d) => d.asset)]) {
      unique.set(token.toLowerCase(), token);
    }
  }
  const entries = [...unique.entries()];
  const prices = await Promise.all(
    entries.map(([, token]) =>
      publicClient.readContract({ ...lens, blockNumber, functionName: "price", args: [token] }),
    ),
  );
  const refused = new Set(entries.filter((_, i) => prices[i]?.[2]).map(([key]) => key));
  for (const v of positions) {
    const tokens = [v.token0, v.token1, ...v.debts.map((d) => d.asset)];
    result.set(v.id, tokens.find((t) => refused.has(t.toLowerCase())) ?? v.token0);
  }
  return result;
}
