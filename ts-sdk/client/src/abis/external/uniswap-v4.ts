import { parseAbi } from "viem";

/** Uniswap v4's StateView: a pool's price and in-range liquidity by pool id */
export const uniswapV4StateViewAbi = /*#__PURE__*/ parseAbi([
  "function getSlot0(bytes32 poolId) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)",
  "function getLiquidity(bytes32 poolId) view returns (uint128 liquidity)",
]);

/** Uniswap v4's PoolManager: every pool's swaps and liquidity changes, by pool id (a Fables pool is one of its pools) */
export const uniswapV4PoolManagerAbi = /*#__PURE__*/ parseAbi([
  "event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)",
  "event ModifyLiquidity(bytes32 indexed id, address indexed sender, int24 tickLower, int24 tickUpper, int256 liquidityDelta, bytes32 salt)",
]);

/** Uniswap v4's PositionManager: the PoolManager it mints in */
export const uniswapV4PositionManagerAbi = /*#__PURE__*/ parseAbi(["function poolManager() view returns (address)"]);

/**
 * V4Quoter, single pool, exact input: what a swap would give. Not a view (it runs the swap and reverts), so declared
 * as one to be read with eth_call
 */
export const uniswapV4QuoterAbi = /*#__PURE__*/ parseAbi([
  "struct PoolKey { address currency0; address currency1; uint24 fee; int24 tickSpacing; address hooks; }",
  "struct QuoteExactSingleParams { PoolKey poolKey; bool zeroForOne; uint128 exactAmount; bytes hookData; }",
  "function quoteExactInputSingle(QuoteExactSingleParams params) view returns (uint256 amountOut, uint256 gasEstimate)",
]);
