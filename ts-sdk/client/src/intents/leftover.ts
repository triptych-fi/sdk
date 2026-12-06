import { type Address, encodeFunctionData, parseAbi } from "viem";
import type { BaseClient } from "../client";
import { rewardsState } from "../dexes";
import { TriptychError } from "../errors";
import { type Prepared, prepared } from "./prepared";

/** The shared `ITriptychAdapter` methods every DEX adapter implements for leftover fees */
const adapterFeesAbi = /*#__PURE__*/ parseAbi([
  "function tokens(uint256 id) view returns (address token0, address token1)",
  "function feesOwed(address account, uint256 id) view returns (uint256 fees0, uint256 fees1)",
  "function collectFees(address account, uint256 id, address recipient) returns (uint256 amount0, uint256 amount1)",
]);

/**
 * What an account still has in a position it no longer holds units of: what it earned before a liquidation seized
 * its units stays its own in the adapter
 */
export interface Leftover {
  id: bigint;
  token0: Address;
  token1: Address;
  /** Fees owed, in token units */
  fees0: bigint;
  fees1: bigint;
  /** Rewards owed on Fables (0 elsewhere), in `rewardToken` units */
  rewards: bigint;
  rewardToken?: Address;
}

/**
 * Reads what `account` is still owed from position `id`, held or not. List the positions an account was liquidated
 * out of with the indexer's `liquidatedPositions`.
 *
 * @example
 * const left = await leftover(triptych, account, 42n);
 * if (left.fees0 || left.fees1) await (await collectLeftoverFees(triptych, { account, id: 42n })).send(wallet);
 * if (left.rewards) await (await claimRewards(triptych, { account, id: 42n })).send(wallet);
 */
export async function leftover(client: BaseClient, account: Address, id: bigint): Promise<Leftover> {
  const adapter = { address: client.deployment.contracts.adapter, abi: adapterFeesAbi } as const;
  const [[token0, token1], [fees0, fees1], staking] = await Promise.all([
    client.publicClient.readContract({ ...adapter, functionName: "tokens", args: [id] }),
    client.publicClient.readContract({ ...adapter, functionName: "feesOwed", args: [account, id] }),
    rewardsState(client, account, id),
  ]);
  return {
    id,
    token0,
    token1,
    fees0,
    fees1,
    rewards: staking?.rewards ?? 0n,
    rewardToken: staking?.rewardToken,
  };
}

/** What a leftover fee collection pays */
export interface LeftoverFeesPreview {
  token0: Address;
  token1: Address;
  fees0: bigint;
  fees1: bigint;
}

/**
 * Prepares collecting the fees `account` is still owed from a position, whether or not it holds units of it (after
 * a liquidation took them all, say). One direct call to the adapter (`plan` is undefined), paying the wallet.
 *
 * @example
 * const fees = await collectLeftoverFees(triptych, { account, id: 42n });
 * await fees.send(wallet);
 *
 * @throws TriptychError `NOTHING_TO_DO` when no fees are owed
 */
export async function collectLeftoverFees(
  client: BaseClient,
  args: { account: Address; id: bigint },
): Promise<Prepared<LeftoverFeesPreview, undefined>> {
  const left = await leftover(client, args.account, args.id);
  if (left.fees0 === 0n && left.fees1 === 0n)
    throw new TriptychError("NOTHING_TO_DO", "No fees are owed from this position");
  const { publicClient } = client;
  return prepared(client, {
    preview: { token0: left.token0, token1: left.token1, fees0: left.fees0, fees1: left.fees1 },
    warnings: [],
    plan: undefined,
    value: 0n,
    account: args.account,
    direct: async (wallet) => {
      const { request } = await publicClient.simulateContract({
        address: client.deployment.contracts.adapter,
        abi: adapterFeesAbi,
        functionName: "collectFees",
        args: [args.account, args.id, wallet.account.address],
        account: wallet.account,
      });
      return wallet.writeContract(request);
    },
    directCall: (account) => ({
      to: client.deployment.contracts.adapter,
      data: encodeFunctionData({
        abi: adapterFeesAbi,
        functionName: "collectFees",
        args: [args.account, args.id, account],
      }),
    }),
  });
}
