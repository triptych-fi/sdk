import { type Address, encodeAbiParameters, encodePacked, type Hex } from "viem";
import { TriptychError } from "../../errors";
import type { MintRange } from "../types";

/** `open` data for UniswapV3Adapter: mint a new position in the token0/token1/fee pool */
export function encodeV3MintData(args: { token0: Address; token1: Address; fee: number } & MintRange): Hex {
  return encodeAbiParameters(
    [
      {
        type: "tuple",
        components: [
          { name: "token0", type: "address" },
          { name: "token1", type: "address" },
          { name: "fee", type: "uint24" },
          { name: "tickLower", type: "int24" },
          { name: "tickUpper", type: "int24" },
          { name: "liquidity", type: "uint128" },
        ],
      },
    ],
    [
      {
        token0: args.token0,
        token1: args.token1,
        fee: args.fee,
        tickLower: args.tickLower,
        tickUpper: args.tickUpper,
        liquidity: args.liquidity ?? 0n,
      },
    ],
  );
}

/**
 * A route for UniswapV3Swapper: the packed path tokenIn, fee, token, fee, …, tokenOut (tokenIn first in both
 * directions, exact output too). Only the v3 factory's pools
 */
export function encodeV3Route(tokens: readonly Address[], fees: readonly number[]): Hex {
  if (tokens.length !== fees.length + 1 || fees.length === 0)
    throw new TriptychError("INVALID_INPUT", "a v3 route is n+1 tokens and n fees");
  // token, fee, token, …, token: each hop's fee sits between its two tokens
  const types = tokens.flatMap((_, i) => (i < fees.length ? (["address", "uint24"] as const) : (["address"] as const)));
  const values = tokens.flatMap((token, i) => {
    const fee = fees[i];
    return fee === undefined ? [token] : [token, fee];
  });
  return encodePacked(types, values);
}
