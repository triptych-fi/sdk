import * as core from "@triptych/sdk-core";
import type { Address } from "viem";
import { type BaseClient, loadCore } from "../client";
import type { IndexerClient } from "./client";

/**
 * The ids of the positions `account` holds in `client`'s deployment, which the chain cannot list. First waits for the
 * indexer to reach the chain's head (up to `timeoutMs`, default 10,000), so a position opened a moment ago is there.
 * In a set several DEXes share (Core) only the client's own DEX's positions are returned: another DEX's are read
 * through that DEX's client.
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
  client: BaseClient,
  account: Address,
  options: { timeoutMs?: number } = {},
): Promise<bigint[]> {
  const head = await client.publicClient.getBlockNumber({ cacheTime: 0 }).catch(() => 0n);
  await Promise.all([indexer.waitUntilIndexed(head, options), loadCore()]);
  const { adapterIndex, contracts } = client.deployment;
  const positionManager = contracts.positionManager.toLowerCase();
  return (await indexer.heldPositions(account))
    .filter((p) => p.positionManager.toLowerCase() === positionManager)
    .map((p) => BigInt(p.positionId))
    .filter((id) => core.positionAdapterIndex(id.toString()) === adapterIndex);
}
