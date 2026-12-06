import type { Address, Hex } from "viem";
import type { BaseClient } from "../client";
import type { SwapQuote, SwapRequest } from "../router";
import { dexOf, dexOfPool } from "./registry";
import type { MintRange, PoolRef, PoolSpec, ResolvedPool, SortedPair } from "./types";

/**
 * Finds the pool `spec` names for a sorted pair on the deployment's DEX and reads its price.
 *
 * @throws TriptychError `POOL_NOT_FOUND` when the DEX has no such pool, `INVALID_INPUT` when `spec` lacks what the DEX needs
 */
export function resolvePool(
  client: BaseClient,
  token0: Address,
  token1: Address,
  spec: PoolSpec,
): Promise<ResolvedPool> {
  return dexOf(client).resolvePool(client, { token0, token1 }, spec);
}

/** The pool an open position sits in, read from the deployment's adapter */
export function positionPool(client: BaseClient, id: bigint, token0: Address, token1: Address): Promise<ResolvedPool> {
  return dexOf(client).positionPool(client, id, { token0, token1 });
}

/** The pools an intent quotes its swaps across: every standard fee tier on Uniswap v3, the position's own pool elsewhere */
export function routePools(client: BaseClient, pool: ResolvedPool): PoolRef[] {
  return dexOf(client).routePools(pool);
}

/**
 * Quotes `swap` in each of `pools` with the DEX's own quoter (one batched request) and returns the one paying the
 * most, with its route. Null when no pool answers (no liquidity, no quoter on this chain).
 */
export async function bestQuote<P extends PoolRef>(
  client: BaseClient,
  pools: readonly P[],
  swap: SwapRequest,
): Promise<(SwapQuote & { pool: P }) | null> {
  const quotes = await Promise.all(
    pools.map(async (pool) => {
      const quote = await dexOfPool(pool)
        .quote(client, pool, swap)
        .catch(() => null);
      return quote && { ...quote, pool };
    }),
  );
  return quotes.reduce<(SwapQuote & { pool: P }) | null>(
    (best, q) => (q && (!best || q.amountOut > best.amountOut) ? q : best),
    null,
  );
}

/** The adapter's `open` data for a mint in `pool`, on the pool's DEX */
export function encodeMintData(pair: SortedPair, pool: PoolRef, mint: MintRange): Hex {
  return dexOfPool(pool).mintData(pair, pool, mint);
}

/** The spec naming a pool the SDK already resolved (a `PoolRef` from a quote or a position): for an intent's `pool` */
export const poolSpecOf = (ref: PoolRef): PoolSpec => ({
  fee: ref.v4Key?.fee ?? ref.fee,
  tickSpacing: ref.v4Key?.tickSpacing ?? ref.tickSpacing,
  hooks: ref.v4Key?.hooks,
});
