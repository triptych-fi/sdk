import { type Address, zeroAddress } from "viem";
import { uniswapV3AdapterAbi, uniswapV3FactoryAbi, uniswapV3PoolAbi, uniswapV3QuoterAbi } from "../../abis";
import { type BaseClient, once } from "../../client";
import { TriptychError } from "../../errors";
import { missingSpec, pipsWad } from "../shared";
import type { Dex, ResolvedPool, SortedPair } from "../types";
import { encodeV3MintData, encodeV3Route } from "./encode";

/** Uniswap v3's standard fee tiers, the pools an intent's swaps are quoted across */
export const V3_FEE_TIERS = [100, 500, 3000, 10000] as const;

/** The pair's pool for `fee`, from the factory the adapter mints through (read once per client) */
function findPool(client: BaseClient, { token0, token1 }: SortedPair, fee: number): Promise<Address> {
  const { publicClient } = client;
  const adapter = client.deployment.contracts.adapter;
  const key = `v3Pool:${adapter.toLowerCase()}:${token0.toLowerCase()}:${token1.toLowerCase()}:${fee}`;
  return once(publicClient, key, async () => {
    const factory = await once(publicClient, `v3Factory:${adapter.toLowerCase()}`, () =>
      publicClient.readContract({
        address: adapter,
        abi: uniswapV3AdapterAbi,
        functionName: "factory",
      }),
    );
    const pool = await publicClient.readContract({
      address: factory,
      abi: uniswapV3FactoryAbi,
      functionName: "getPool",
      args: [token0, token1, fee],
    });
    if (pool === zeroAddress)
      throw new TriptychError("POOL_NOT_FOUND", "Uniswap v3 has no pool with this fee for the pair", { fee });
    return pool;
  });
}

async function readPool(client: BaseClient, pool: Address, knownFee?: number): Promise<ResolvedPool> {
  const { publicClient } = client;
  const poolKey = pool.toLowerCase();
  const [[sqrtPriceX96], tickSpacing, fee] = await Promise.all([
    publicClient.readContract({ address: pool, abi: uniswapV3PoolAbi, functionName: "slot0" }),
    once(publicClient, `tickSpacing:${poolKey}`, () =>
      publicClient.readContract({ address: pool, abi: uniswapV3PoolAbi, functionName: "tickSpacing" }),
    ),
    knownFee !== undefined
      ? Promise.resolve(knownFee)
      : once(publicClient, `v3Fee:${poolKey}`, () =>
          publicClient.readContract({ address: pool, abi: uniswapV3PoolAbi, functionName: "fee" }),
        ),
  ]);
  return {
    ref: { fee, tickSpacing },
    id: pool,
    sqrtPriceX96,
    swapFeeWad: pipsWad(fee),
    route: (tokenIn, tokenOut) => encodeV3Route([tokenIn, tokenOut], [fee]),
  };
}

export const uniswapV3Dex: Dex = {
  key: "uniswap-v3",

  async resolvePool(client, pair, spec) {
    if (spec.fee === undefined) throw missingSpec("fee", spec);
    return readPool(client, await findPool(client, pair, spec.fee), spec.fee);
  },

  // The adapter keeps each position's pool (`pool, tickLower, tickUpper`); its fee tier is the pool's own
  async positionPool(client, id) {
    const { publicClient } = client;
    const adapter = client.deployment.contracts.adapter;
    const pool = await once(publicClient, `v3PosPool:${adapter.toLowerCase()}:${id}`, async () => {
      const [addr] = await publicClient.readContract({
        address: adapter,
        abi: uniswapV3AdapterAbi,
        functionName: "positions",
        args: [id],
      });
      if (addr === zeroAddress)
        throw new TriptychError("POSITION_NOT_FOUND", "No position with this id", { id: String(id) });
      return addr;
    });
    return readPool(client, pool);
  },

  // Every standard fee tier: the position's own pool is often not the deepest
  routePools: () => V3_FEE_TIERS.map((fee) => ({ fee, tickSpacing: 0 })),

  async quote(client, pool, swap) {
    const quoter = client.deployment.external.uniswapV3Quoter;
    if (!quoter) return null;
    const [amountOut, , , gasUnits] = await client.publicClient.readContract({
      address: quoter,
      abi: uniswapV3QuoterAbi,
      functionName: "quoteExactInputSingle",
      args: [
        {
          tokenIn: swap.tokenIn,
          tokenOut: swap.tokenOut,
          amountIn: swap.amountIn,
          fee: pool.fee,
          sqrtPriceLimitX96: 0n,
        },
      ],
    });
    return { route: encodeV3Route([swap.tokenIn, swap.tokenOut], [pool.fee]), amountOut, gasUnits };
  },

  mintData: (pair, pool, mint) => encodeV3MintData({ ...pair, fee: pool.fee, ...mint }),
};
