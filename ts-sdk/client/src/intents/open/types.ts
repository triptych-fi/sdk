import type { Address } from "viem";
import type { PoolSpec } from "../../dexes";
import { NO_DEBT_HEALTH_WAD, type OpenBorrow } from "../../flows";
import type { Routing } from "../routes";

/**
 * A range, by ticks or by prices.
 *
 * Prices are human numbers (2700 = 2,700 USDG per ETH), quoted in `quote` per unit of the pair's other token. `quote`
 * defaults to the pair's token1 (the higher address). Each end is rounded to the nearest tick the pool allows; the
 * preview reports the exact range used.
 */
export type RangeInput =
  | { tickLower: number; tickUpper: number }
  | { lowerPrice: number; upperPrice: number; quote?: Address };

/** What `openPosition` takes */
export interface OpenPositionArgs extends Routing {
  /** The pair's two tokens, in any order */
  pair: { token0: Address; token1: Address };
  /** Which of the DEX's pools for the pair */
  pool: PoolSpec;
  range: RangeInput;
  /** What the wallet puts in, in token units (1 USDG = 1_000000n): one of the pair's tokens, or both */
  margin: { token: Address; amount: bigint } | readonly { token: Address; amount: bigint }[];
  /** Position size over margin: 1 borrows nothing, 3 borrows twice the margin's value. Default 1 */
  leverage?: number;
  /**
   * What is borrowed: `"pair"` (both tokens, in the range's ratio: the default), `"token0"` or `"token1"` of the
   * sorted pair, or `{ token0Bps }` for a custom split of the debt's value
   */
  borrow?: OpenBorrow;
  /** Swap margin and debt into the range's ratio (default). False adds only what fits and borrows exactly the rest */
  swap?: boolean;
  /** Slippage tolerance in basis points. Default 50 (0.5%) */
  slippageBps?: bigint;
  /** The wallet that will send: lets the preparation check its approvals */
  account?: Address;
  /** Pay wrapped-native margin (WETH) as ETH with the call (default). False pulls WETH like any token */
  payNative?: boolean;
}

/** What opening would create. Token amounts are in token units; `…Wad` values are 1e18 fixed point; USD is at oracle prices */
export interface OpenPreview {
  /** The pair, sorted as the DEX sorts it */
  token0: Address;
  token1: Address;
  decimals0: number;
  decimals1: number;
  /** The exact range used, and its prices in `quote` per unit of the other token */
  range: { tickLower: number; tickUpper: number; lowerPrice: number; upperPrice: number; quote: Address };
  /** The pool's price now, quoted like the range */
  poolPrice: number;
  inRange: boolean;
  liquidity: bigint;
  /** Tokens in the position */
  amount0: bigint;
  amount1: bigint;
  /** Position size */
  collateralUsdWad: bigint;
  marginUsdWad: bigint;
  /** Debt, opening fee included */
  debtUsdWad: bigint;
  /** What is borrowed, before the opening fee */
  debt0: bigint;
  debt1: bigint;
  /** Size over margin, as opened */
  leverageWad: bigint;
  /** Health at the liquidation check: above 1e18 is safe; {@link NO_DEBT_HEALTH_WAD} without debt */
  healthWad: bigint;
  /** Whether the contract's borrow check passes */
  allowed: boolean;
  /** The highest leverage this range opens with while keeping a 2% buffer above the liquidation line */
  maxLeverageWad: bigint;
  /**
   * Where the position gets liquidated; absent without debt. `lowerPrice` and `upperPrice` are pool prices quoted like
   * the range, the other token's USD price held fixed; an end is undefined when the position survives any move that
   * way. `token` with `lowerWad` and `upperWad` is the same in the contracts' terms: the USD price (1e18) of the
   * pair's more volatile token at liquidation
   */
  liquidation?: { lowerPrice?: number; upperPrice?: number; token: Address; lowerWad?: bigint; upperWad?: bigint };
}
