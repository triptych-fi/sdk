import { parseAbi } from "viem";

/** Uniswap v4's StateView: a pool's price and in-range liquidity by pool id */
export const uniswapV4StateViewAbi = /*#__PURE__*/ parseAbi([
  "function getSlot0(bytes32 poolId) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)",
  "function getLiquidity(bytes32 poolId) view returns (uint128 liquidity)",
]);

/**
 * V4Quoter, single pool, exact input: what a swap would give. Not a view (it runs the swap and reverts), so declared
 * as one to be read with eth_call
 */
export const uniswapV4QuoterAbi = /*#__PURE__*/ parseAbi([
  "struct PoolKey { address currency0; address currency1; uint24 fee; int24 tickSpacing; address hooks; }",
  "struct QuoteExactSingleParams { PoolKey poolKey; bool zeroForOne; uint128 exactAmount; bytes hookData; }",
  "function quoteExactInputSingle(QuoteExactSingleParams params) view returns (uint256 amountOut, uint256 gasEstimate)",
]);
