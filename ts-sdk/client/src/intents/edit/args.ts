import type { Address } from "viem";
import type { Routing } from "../routes";

/** What every intent on a position takes */
export interface PositionArgs {
  /** The position's owner: the wallet that will send */
  account: Address;
  /** The position id */
  id: bigint;
}

export interface Tolerant {
  /** Slippage tolerance in basis points. Default 50 (0.5%) */
  slippageBps?: bigint;
}

/** How the intent's swaps are routed: the DEX's best pool by default, aggregators too when given */
export type Routed = Routing;

export interface Native {
  /** Pay wrapped-native amounts (WETH) as ETH with the call (default). False pulls WETH like any token */
  payNative?: boolean;
}
