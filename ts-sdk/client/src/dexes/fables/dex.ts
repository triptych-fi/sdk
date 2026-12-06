import { type Address, zeroAddress } from "viem";
import { fablesAdapterAbi } from "../../abis";
import { type BaseClient, once } from "../../client";
import { TriptychError } from "../../errors";
import { sameToken } from "../../router";
import { missingSpec } from "../shared";
import type { Dex, ResolvedPool, V4PoolKey } from "../types";
import {
  encodeV4Route,
  type FoundV4Pool,
  findV4Pool,
  positionKey,
  quoteV4,
  readV4Pool,
  v4SwapFeeWad,
} from "../uniswap-v4";
import { DYNAMIC_FEE, encodeFablesMintData } from "./encode";

/** Whether the deployment's adapter takes this hook (its list is fixed at deploy) */
function isFablesHook(client: BaseClient, hooks: Address): Promise<boolean> {
  const adapter = client.deployment.contracts.adapter;
  return once(client.publicClient, `fablesHook:${adapter.toLowerCase()}:${hooks.toLowerCase()}`, () =>
    client.publicClient.readContract({
      address: adapter,
      abi: fablesAdapterAbi,
      functionName: "isHook",
      args: [hooks],
    }),
  );
}

async function toResolvedPool(client: BaseClient, pool: FoundV4Pool): Promise<ResolvedPool> {
  const { key, id, sqrtPriceX96 } = pool;
  return {
    ref: { fee: key.fee, tickSpacing: key.tickSpacing, v4Key: key },
    id,
    sqrtPriceX96,
    swapFeeWad: await v4SwapFeeWad(client, pool),
    route: () => encodeV4Route([key]),
  };
}

/** Fables: Uniswap v4 pools whose hook keeps an LP ledger. A pool is named by its hook and tick spacing */
export const fablesDex: Dex = {
  key: "fables",

  async resolvePool(client, pair, spec) {
    if (spec.tickSpacing === undefined || !spec.hooks || sameToken(spec.hooks, zeroAddress))
      throw missingSpec("hooks and tickSpacing", spec);
    if (!(await isFablesHook(client, spec.hooks)))
      throw new TriptychError("INVALID_INPUT", "This deployment takes no pools of this hook", { hooks: spec.hooks });
    const pool = await findV4Pool(client, pair, spec.fee ?? DYNAMIC_FEE, spec.tickSpacing, spec.hooks);
    return toResolvedPool(client, pool);
  },

  async positionPool(client, id) {
    const key = await positionKey(client, id, async () => {
      const [key] = await client.publicClient.readContract({
        address: client.deployment.contracts.adapter,
        abi: fablesAdapterAbi,
        functionName: "positions",
        args: [id],
      });
      return key as V4PoolKey;
    });
    return toResolvedPool(client, await readV4Pool(client, key));
  },

  routePools: (pool) => [pool.ref],

  // Uniswap's V4Quoter runs the hook as a swap would, so its fee is in the quote
  quote: (client, pool, swap) => (pool.v4Key ? quoteV4(client, pool.v4Key, swap) : Promise.resolve(null)),

  mintData(_pair, pool, mint) {
    if (!pool.v4Key) throw new TriptychError("INVALID_INPUT", "A Fables mint needs the pool's key");
    return encodeFablesMintData({ poolKey: pool.v4Key, ...mint });
  },
};
