import type { Address, ContractEventName, Hex, WatchContractEventOnLogsParameter } from "viem";
import type {
  triptychMarketManagerAbi,
  triptychPositionManagerAbi,
  uniswapV3PoolAbi,
  uniswapV4PoolManagerAbi,
} from "../abis";

/** A swap in a watched pool, the same shape for every DEX */
export interface RealtimeSwapEvent {
  /** The pool's address (Uniswap v3) or id (Uniswap v4, Fables) in lowercase: a key for maps */
  pool: string;
  /** The same as the chain wrote it, for reads */
  poolRef: Address | Hex;
  txHash: Hex;
  logIndex: number;
  blockNumber: bigint;
  /** The pool's price after the swap */
  sqrtPriceX96: bigint;
  /** The pool's tick after the swap */
  tick: number;
  /** The pool's in-range liquidity after the swap */
  liquidity: bigint;
  /** The swap fee paid, in pips. Only a Uniswap v4 or Fables swap carries it (a dynamic fee too) */
  feePips?: number;
  /** What the swapper paid of token0 */
  in0: bigint;
  /** What the swapper paid of token1 */
  in1: bigint;
  /** What the swapper received of token0 */
  out0: bigint;
  /** What the swapper received of token1 */
  out1: bigint;
}

interface LiquidityChange {
  /** The pool's address or id in lowercase, as in `RealtimeSwapEvent` */
  pool: string;
  /** Liquidity added (true) or removed */
  add: boolean;
  txHash: Hex;
  logIndex: number;
  blockNumber: bigint;
  tickLower: number;
  tickUpper: number;
  /** The same string for every change of one position in a pool (its owner and range, and its salt on v4) */
  position: string;
}

/**
 * Liquidity added to or removed from a watched pool. A Uniswap v3 event (`kind: "v3"`) carries the two token
 * amounts; a Uniswap v4 or Fables one (`kind: "v4"`) carries the liquidity, from which the amounts follow at the
 * pool's price
 */
export type RealtimeLiquidityEvent =
  | (LiquidityChange & { kind: "v3"; amount0: bigint; amount1: bigint })
  | (LiquidityChange & { kind: "v4"; liquidityDelta: bigint });

/** A position manager's event, decoded: `eventName` says which one and narrows `args` */
export type PositionManagerLog = WatchContractEventOnLogsParameter<
  typeof triptychPositionManagerAbi,
  ContractEventName<typeof triptychPositionManagerAbi>,
  true
>[number];

/** A market manager's event, decoded: `eventName` says which one and narrows `args` */
export type MarketManagerLog = WatchContractEventOnLogsParameter<
  typeof triptychMarketManagerAbi,
  ContractEventName<typeof triptychMarketManagerAbi>,
  true
>[number];

type V3Log<name extends "Swap" | "Mint" | "Burn"> = WatchContractEventOnLogsParameter<
  typeof uniswapV3PoolAbi,
  name,
  true
>[number];
type V4Log<name extends "Swap" | "ModifyLiquidity"> = WatchContractEventOnLogsParameter<
  typeof uniswapV4PoolManagerAbi,
  name,
  true
>[number];

// v3 amounts are the pool's balance change (positive: paid in); v4 amounts the swapper's (negative: paid in)
const positive = (x: bigint) => (x > 0n ? x : 0n);
const negative = (x: bigint) => (x < 0n ? -x : 0n);

export function v3SwapEvent({ address, args: a, transactionHash, logIndex, blockNumber }: V3Log<"Swap">) {
  const swap: RealtimeSwapEvent = {
    pool: address.toLowerCase(),
    poolRef: address,
    txHash: transactionHash,
    logIndex,
    blockNumber,
    sqrtPriceX96: a.sqrtPriceX96,
    tick: a.tick,
    liquidity: a.liquidity,
    in0: positive(a.amount0),
    in1: positive(a.amount1),
    out0: negative(a.amount0),
    out1: negative(a.amount1),
  };
  return swap;
}

export function v4SwapEvent({ args: a, transactionHash, logIndex, blockNumber }: V4Log<"Swap">) {
  const swap: RealtimeSwapEvent = {
    pool: a.id.toLowerCase(),
    poolRef: a.id,
    txHash: transactionHash,
    logIndex,
    blockNumber,
    sqrtPriceX96: a.sqrtPriceX96,
    tick: a.tick,
    liquidity: a.liquidity,
    feePips: a.fee,
    in0: negative(a.amount0),
    in1: negative(a.amount1),
    out0: positive(a.amount0),
    out1: positive(a.amount1),
  };
  return swap;
}

/** Null for a burn of no liquidity: on v3 that only books the position's fees */
export function v3LiquidityEvent(log: V3Log<"Mint"> | V3Log<"Burn">, add: boolean): RealtimeLiquidityEvent | null {
  const a = log.args;
  if (a.amount === 0n) return null;
  return {
    kind: "v3",
    pool: log.address.toLowerCase(),
    add,
    txHash: log.transactionHash,
    logIndex: log.logIndex,
    blockNumber: log.blockNumber,
    tickLower: a.tickLower,
    tickUpper: a.tickUpper,
    position: `${a.owner.toLowerCase()}:${a.tickLower}:${a.tickUpper}`,
    amount0: a.amount0,
    amount1: a.amount1,
  };
}

/** Null for a change of no liquidity: on v4 that only collects the position's fees */
export function v4LiquidityEvent(log: V4Log<"ModifyLiquidity">): RealtimeLiquidityEvent | null {
  const a = log.args;
  if (a.liquidityDelta === 0n) return null;
  return {
    kind: "v4",
    pool: a.id.toLowerCase(),
    add: a.liquidityDelta > 0n,
    txHash: log.transactionHash,
    logIndex: log.logIndex,
    blockNumber: log.blockNumber,
    tickLower: a.tickLower,
    tickUpper: a.tickUpper,
    position: `${a.sender.toLowerCase()}:${a.tickLower}:${a.tickUpper}:${a.salt}`,
    liquidityDelta: a.liquidityDelta,
  };
}
