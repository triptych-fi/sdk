import type { Address } from "viem";
import { TriptychError } from "../errors";
import { ALL, RouterPlan, sameToken } from "../router";
import type { ClientContext } from "./context";
import { lastCloses } from "./prices";
import type { MarketRead } from "./types";

/** The lending markets: reads, and the plans that supply and withdraw */
export function lendingMethods(ctx: ClientContext) {
  const { publicClient, lens, deployment } = ctx;
  return {
    /**
     * Every lending market. One whose price the oracle refuses (a stock's feed between sessions, or paused) comes back
     * at its feed's last answer, `stale`, with `lastClose` set: display only
     */
    async markets(): Promise<readonly MarketRead[]> {
      const markets = await publicClient.readContract({ ...lens, functionName: "getMarkets" });
      const closes = await lastCloses(
        ctx,
        markets.filter((m) => m.stale).map((m) => ({ token: m.asset, priceWad: m.priceWad })),
      );
      return markets.map((m) => ({ ...m, lastClose: closes.get(m.asset.toLowerCase()) }));
    },
    market: (asset: Address) => publicClient.readContract({ ...lens, functionName: "getMarket", args: [asset] }),
    /** An account's lender shares and their value in every market (at the last answer while the oracle refuses it) */
    lender: (account: Address) => publicClient.readContract({ ...lens, functionName: "getLender", args: [account] }),

    /** Supplies `amount` of `asset`; with `native`, `asset` must be WETH and the amount is sent as ETH */
    supplyPlan(asset: Address, amount: bigint, native = false): { plan: RouterPlan; value?: bigint } {
      if (native) {
        if (!sameToken(asset, deployment.external.weth))
          throw new TriptychError("INVALID_INPUT", "Native ETH supply only applies to WETH");
        return { plan: new RouterPlan().supply(deployment.external.weth, ALL), value: amount };
      }
      return { plan: new RouterPlan().pull(asset, amount).supply(asset, ALL) };
    },

    /**
     * Withdraws `shares` (ALL for everything) of `asset` through the router, for native ETH out: the router needs an
     * allowance of those shares (`approveRouterShares`) or to be the account's operator
     */
    withdrawPlan: (asset: Address, shares: bigint = ALL): RouterPlan => new RouterPlan().withdraw(asset, shares),
  };
}
