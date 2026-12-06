import { encodeAbiParameters, type Hex, keccak256 } from "viem";
import type { MintRange, V4PoolKey } from "../types";

/** v4's dynamic-fee flag in a pool key's `fee`: the pool's hook sets each swap's fee */
export const DYNAMIC_FEE = 0x800000;

/** `open` data for UniswapV4Adapter: mint a new position in `poolKey` (native ETH is paid in WETH) */
export function encodeV4MintData(args: { poolKey: V4PoolKey } & MintRange): Hex {
  return encodeAbiParameters(
    [
      {
        type: "tuple",
        components: [
          {
            name: "poolKey",
            type: "tuple",
            components: [
              { name: "currency0", type: "address" },
              { name: "currency1", type: "address" },
              { name: "fee", type: "uint24" },
              { name: "tickSpacing", type: "int24" },
              { name: "hooks", type: "address" },
            ],
          },
          { name: "tickLower", type: "int24" },
          { name: "tickUpper", type: "int24" },
          { name: "liquidity", type: "uint128" },
        ],
      },
    ],
    [
      {
        poolKey: args.poolKey,
        tickLower: args.tickLower,
        tickUpper: args.tickUpper,
        liquidity: args.liquidity ?? 0n,
      },
    ],
  );
}

/**
 * A route for UniswapV4Swapper: the pools in swap order, tokenIn's first (`abi.encode(PoolKey[])`). Pools without a
 * hook only; native ETH (currency 0x0) is paid and received as WETH
 */
export function encodeV4Route(keys: readonly V4PoolKey[]): Hex {
  return encodeAbiParameters(
    [
      {
        type: "tuple[]",
        components: [
          { name: "currency0", type: "address" },
          { name: "currency1", type: "address" },
          { name: "fee", type: "uint24" },
          { name: "tickSpacing", type: "int24" },
          { name: "hooks", type: "address" },
        ],
      },
    ],
    [keys.map((k) => ({ ...k }))],
  );
}

/** A v4 pool's id: the hash of its key, as the PoolManager and StateView name it */
export function v4PoolId(key: V4PoolKey): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "address" }, { type: "address" }, { type: "uint24" }, { type: "int24" }, { type: "address" }],
      [key.currency0, key.currency1, key.fee, key.tickSpacing, key.hooks],
    ),
  );
}
