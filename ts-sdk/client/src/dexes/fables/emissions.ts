import { zeroAddress } from "viem";
import { fablesEmissionStreamAbi, fablesHookAbi, fablesVoterAbi } from "../../abis";
import { type BaseClient, once } from "../../client";
import { sameToken } from "../../router";
import type { V4PoolKey } from "../types";
import { v4PoolId } from "../uniswap-v4";

/** What a Fables pool pays its stakers, and what its unstaked LPs give up */
export interface FablesPoolRewards {
  /** FABLES a week to the pool's staked liquidity while in range: this week's budget × the pool's last settled share */
  perWeek: bigint;
  /** The pool's share of the week's FABLES, 1e18-scaled (0: its gauge earns nothing) */
  shareWad: bigint;
  /** The week (epoch) the share was settled for; the next settles when Fables checkpoints the current one */
  epoch: bigint;
  /** Fables' claim fee on unstaked LPs' swap fees, in bps (10% = 1000) */
  claimFeeBps: number;
}

/** A pool's FABLES for the week: its share of the week's budget */
export const fablesPerWeek = (budget: bigint, shareWad: bigint): bigint => (budget * shareWad) / 10n ** 18n;

/**
 * A Fables pool's FABLES rate and claim fee. The share is the last checkpointed week's (Fables settles a week's votes
 * after it ends), the budget the current week's. Undefined on a chain without Fables' emission stream
 */
export async function fablesPoolRewards(client: BaseClient, key: V4PoolKey): Promise<FablesPoolRewards | undefined> {
  const address = client.deployment.external.fablesEmissionStream;
  if (!address) return undefined;
  const { publicClient } = client;
  const hook = { address: key.hooks, abi: fablesHookAbi } as const;
  const [voter, claimFeeBps] = await Promise.all([
    once(publicClient, `fablesVoter:${key.hooks.toLowerCase()}`, () =>
      publicClient.readContract({ ...hook, functionName: "ballotGate" }),
    ),
    // Per pool on the newer hooks, which have no hook-wide fee; the older hooks have only the hook-wide one
    publicClient
      .readContract({ ...hook, functionName: "claimFeeBps", args: [v4PoolId(key)] })
      .catch(() => publicClient.readContract({ ...hook, functionName: "claimFeeBps" })),
  ]);
  if (sameToken(voter, zeroAddress)) return { perWeek: 0n, shareWad: 0n, epoch: 0n, claimFeeBps };
  const voterContract = { address: voter, abi: fablesVoterAbi } as const;
  const [epoch, week] = await Promise.all([
    publicClient.readContract({ ...voterContract, functionName: "checkpointedThroughEpoch" }),
    publicClient.readContract({ ...voterContract, functionName: "currentEpoch" }),
  ]);
  const [shareWad, budget] = await Promise.all([
    publicClient.readContract({ ...voterContract, functionName: "emissionShareOf", args: [epoch, v4PoolId(key)] }),
    publicClient.readContract({ address, abi: fablesEmissionStreamAbi, functionName: "weeklyBudget", args: [week] }),
  ]);
  return { perWeek: fablesPerWeek(budget, shareWad), shareWad, epoch, claimFeeBps };
}
