import type { Address } from "viem";
import type { MarketView, PairView } from "../../client";
import type { PoolRef } from "../../dexes";

/** What a position borrows: both tokens in the range's ratio (`"pair"`), or only one of the sorted pair's tokens */
export type BorrowMode = "pair" | "token0" | "token1";
/** What an open borrows: a mode, or a mix with `token0Bps` of the debt's value in token0 and the rest in token1 */
export type OpenBorrow = BorrowMode | { token0Bps: number };

/** Everything an open is computed from: the pool and range, the chain's state for the pair, and what the user chose */
export interface OpenInputs {
  pair: { token0: Address; token1: Address };
  pool: PoolRef;
  pairView: PairView;
  decimals0: number;
  decimals1: number;
  tickLower: number;
  tickUpper: number;
  /** Margin in token units (the context's `native` token is sent as ETH with the call, any other pulled from the wallet) */
  margin0: bigint;
  margin1: bigint;
  leverageWad: bigint;
  borrow: OpenBorrow;
  /** Swap into the range's ratio; false adds only what fits */
  swap: boolean;
  borrowFeeWad: bigint;
  markets?: readonly MarketView[];
  /** The pool's price, where the DEX mints */
  poolSqrtPriceX96?: bigint;
}
