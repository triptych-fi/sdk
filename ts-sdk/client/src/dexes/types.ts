import type { Address, Hex } from "viem";
import type { BaseClient } from "../client";
import type { SwapQuote, SwapRequest } from "../router";

/** A Uniswap v4 pool key */
export interface V4PoolKey {
  currency0: Address;
  currency1: Address;
  fee: number;
  tickSpacing: number;
  hooks: Address;
}

/** The DEXes the SDK supports, by their deployment key */
export type DexKey = "uniswap-v3" | "uniswap-v4" | "fables";

/** A sorted pair: token0 is the lower address */
export interface SortedPair {
  token0: Address;
  token1: Address;
}

/** The pool a position is minted in: v3 by its fee, v4 and Fables by its key */
export interface PoolRef {
  fee: number;
  tickSpacing: number;
  v4Key?: V4PoolKey;
}

/**
 * Which pool of the deployment's DEX, the least that identifies it:
 *
 * - Uniswap v3: `{ fee }` (hundredths of a bip: 3000 = 0.30%)
 * - Uniswap v4: `{ fee, tickSpacing }`, plus `hooks` for a hooked pool
 * - Fables: `{ hooks, tickSpacing }` (its pools' fee is set by the hook)
 */
export interface PoolSpec {
  fee?: number;
  tickSpacing?: number;
  hooks?: Address;
}

/** A pool as the intents use it: where it is, its price now, and how to swap through it */
export interface ResolvedPool {
  /** The pool for the flows' mint data */
  ref: PoolRef;
  /** The pool contract (v3) or pool id (v4) */
  id: Address | Hex;
  sqrtPriceX96: bigint;
  /** Its swap fee, 1e18 = 100% */
  swapFeeWad: bigint;
  /** A swap through it, either way */
  route: (tokenIn: Address, tokenOut: Address) => Hex;
}

/**
 * A mint's range and sizing. `liquidity`: the exact liquidity `openExact` mints; 0 or unset: `open` mints what the
 * pushed tokens make
 */
export interface MintRange {
  tickLower: number;
  tickUpper: number;
  liquidity?: bigint;
}

/**
 * Everything the SDK does differently per DEX, the way each DEX's adapter does it for the contracts. Intents and flows
 * only ever go through this, so adding a DEX is one more folder in `dexes/`
 */
export interface Dex {
  key: DexKey;
  /**
   * Finds the pool `spec` names for a sorted pair and reads its price.
   *
   * @throws TriptychError `POOL_NOT_FOUND` when the DEX has no such pool, `INVALID_INPUT` when `spec` lacks what it needs
   */
  resolvePool(client: BaseClient, pair: SortedPair, spec: PoolSpec): Promise<ResolvedPool>;
  /** The pool an open position sits in, read from the deployment's adapter */
  positionPool(client: BaseClient, id: bigint, pair: SortedPair): Promise<ResolvedPool>;
  /** The pools an intent quotes its swaps across */
  routePools(pool: ResolvedPool): PoolRef[];
  /** What `swap` through `pool` pays, from the DEX's own quoter; null where the chain has no quoter for it */
  quote(client: BaseClient, pool: PoolRef, swap: SwapRequest): Promise<SwapQuote | null>;
  /** The adapter's `open` data for a mint in `pool` */
  mintData(pair: SortedPair, pool: PoolRef, mint: MintRange): Hex;
}
