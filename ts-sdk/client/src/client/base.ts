import type { PublicClient } from "viem";
import { allowanceMethods } from "./allowances";
import { approvalMethods } from "./approvals";
import { type BaseClientConfig, clientContext } from "./context";
import { executeMethods } from "./execute";
import { lendingMethods } from "./lending";
import { positionMethods } from "./positions";

/**
 * Reads and writes for one deployment. Reads go through TriptychLens; writes go through the router (`execute` with a
 * RouterPlan), plus the approvals the router needs.
 *
 * Reads are batched through Multicall3 where the chain has it, whether or not `publicClient` was set up to batch:
 * every read made in the same tick (a `Promise.all` of them) travels as one `eth_call`.
 */
export function createBaseClient(config: BaseClientConfig) {
  const ctx = clientContext(config);
  return {
    deployment: ctx.deployment,
    /** The client reads go through */
    publicClient: ctx.publicClient as PublicClient,
    /** The wallet the client was made with, read at each call; undefined without one */
    wallet: ctx.wallet,
    ...lendingMethods(ctx),
    ...positionMethods(ctx),
    ...allowanceMethods(ctx),
    ...approvalMethods(ctx),
    ...executeMethods(ctx),
  };
}

/** What `createBaseClient` returns */
export type BaseClient = ReturnType<typeof createBaseClient>;
