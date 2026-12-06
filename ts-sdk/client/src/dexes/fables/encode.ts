import { encodeAbiParameters, type Hex } from "viem";
import type { RouterPlan } from "../../router";
import type { MintRange, V4PoolKey } from "../types";
import { DYNAMIC_FEE } from "../uniswap-v4/encode";

/** The fee field of a pool whose hook sets its fee: every Fables pool's */
export { DYNAMIC_FEE };

/** `TriptychFablesRouter.ACTION_SETTLE_REWARDS` (DEX-local opcode in `128..255`) */
export const FABLES_ACTION_SETTLE_REWARDS = 128;

/**
 * Appends `TriptychFablesRouter`'s settle-rewards step to `plan`: claims the FABLES Fables' stream settled to `id` into
 * the position from its leaf (`FablesSettlement.args`), so a later `claimRewards` or full `redeem` pays them. Skipped
 * when the leaf was already claimed; a proof of an older root reverts the call
 */
export function settleFablesRewards(
  plan: RouterPlan,
  id: bigint,
  cumulative: bigint,
  proof: readonly Hex[],
): RouterPlan {
  return plan.dex(
    FABLES_ACTION_SETTLE_REWARDS,
    encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }, { type: "bytes32[]" }], [id, cumulative, proof]),
  );
}

/**
 * `open` data for FablesAdapter: a new position in the Fables pool `poolKey`, always staked for FABLES (the same pool
 * earns swap fees as a plain position through the Uniswap v4 deployment). Native ETH is paid in WETH
 */
export function encodeFablesMintData(args: { poolKey: V4PoolKey } & MintRange): Hex {
  return encodeAbiParameters(
    [
      {
        type: "tuple",
        components: [
          {
            name: "poolKey",
            type: "tuple",
            components: [
              { name: "currency0", type: "address" },
              { name: "currency1", type: "address" },
              { name: "fee", type: "uint24" },
              { name: "tickSpacing", type: "int24" },
              { name: "hooks", type: "address" },
            ],
          },
          { name: "tickLower", type: "int24" },
          { name: "tickUpper", type: "int24" },
          { name: "liquidity", type: "uint128" },
        ],
      },
    ],
    [
      {
        poolKey: args.poolKey,
        tickLower: args.tickLower,
        tickUpper: args.tickUpper,
        liquidity: args.liquidity ?? 0n,
      },
    ],
  );
}
