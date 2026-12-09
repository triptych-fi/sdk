import { type Address, encodeFunctionData, type Hex, zeroAddress } from "viem";
import {
  fablesAdapterAbi,
  fablesEmissionStreamAbi,
  fablesHookAbi,
  fablesVoterAbi,
  triptychFablesRouterAbi,
  triptychPositionManagerAbi,
  triptychRiskConfigAbi,
} from "../../abis";
import { type BaseClient, type Call, once } from "../../client";
import { TriptychError } from "../../errors";
import { sameToken } from "../../router";
import type { V4PoolKey } from "../types";
import { v4PoolId } from "../uniswap-v4";

const WAD = 10n ** 18n;

/**
 * Where Fables publishes the latest root's proofs. Its CORS lets only fables.fi read it from a browser: an app passes
 * its own proxy of this file instead
 */
export const FABLES_PROOFS_URL = "https://fables-proofs.s3.amazonaws.com/stream/latest.json";

/** What a Fables position has beyond any other: its own Fables account, and the holder's FABLES */
export interface FablesState {
  poolKey: V4PoolKey;
  /**
   * Every Fables position is staked for FABLES (its swap fees go to the pool's voters) for as long as it holds
   * liquidity: false only once its last units left
   */
  staked: boolean;
  /** The position's own account on the Fables ledger, its leaf in Fables' emission root */
  account: Address;
  /** FABLES */
  rewardToken: Address;
  /** The holder's FABLES now, after the protocol's cut: what reached the position's account, by units and time */
  rewards: bigint;
}

/** `account`'s view of a Fables position; undefined on any other DEX */
export async function fablesState(client: BaseClient, account: Address, id: bigint): Promise<FablesState | undefined> {
  if (client.deployment.key !== "fables") return undefined;
  const { publicClient } = client;
  const adapter = { address: client.deployment.contracts.adapter, abi: fablesAdapterAbi } as const;
  const [position, rewards, rewardToken] = await Promise.all([
    publicClient.readContract({ ...adapter, functionName: "positions", args: [id] }),
    publicClient.readContract({ ...adapter, functionName: "rewardsOwed", args: [account, id] }).catch(() => 0n),
    once(publicClient, `fablesRewardToken:${adapter.address.toLowerCase()}`, () =>
      publicClient.readContract({ ...adapter, functionName: "rewardToken" }),
    ),
  ]);
  const [poolKey, , , , liquidity, positionAccount] = position;
  return { poolKey: poolKey as V4PoolKey, staked: liquidity > 0n, account: positionAccount, rewardToken, rewards };
}

/**
 * Whether the deployment's router claims what Fables settled to a position in the same call as the claim or close that
 * pays it (`settleFablesRewards`). The first Fables router can't: the settlement is a call of its own there
 */
export function fablesRouterSettles(client: BaseClient): Promise<boolean> {
  const { publicClient, deployment } = client;
  const router = deployment.contracts.router;
  return once(publicClient, `fablesRouterSettles:${router.toLowerCase()}`, () =>
    publicClient.readContract({ address: router, abi: triptychFablesRouterAbi, functionName: "emissionStream" }).then(
      (stream) => !sameToken(stream, zeroAddress),
      () => false,
    ),
  );
}

/**
 * Whether the Fables deployment takes an open or an add in `key` now: its ledger is not paused, globally or for the
 * pool, and its gauge earns. Otherwise the adapter reverts `GaugeOff` (the pool still takes plain positions through the
 * Uniswap v4 deployment)
 */
export async function fablesStakeable(client: BaseClient, key: V4PoolKey): Promise<boolean> {
  const { publicClient } = client;
  const id = v4PoolId(key);
  const hook = { address: key.hooks, abi: fablesHookAbi } as const;
  const [paused, pausedForPool, voter] = await Promise.all([
    publicClient.readContract({ ...hook, functionName: "paused" }),
    publicClient.readContract({ ...hook, functionName: "pausedFor", args: [id] }).catch(() => false),
    once(publicClient, `fablesVoter:${key.hooks.toLowerCase()}`, () =>
      publicClient.readContract({ ...hook, functionName: "ballotGate" }),
    ),
  ]);
  if (paused || pausedForPool || sameToken(voter, zeroAddress)) return false;
  return publicClient.readContract({ address: voter, abi: fablesVoterAbi, functionName: "isGaugeEarning", args: [id] });
}

/** FABLES Fables settled to a position's account that no one has claimed to it yet */
export interface FablesSettlement {
  /** In FABLES units: what the claim mints to the position's account, shared by its holders by units */
  unclaimed: bigint;
  /** `FablesEmissionStream.claim`'s arguments: the leaf (kind 0, the account as a number), its total and its proof */
  args: readonly [kind: number, id: bigint, cumulative: bigint, proof: readonly Hex[]];
  /** The claim, which anyone can send */
  call: Call;
}

interface ProofsFile {
  root: Hex;
  leaves: { kind: number; id: string; cumulative: string; proof: Hex[] }[];
}

/**
 * Where to read Fables' proofs: a URL serving the file's shape (`root` and `leaves`, at least the position's leaf), or
 * one built per position account (optionally receiving the expected on-chain `root` so a proxy can refresh on rollover)
 */
export type ProofsUrl = string | ((positionAccount: Address, root?: Hex) => string);

/** What Fables' emission stream holds for an account: FABLES in base units */
export interface FablesAccountRewards {
  /** Everything the published file's root credits the account, claimed or not */
  earned: bigint;
  /** What it has claimed */
  claimed: bigint;
  /** What a claim would mint now */
  unclaimed: bigint;
  /** The account's leaf in the root, for the claim; undefined while it has none */
  leaf?: { cumulative: bigint; proof: readonly Hex[] };
}

/**
 * The FABLES Fables' published file credits `account`, and how much of it is claimed. An account is a wallet staking
 * on Fables itself, or a Triptych position's own account (`FablesState.account`): Fables pays an account one sum
 * for all it has staked, never per position. Undefined on a chain without the stream or before its first root.
 * Fables posts a root on chain a few minutes before its file: until then the file is of the root before, which the
 * stream still pays, so its amounts and its leaf are used. `proofsUrl`: a browser's proxy of {@link FABLES_PROOFS_URL}
 *
 * @throws TriptychError `INDEXER_UNAVAILABLE` when the proofs file can't be read, or is of neither of the chain's last
 *         two roots
 */
export async function fablesAccountRewards(
  client: BaseClient,
  account: Address,
  proofsUrl: ProofsUrl = FABLES_PROOFS_URL,
): Promise<FablesAccountRewards | undefined> {
  const address = client.deployment.external.fablesEmissionStream;
  if (!address) return undefined;
  const { publicClient } = client;
  const stream = { address, abi: fablesEmissionStreamAbi } as const;
  const streamKey = address.toLowerCase();
  const id = BigInt(account);
  const firstUrl = typeof proofsUrl === "function" ? proofsUrl(account) : proofsUrl;
  const kept = proofsKept.get(firstUrl);
  // Two batched reads: the root count, the leaf's key and the file, then the latest root and what the leaf claimed
  const [firstFile, count, key] = await Promise.all([
    kept ?? fetchProofs(firstUrl),
    publicClient.readContract({ ...stream, functionName: "rootCount" }),
    once(publicClient, `fablesLeafKey:${streamKey}:${id}`, () =>
      publicClient.readContract({ ...stream, functionName: "keyOf", args: [0, id] }),
    ),
  ]);
  if (count === 0n) return undefined;
  const rootAt = (seq: bigint) =>
    once(publicClient, `fablesRoot:${streamKey}:${seq}`, () =>
      publicClient.readContract({ ...stream, functionName: "rootAt", args: [seq] }),
    );
  const [[root], claimed] = await Promise.all([
    rootAt(count - 1n),
    publicClient.readContract({ ...stream, functionName: "claimedOf", args: [key] }),
  ]);
  const ofRoot = (file: ProofsFile) => sameRoot(file.root, root);
  let file = firstFile;
  // The file kept is an earlier root's: Fables has posted another since
  if (!ofRoot(file) && kept) file = await fetchProofs(firstUrl);
  if (!ofRoot(file) && typeof proofsUrl === "function") {
    const retryUrl = proofsUrl(account, root);
    if (retryUrl !== firstUrl) file = await fetchProofs(retryUrl);
  }
  if (ofRoot(file)) {
    keepProofs(firstUrl, file);
  } else {
    // The latest root's file isn't published yet: the file is used only if it is of the root before
    const [before] = count > 1n ? await rootAt(count - 2n) : [undefined];
    if (!before || !sameRoot(file.root, before)) {
      throw new TriptychError(
        "INDEXER_UNAVAILABLE",
        "Fables' proofs file is of neither of the chain's last two roots",
        {
          url: firstUrl,
          root: file.root,
        },
      );
    }
  }
  const found = file.leaves.find((l) => l.kind === 0 && BigInt(l.id) === id);
  const earned = found ? BigInt(found.cumulative) : claimed;
  return {
    earned,
    claimed,
    unclaimed: earned > claimed ? earned - claimed : 0n,
    leaf: found && { cumulative: BigInt(found.cumulative), proof: found.proof },
  };
}

/**
 * What Fables settled to `positionAccount` (`FablesState.account`) and is still unclaimed, with the claim that mints
 * it there: {@link fablesAccountRewards}' leaf. Undefined without any, or on a chain without the stream. `proofsUrl`:
 * a browser's proxy of {@link FABLES_PROOFS_URL}
 *
 * @throws TriptychError `INDEXER_UNAVAILABLE` when the proofs file can't be read, or is of neither of the chain's last
 *         two roots
 */
export async function fablesSettlement(
  client: BaseClient,
  positionAccount: Address,
  proofsUrl: ProofsUrl = FABLES_PROOFS_URL,
): Promise<FablesSettlement | undefined> {
  const address = client.deployment.external.fablesEmissionStream;
  const rewards = await fablesAccountRewards(client, positionAccount, proofsUrl);
  if (!address || !rewards?.leaf || rewards.unclaimed === 0n) return undefined;
  const args = [0, BigInt(positionAccount), rewards.leaf.cumulative, rewards.leaf.proof] as const;
  return {
    unclaimed: rewards.unclaimed,
    args,
    call: { to: address, data: encodeFunctionData({ abi: fablesEmissionStreamAbi, functionName: "claim", args }) },
  };
}

/**
 * `account`'s share of the FABLES Fables settled to position `id`'s account and no one has claimed there yet, after
 * the protocol's cut: the claim mints it to the position's account and the adapter splits it by units (or pays it all
 * to the last holder once the position has closed). 0 without any. `positionAccount`: `FablesState.account`, read
 * when not given
 *
 * @throws TriptychError `INDEXER_UNAVAILABLE` when the proofs file can't be read, or is of neither of the chain's last
 *         two roots
 */
export async function fablesSettlingShare(
  client: BaseClient,
  account: Address,
  id: bigint,
  options: { positionAccount?: Address; proofsUrl?: ProofsUrl } = {},
): Promise<bigint> {
  const { publicClient } = client;
  const adapter = { address: client.deployment.contracts.adapter, abi: fablesAdapterAbi } as const;
  const positionAccount =
    options.positionAccount ?? (await publicClient.readContract({ ...adapter, functionName: "accountOf", args: [id] }));
  const positionManager = {
    address: client.deployment.contracts.positionManager,
    abi: triptychPositionManagerAbi,
  } as const;
  // Read with the settlement, in its batch, and not after it: one request less each time a position is read again
  const [settlement, units, total, [cutWad]] = await Promise.all([
    fablesSettlement(client, positionAccount, options.proofsUrl),
    publicClient.readContract({ ...positionManager, functionName: "balanceOf", args: [account, id] }),
    publicClient.readContract({ ...positionManager, functionName: "totalSupply", args: [id] }),
    publicClient.readContract({
      address: client.deployment.contracts.riskConfig,
      abi: triptychRiskConfigAbi,
      functionName: "feeCut",
      args: [adapter.address],
    }),
  ]);
  if (!settlement) return 0n;
  const afterCut = (amount: bigint) => amount - (amount * cutWad) / WAD;
  if (total > 0n) return afterCut((settlement.unclaimed * units) / total);
  const last = await publicClient.readContract({ ...adapter, functionName: "lastHolder", args: [id] });
  return sameToken(last, account) ? afterCut(settlement.unclaimed) : 0n;
}

const sameRoot = (a: Hex, b: Hex) => a.toLowerCase() === b.toLowerCase();

const MAX_PROOFS_KEPT = 64;
/** The proofs last read from each URL: Fables posts a root an hour, so a file is read again only once the chain names another */
const proofsKept = new Map<string, ProofsFile>();

function keepProofs(url: string, file: ProofsFile) {
  proofsKept.delete(url);
  if (proofsKept.size >= MAX_PROOFS_KEPT) {
    const oldest = proofsKept.keys().next().value;
    if (oldest !== undefined) proofsKept.delete(oldest);
  }
  proofsKept.set(url, file);
}

async function fetchProofs(url: string): Promise<ProofsFile> {
  const response = await fetch(url, { cache: "no-store" }).catch(() => undefined);
  if (!response?.ok) {
    throw new TriptychError("INDEXER_UNAVAILABLE", "Fables' proofs file can't be read", {
      url,
      status: response?.status,
    });
  }
  return (await response.json()) as ProofsFile;
}
