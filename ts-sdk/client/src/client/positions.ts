import type { Address } from "viem";
import { maxBigInt } from "../router";
import type { ClientContext } from "./context";
import { lastCloses, refusedTokens, unpricedPosition } from "./prices";

const maxOf = (values: readonly bigint[]) => values.reduce(maxBigInt, 0n);

/** Pairs and positions as the lens reads them, and the risk settings that price them */
export function positionMethods(ctx: ClientContext) {
  const { publicClient, lens, riskConfig, deployment } = ctx;
  const adapter = deployment.contracts.adapter;

  /** `token`'s liquidation penalty, the same on every DEX (`TokenRisk.penaltyWad`), e.g. 1.08e18 */
  const tokenPenaltyWad = async (token: Address) =>
    (await publicClient.readContract({ ...riskConfig, functionName: "tokenRisk", args: [token] })).penaltyWad;

  /** `token`'s σ, the same on every DEX (`TokenRisk.sigmaWad`), e.g. 1.15e18 */
  const tokenSigmaWad = async (token: Address) =>
    (await publicClient.readContract({ ...riskConfig, functionName: "tokenRisk", args: [token] })).sigmaWad;

  return {
    /**
     * A pair of this deployment's adapter (`token0 < token1`, sorted ascending by address): its key, oracle prices,
     * σ and liquidation penalty (the higher of its tokens'). A token whose price the oracle refuses is at its last
     * answer, `stale0` / `stale1`
     */
    pair: (token0: Address, token1: Address) =>
      publicClient.readContract({ ...lens, functionName: "getPair", args: [token0, token1] }),
    /**
     * `pair` (`token0 < token1`), with the token whose price the oracle refuses named (`unpriced`) and its last answer
     * (`lastClose`)
     */
    async pairOrUnpriced(token0: Address, token1: Address) {
      const view = await publicClient.readContract({ ...lens, functionName: "getPair", args: [token0, token1] });
      const unpriced = view.stale0 ? token0 : view.stale1 ? token1 : undefined;
      if (!unpriced) return { view, unpriced, lastClose: undefined };
      const closes = await lastCloses(ctx, [
        { token: unpriced, priceWad: unpriced === token0 ? view.price0Wad : view.price1Wad },
      ]);
      return { view, unpriced, lastClose: closes.get(unpriced.toLowerCase()) };
    },
    position: (account: Address, id: bigint) =>
      publicClient.readContract({ ...lens, functionName: "getPosition", args: [account, id] }),
    positions: (account: Address, ids: readonly bigint[]) =>
      publicClient.readContract({ ...lens, functionName: "getPositions", args: [account, ids] }),
    /**
     * `positions`, split by whether the oracle prices them now: one valued at a price it refuses (`stale`) comes back
     * in `unpriced`, naming that token, without its USD values, health or liquidation prices
     */
    async positionsOrUnpriced(account: Address, ids: readonly bigint[], blockNumber?: bigint) {
      const views = await publicClient.readContract({
        ...lens,
        blockNumber,
        functionName: "getPositions",
        args: [account, ids],
      });
      const stale = views.filter((v) => v.stale);
      const refused = await refusedTokens(ctx, stale, blockNumber);
      const unpriced = stale.map((v) => unpricedPosition(v, refused.get(v.id) ?? v.token0));
      return { priced: views.filter((v) => !v.stale), unpriced };
    },
    tokenPenaltyWad,
    tokenSigmaWad,
    /**
     * The penalty a liquidation repaying `asset` seizes at, the wasm `liquidate`'s `repayPenaltyWad`: the pair's, or
     * the asset's own when it's outside the pair and higher
     */
    async repayPenaltyWad(
      pair: { token0: Address; token1: Address; penaltyWad: bigint },
      asset: Address,
    ): Promise<bigint> {
      const inPair = [pair.token0, pair.token1].some((t) => t.toLowerCase() === asset.toLowerCase());
      return inPair ? pair.penaltyWad : maxOf([pair.penaltyWad, await tokenPenaltyWad(asset)]);
    },
    /** Opening fee on borrows in this deployment, 1e18 = 100% */
    borrowFeeWad: () => publicClient.readContract({ ...riskConfig, functionName: "borrowFeeWad", args: [adapter] }),
    /** The protocol's cut of the LP fees and rewards this deployment pays holders, 1e18 = 100% */
    feeCutWad: async () =>
      (await publicClient.readContract({ ...riskConfig, functionName: "feeCut", args: [adapter] }))[0],
    /** The protocol's share of the liquidation bonus in this deployment, 1e18 = 100% (max 20%) */
    liquidationFeeWad: () =>
      publicClient.readContract({ ...riskConfig, functionName: "liquidationFeeWad", args: [adapter] }),
  };
}
