import { parseAbi } from "viem";

/** A Uniswap v3 pool: its price and tick spacing */
export const uniswapV3PoolAbi = /*#__PURE__*/ parseAbi([
  "function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)",
  "function tickSpacing() view returns (int24)",
  "function fee() view returns (uint24)",
]);

/** The Uniswap v3 factory: a pair's pool for a fee tier */
export const uniswapV3FactoryAbi = /*#__PURE__*/ parseAbi([
  "function getPool(address tokenA, address tokenB, uint24 fee) view returns (address)",
]);

/**
 * QuoterV2, single pool, exact input: what a swap would give. Not a view (it runs the swap and reverts), so declared
 * as one to be read with eth_call
 */
export const uniswapV3QuoterAbi = /*#__PURE__*/ parseAbi([
  "struct QuoteExactInputSingleParams { address tokenIn; address tokenOut; uint256 amountIn; uint24 fee; uint160 sqrtPriceLimitX96; }",
  "function quoteExactInputSingle(QuoteExactInputSingleParams params) view returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)",
]);
