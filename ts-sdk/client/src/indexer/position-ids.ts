import * as core from "@triptych-fi/sdk-core";
import type { Address } from "viem";
import { type BaseClient, loadCore, type TriptychDeployment } from "../client";
import type { IndexerClient } from "./client";

/**
 * The ids of the positions `account` holds in `client`'s set, which the chain cannot list: every DEX's for
 * `createTriptychClient`'s client, one DEX's for that DEX's own client (`triptych.dex(key)`). First waits for the
 * indexer to reach the chain's head (up to `timeoutMs`, default 10,000), so a position opened a moment ago is there.
 * Read their live state with `client.positionsOrUnpriced(account, ids)`.
 *
 * @example
 * const ids = await positionIds(indexer, triptych, account);
 * const { priced } = await triptych.positionsOrUnpriced(account, ids);
 *
 * @throws TriptychError `INDEXER_UNAVAILABLE`
 */
export async function positionIds(
  indexer: IndexerClient,
  client: Pick<BaseClient, "publicClient"> &
    ({ deployment: TriptychDeployment } | { deployments: readonly TriptychDeployment[] }),
  account: Address,
  options: { timeoutMs?: number } = {},
): Promise<bigint[]> {
  const head = await client.publicClient.getBlockNumber({ cacheTime: 0 }).catch(() => 0n);
  await Promise.all([indexer.waitUntilIndexed(head, options), loadCore()]);
  const deployments = "deployments" in client ? client.deployments : [client.deployment];
  const positionManagers = deployments.map((d) => d.contracts.positionManager.toLowerCase());
  const adapterIndexes = deployments.map((d) => d.adapterIndex);
  return (await indexer.heldPositions(account))
    .filter((p) => positionManagers.includes(p.positionManager.toLowerCase()))
    .map((p) => BigInt(p.positionId))
    .filter((id) => adapterIndexes.includes(core.positionAdapterIndex(id.toString())));
}
