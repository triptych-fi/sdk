import * as core from "@triptych-fi/sdk-core";

/** A pool's protocol fee: Uniswap v3's `1 / div` of the swap fee (0 for none), or v4's `pips` of the amount in */
export type ProtocolFee = { div: number } | { pips: number };

/** The liquidity providers' fee on a swap's `amountIn` at a swap fee of `feePips`, less the protocol's, rounded down */
export function lpFee(amountIn: bigint, feePips: number, protocol: ProtocolFee): bigint {
  const cut: core.ProtocolFee = "pips" in protocol ? { pips: protocol.pips } : { divisor: protocol.div };
  return BigInt(core.lpFee({ amountIn: amountIn.toString(), feePips, protocol: cut }));
}

/** What `liquidity` in range earns of `fee` paid to the pool's `activeLiquidity`, rounded down */
export const feeShare = (fee: bigint, liquidity: bigint, activeLiquidity: bigint): bigint =>
  BigInt(core.feeShare(fee.toString(), liquidity.toString(), activeLiquidity.toString()));

/** A position's fee record at its last checkpoint: the fee growth inside its range then (Q128) and what it was owed */
export interface FeeCheckpoint {
  feeGrowthInside0X128: bigint;
  feeGrowthInside1X128: bigint;
  owed0: bigint;
  owed1: bigint;
}

/**
 * A position's uncollected fees, as a collect would pay them: what it was `last` owed plus its `liquidity`'s share of
 * the fee growth inside its range since (Q128, from its pool or its adapter's ledger). The contracts' `FeeLogic.pending`,
 * which is Uniswap's own rule, so it holds for a Uniswap v3 or v4 position too
 */
export function feesPending(
  liquidity: bigint,
  last: FeeCheckpoint,
  feeGrowthInside0X128: bigint,
  feeGrowthInside1X128: bigint,
): { amount0: bigint; amount1: bigint } {
  const owed = core.feesPending({
    checkpoint: {
      feeGrowthInside0X128: last.feeGrowthInside0X128.toString(),
      feeGrowthInside1X128: last.feeGrowthInside1X128.toString(),
      owed0: last.owed0.toString(),
      owed1: last.owed1.toString(),
    },
    balance: liquidity.toString(),
    feeGrowth0X128: feeGrowthInside0X128.toString(),
    feeGrowth1X128: feeGrowthInside1X128.toString(),
  });
  return { amount0: BigInt(owed.amount0), amount1: BigInt(owed.amount1) };
}
