import type { Address, Hex, PublicClient } from "viem";
import { uniswapV3PoolAbi, uniswapV4StateViewAbi } from "../abis";
import type { ProtocolFee } from "../metrics";
import { chainDeployments } from "./shared";

/**
 * Uniswap's fee switch on a pool, per token paid in: `[token0 in, token1 in]`. A swap event doesn't carry it, and
 * `lpFee` needs it to know what a swap paid the liquidity providers. `pool` is an address (Uniswap v3) or an id
 * (Uniswap v4, Fables). v3 `slot0.feeProtocol`: 1/n per token (low 4 bits token0, high 4 token1); v4
 * `slot0.protocolFee`: pips (low 12 bits token0 in, high 12 token1 in)
 *
 * @throws TriptychError `INVALID_INPUT` when the client names no chain, or Triptych isn't deployed on it
 */
export async function readPoolProtocolFee(
  publicClient: PublicClient,
  pool: Address | Hex,
): Promise<[ProtocolFee, ProtocolFee]> {
  if (pool.length === 66) {
    const slot0 = await publicClient.readContract({
      address: chainDeployments(publicClient)[0].external.uniswapV4StateView,
      abi: uniswapV4StateViewAbi,
      functionName: "getSlot0",
      args: [pool],
    });
    return [{ pips: slot0[2] & 0xfff }, { pips: slot0[2] >> 12 }];
  }
  const slot0 = await publicClient.readContract({ address: pool, abi: uniswapV3PoolAbi, functionName: "slot0" });
  return [{ div: slot0[5] % 16 }, { div: slot0[5] >> 4 }];
}
