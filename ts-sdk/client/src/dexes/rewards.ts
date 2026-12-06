import type { Address } from "viem";
import type { BaseClient } from "../client";
import { fablesState } from "./fables";

/** A position that earns its DEX's rewards instead of swap fees (Fables' FABLES), as one account sees it */
export interface RewardsState {
  /** Staked now */
  staked: boolean;
  rewardToken: Address;
  /** The account's rewards now, in token units */
  rewards: bigint;
}

/** `account`'s rewards from position `id`; undefined on a DEX without them */
export async function rewardsState(
  client: BaseClient,
  account: Address,
  id: bigint,
): Promise<RewardsState | undefined> {
  const fables = await fablesState(client, account, id);
  return fables && { staked: fables.staked, rewardToken: fables.rewardToken, rewards: fables.rewards };
}
