import { type Address, encodeFunctionData } from "viem";
import { fablesAdapterAbi, fablesEmissionStreamAbi } from "../abis";
import { type BaseClient, type Call, isSmartWallet } from "../client";
import {
  type FablesSettlement,
  fablesRouterSettles,
  fablesSettlement,
  fablesState,
  type ProofsUrl,
  settleFablesRewards,
  venueOf,
} from "../dexes";
import { asTriptychError, TriptychError, type Warning } from "../errors";
import { RouterPlan } from "../router";
import { type Prepared, prepared } from "./prepared";

/** What a reward claim pays */
export interface ClaimRewardsPreview {
  rewardToken: Address;
  /** In token units: what reached the position for this account */
  rewards: bigint;
  /**
   * Fables only: FABLES settled to the position's account and claimed there first by the same intent, shared by the
   * position's holders by units (the account's part is paid on top of `rewards`); 0 elsewhere
   */
  settling: bigint;
}

/**
 * Prepares claiming `account`'s rewards from a Fables position, held or no longer held (after a liquidation). Closing
 * a position pays its rewards without this. One router call that first claims what Fables settled to the position's
 * account (`settleFablesRewards`), then pays (the router becomes the account's operator if it isn't); on the first
 * Fables router, which can't settle, the settlement's own call (anyone can send it), then the adapter's (`plan` is
 * undefined).
 *
 * `proofsUrl`: where to read Fables' proofs, for a browser (its CORS lets only fables.fi read
 * {@link FABLES_PROOFS_URL}). When they can't be read, the claim pays what already reached the position, with a warning.
 *
 * @example
 * const claim = await claimRewards(triptych, { account, id: 42n });
 * await claim.send(wallet);
 *
 * @throws TriptychError `INVALID_INPUT` off Fables, `NOTHING_TO_DO` without rewards
 */
export async function claimRewards(
  client: BaseClient,
  args: { account: Address; id: bigint; proofsUrl?: ProofsUrl },
): Promise<Prepared<ClaimRewardsPreview, RouterPlan | undefined>> {
  if (venueOf(client) !== "fables")
    throw new TriptychError("INVALID_INPUT", "Only Fables positions earn rewards", {
      deployment: client.deployment.key,
    });
  return claimFables(client, args);
}

async function claimFables(client: BaseClient, args: { account: Address; id: bigint; proofsUrl?: ProofsUrl }) {
  const state = await fablesState(client, args.account, args.id);
  if (!state) throw new TriptychError("INVALID_INPUT", "Only Fables positions earn FABLES");
  const warnings: Warning[] = [];
  const settlement = await fablesSettlement(client, state.account, args.proofsUrl).catch(() => {
    warnings.push({
      code: "PROOFS_UNAVAILABLE",
      message: "Fables' proofs can't be read: this claim pays only the FABLES that already reached the position",
    });
    return undefined;
  });
  if (state.rewards === 0n && !settlement)
    throw new TriptychError("NOTHING_TO_DO", "The position has no FABLES to claim");
  const preview = { rewardToken: state.rewardToken, rewards: state.rewards, settling: settlement?.unclaimed ?? 0n };
  if (await fablesRouterSettles(client)) {
    const plan = new RouterPlan();
    if (settlement) settleFablesRewards(plan, args.id, settlement.args[2], settlement.args[3]);
    plan.claimRewards(args.id);
    return prepared(client, {
      preview,
      warnings,
      plan,
      value: 0n,
      account: args.account,
      options: { authorize: "positions" },
    });
  }
  return adapterClaim(client, args, { preview, warnings }, settlement);
}

/** The adapter's `claimRewards(account, id, to)`, after Fables' settlement claim when there is one */
function adapterClaim(
  client: BaseClient,
  args: { account: Address; id: bigint },
  parts: { preview: ClaimRewardsPreview; warnings: Warning[] },
  settlement?: FablesSettlement,
): Prepared<ClaimRewardsPreview, undefined> {
  const { publicClient } = client;
  const adapter = client.deployment.contracts.adapter;
  const claimCall = (to: Address): Call => ({
    to: adapter,
    data: encodeFunctionData({
      abi: fablesAdapterAbi,
      functionName: "claimRewards",
      args: [args.account, args.id, to],
    }),
  });
  return prepared(client, {
    ...parts,
    plan: undefined,
    value: 0n,
    account: args.account,
    direct: async (wallet) => {
      if (isSmartWallet(wallet)) {
        const calls = settlement
          ? [settlement.call, claimCall(wallet.account.address)]
          : [claimCall(wallet.account.address)];
        return wallet.sendTransaction({ calls });
      }
      if (settlement) {
        try {
          const { request } = await publicClient.simulateContract({
            address: settlement.call.to,
            abi: fablesEmissionStreamAbi,
            functionName: "claim",
            args: settlement.args,
            account: wallet.account,
          });
          await client.waitFor(await wallet.writeContract(request));
        } catch (error) {
          // Anyone can claim a leaf on FablesEmissionStream: if it was claimed between prepare and send, the FABLES are
          // already in the position's account and the adapter claim below still pays them
          const parsed = asTriptychError(error);
          if (
            !(
              parsed instanceof TriptychError &&
              parsed.code === "REVERTED" &&
              parsed.details.errorName === "NothingToClaim"
            )
          ) {
            throw error;
          }
        }
      }
      const { request } = await publicClient.simulateContract({
        address: adapter,
        abi: fablesAdapterAbi,
        functionName: "claimRewards",
        args: [args.account, args.id, wallet.account.address],
        account: wallet.account,
      });
      return wallet.writeContract(request);
    },
    directCall: (account) => (settlement ? [settlement.call, claimCall(account)] : [claimCall(account)]),
  });
}
