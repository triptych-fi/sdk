import type * as core from "@triptych-fi/sdk-core";
import type { PairView, PositionView } from "../../client";

/** A position with what its previews need: the pair's oracle prices and risk settings, and each token's decimals */
export interface EditContext {
  position: PositionView;
  pairView: PairView;
  decimals0: number;
  decimals1: number;
  /** Debts outside the pair (a liquid token, as WETH on NVDA/USDG): an edit leaves them, the health check counts them */
  outsideDebts?: readonly OutsideDebtRisk[];
}

/** A debt in a token outside the pair, with the token's oracle price, decimals and σ */
export interface OutsideDebtRisk {
  assets: bigint;
  priceWad: bigint;
  decimals: number;
  sigmaWad: bigint;
}

/** A position after an edit: its liquidity and each debt, in token units */
export interface EditState {
  liquidity: bigint;
  debt0: bigint;
  debt1: bigint;
}

/** The position as the core's previews read it: its range, the pair's oracle prices and σ, and both penalties */
export function editPosition(c: EditContext): core.EditPosition {
  const v = c.pairView;
  return {
    sqrtPaX96: c.position.sqrtPaX96.toString(),
    sqrtPbX96: c.position.sqrtPbX96.toString(),
    tokens: {
      token0: { priceWad: v.price0Wad.toString(), decimals: c.decimals0, sigmaWad: v.sigma0Wad.toString() },
      token1: { priceWad: v.price1Wad.toString(), decimals: c.decimals1, sigmaWad: v.sigma1Wad.toString() },
    },
    oracleSqrtPriceX96: v.oracleSqrtPriceX96.toString(),
    positionPenaltyWad: c.position.penaltyWad.toString(),
    pairPenaltyWad: v.penaltyWad.toString(),
    otherDebts: (c.outsideDebts ?? []).map((d) => ({
      assets: d.assets.toString(),
      token: { priceWad: d.priceWad.toString(), decimals: d.decimals, sigmaWad: d.sigmaWad.toString() },
    })),
  };
}

export const toCoreState = (s: EditState): core.EditState => ({
  liquidity: s.liquidity.toString(),
  debt: { token0: s.debt0.toString(), token1: s.debt1.toString() },
});

export const fromCoreState = (s: core.EditState): EditState => ({
  liquidity: BigInt(s.liquidity),
  debt0: BigInt(s.debt.token0),
  debt1: BigInt(s.debt.token1),
});

/** A position's units, liquidity and range at the pool's price, for sizing a redeem */
export const redeemable = (p: PositionView): core.Redeemable => ({
  sqrtPaX96: p.sqrtPaX96.toString(),
  sqrtPbX96: p.sqrtPbX96.toString(),
  units: p.units.toString(),
  liquidity: p.liquidity.toString(),
  poolSqrtPriceX96: p.poolSqrtPriceX96.toString(),
});

export const rangeOf = (p: PositionView) => ({
  sqrtPaX96: p.sqrtPaX96,
  sqrtPbX96: p.sqrtPbX96,
  token0: p.token0,
  token1: p.token1,
});
