import { zeroAddress } from "viem";
import type { BaseClient } from "../client";
import { TriptychError } from "../errors";
import { sameToken } from "../router";
import { fablesDex } from "./fables";
import type { Dex, DexKey, PoolRef } from "./types";
import { uniswapV3Dex } from "./uniswap-v3";
import { uniswapV4Dex } from "./uniswap-v4";

/** Every DEX the SDK supports, by deployment key */
const DEXES: Readonly<Record<DexKey, Dex>> = {
  "uniswap-v3": uniswapV3Dex,
  "uniswap-v4": uniswapV4Dex,
  fables: fablesDex,
};

const isDexKey = (key: string): key is DexKey => Object.hasOwn(DEXES, key);

/**
 * The DEX a client's deployment lends against
 *
 * @throws TriptychError `INVALID_INPUT` for a deployment of a DEX the SDK doesn't support yet
 */
export function dexOf(client: BaseClient): Dex {
  const key = client.deployment.key;
  if (!isDexKey(key)) {
    throw new TriptychError("INVALID_INPUT", `The SDK has no pool support for deployment "${key}"`, {
      deployment: key,
    });
  }
  return DEXES[key];
}

/** The key of the DEX a client's deployment lends against */
export const venueOf = (client: BaseClient): DexKey => dexOf(client).key;

/**
 * The DEX a pool belongs to, from what names it: a v4 key (with a hook: Fables; without: Uniswap v4), or else a v3
 * fee. The Uniswap v4 adapter takes Fables' pools too (a plain position, earning swap fees): the two adapters' `open`
 * data and swap quotes are the same, so a hooked pool reads as Fables' through either
 */
export function dexOfPool(pool: PoolRef): Dex {
  if (pool.v4Key) return sameToken(pool.v4Key.hooks, zeroAddress) ? uniswapV4Dex : fablesDex;
  return uniswapV3Dex;
}
