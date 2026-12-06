import { type Address, zeroAddress } from "viem";
import { fablesHookAbi, uniswapV4AdapterAbi, uniswapV4QuoterAbi, uniswapV4StateViewAbi } from "../../abis";
import { type BaseClient, once } from "../../client";
import { TriptychError } from "../../errors";
import { type SwapQuote, type SwapRequest, sameToken } from "../../router";
import { missingSpec, pipsWad } from "../shared";
import type { Dex, ResolvedPool, SortedPair, V4PoolKey } from "../types";
import { DYNAMIC_FEE, encodeV4MintData, encodeV4Route, v4PoolId } from "./encode";

/** A v4 pool found by its key, with its price now */
export interface FoundV4Pool {
  key: V4PoolKey;
  id: ReturnType<typeof v4PoolId>;
  sqrtPriceX96: bigint;
  /** The LP fee in the pool's state, in pips: the key's on a fixed-fee pool, the hook's last stored one on a dynamic-fee pool */
  lpFee: number;
}

async function readSlot0(client: BaseClient, key: V4PoolKey): Promise<FoundV4Pool> {
  const id = v4PoolId(key);
  const [sqrtPriceX96, , , lpFee] = await client.publicClient.readContract({
    address: client.deployment.external.uniswapV4StateView,
    abi: uniswapV4StateViewAbi,
    functionName: "getSlot0",
    args: [id],
  });
  return { key, id, sqrtPriceX96, lpFee };
}

/**
 * The pair's v4 pool with this fee, spacing and hook. Pools of ETH name it address(0) (always `currency0`) where Triptych
 * pairs name WETH: that native key is tried whenever either token is WETH, regardless of address sort order.
 *
 * @throws TriptychError `POOL_NOT_FOUND` when neither key has a pool
 */
export async function findV4Pool(
  client: BaseClient,
  { token0, token1 }: SortedPair,
  fee: number,
  tickSpacing: number,
  hooks: Address,
): Promise<FoundV4Pool> {
  const weth = client.deployment.external.weth;
  const erc20Key: V4PoolKey = { currency0: token0, currency1: token1, fee, tickSpacing, hooks };
  const nativeOther = sameToken(token0, weth) ? token1 : sameToken(token1, weth) ? token0 : undefined;
  const keys = nativeOther
    ? [erc20Key, { currency0: zeroAddress, currency1: nativeOther, fee, tickSpacing, hooks }]
    : [erc20Key];
  const found = await Promise.all(keys.map((key) => readSlot0(client, key)));
  const hit = found.find((pool) => pool.sqrtPriceX96 > 0n);
  if (!hit) throw new TriptychError("POOL_NOT_FOUND", "Uniswap v4 has no such pool", { poolId: v4PoolId(erc20Key) });
  return hit;
}

/** The pool a v4-style adapter's position sits in: its `positions(id)` starts with the pool key */
export function positionKey(client: BaseClient, id: bigint, read: () => Promise<V4PoolKey>): Promise<V4PoolKey> {
  const adapter = client.deployment.contracts.adapter;
  return once(client.publicClient, `v4PosKey:${adapter.toLowerCase()}:${id}`, async () => {
    const key = await read();
    if (key.currency1 === zeroAddress)
      throw new TriptychError("POSITION_NOT_FOUND", "No position with this id", { id: String(id) });
    return key;
  });
}

/** What `swap` through the pool `key` pays, from Uniswap's V4Quoter; null where the chain has none */
export async function quoteV4(client: BaseClient, key: V4PoolKey, swap: SwapRequest): Promise<SwapQuote | null> {
  const { uniswapV4Quoter, weth } = client.deployment.external;
  if (!uniswapV4Quoter) return null;
  // A native-ETH pool's currency0 is address 0; the router holds WETH
  const currencyIn: Address =
    sameToken(swap.tokenIn, weth) && sameToken(key.currency0, zeroAddress) ? zeroAddress : swap.tokenIn;
  const [amountOut, gasUnits] = await client.publicClient.readContract({
    address: uniswapV4Quoter,
    abi: uniswapV4QuoterAbi,
    functionName: "quoteExactInputSingle",
    args: [
      {
        poolKey: key,
        zeroForOne: sameToken(currencyIn, key.currency0),
        exactAmount: swap.amountIn,
        hookData: "0x",
      },
    ],
  });
  return { route: encodeV4Route([key]), amountOut, gasUnits };
}

/** A whole swap: no v4 fee is above it, in pips */
const MAX_FEE_PIPS = 1_000_000;

/**
 * A v4 pool's swap fee, for sizing a swap (the swap's own minimum out is what protects it). A fixed-fee pool's is
 * its key's. A dynamic-fee pool's is its hook's: Fables' hooks answer `currentFee` per direction, the higher of which
 * stands for the pool's; any other hook reads as the fee it last stored in the pool, which is all v4 itself shows
 * (a hook that sets the fee inside each swap is then sized a little off, never unsendable)
 */
export async function v4SwapFeeWad(client: BaseClient, { key, id, lpFee }: FoundV4Pool): Promise<bigint> {
  if (key.fee !== DYNAMIC_FEE) return pipsWad(key.fee);
  const hook = { address: key.hooks, abi: fablesHookAbi, functionName: "currentFee" } as const;
  const fees = await Promise.all([
    client.publicClient.readContract({ ...hook, args: [id, true] }),
    client.publicClient.readContract({ ...hook, args: [id, false] }),
  ]).catch(() => null);
  const fee = fees ? Math.max(...fees) : lpFee;
  return pipsWad(fee <= MAX_FEE_PIPS ? fee : lpFee);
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

/**
 * The v4 pool `key` names, with its price now
 *
 * @throws TriptychError `POOL_NOT_FOUND` when it has none
 */
export async function readV4Pool(client: BaseClient, key: V4PoolKey): Promise<FoundV4Pool> {
  const pool = await readSlot0(client, key);
  if (pool.sqrtPriceX96 === 0n)
    throw new TriptychError("POOL_NOT_FOUND", "Uniswap v4 has no such pool", { poolId: pool.id });
  return pool;
}

export const uniswapV4Dex: Dex = {
  key: "uniswap-v4",

  async resolvePool(client, pair, spec) {
    if (spec.fee === undefined || spec.tickSpacing === undefined) throw missingSpec("fee and tickSpacing", spec);
    return toResolvedPool(
      client,
      await findV4Pool(client, pair, spec.fee, spec.tickSpacing, spec.hooks ?? zeroAddress),
    );
  },

  async positionPool(client, id) {
    const key = await positionKey(client, id, async () => {
      const [key] = await client.publicClient.readContract({
        address: client.deployment.contracts.adapter,
        abi: uniswapV4AdapterAbi,
        functionName: "positions",
        args: [id],
      });
      return key;
    });
    return toResolvedPool(client, await readV4Pool(client, key));
  },

  routePools: (pool) => [pool.ref],

  // Uniswap's V4Quoter runs a pool's hook as a swap would, so a hooked pool's fee is in the quote
  quote: (client, pool, swap) => (pool.v4Key ? quoteV4(client, pool.v4Key, swap) : Promise.resolve(null)),

  mintData(_pair, pool, mint) {
    if (!pool.v4Key) throw new TriptychError("INVALID_INPUT", "A Uniswap v4 mint needs the pool's key");
    return encodeV4MintData({ poolKey: pool.v4Key, ...mint });
  },
};
