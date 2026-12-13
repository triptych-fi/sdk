import * as core from "@triptych-fi/sdk-core";
import { type Address, maxUint256 } from "viem";
import { sameToken } from "../../router";
import { type EditContext, type EditState, editPosition, fromCoreState, toCoreState } from "./shared";

/** The health of a position without debt (`type(uint256).max`): nothing can liquidate it. Compare with `===` */
export const NO_DEBT_HEALTH_WAD = maxUint256;

/** A position's numbers in some state. `…Wad` values are 1e18 fixed point; USD is at oracle prices */
export interface EditPreview {
  liquidity: bigint;
  collateralUsdWad: bigint;
  debtUsdWad: bigint;
  marginUsdWad: bigint;
  leverage: number;
  /** Health at the liquidation check: above 1e18 is safe; {@link NO_DEBT_HEALTH_WAD} without debt */
  healthWad: bigint;
  /** Passes the contract's check (the liquidation line: no buffer), so the transaction would go through */
  allowed: boolean;
  /** Also keeps the 2% safety buffer: what the SDK's maximums aim for */
  withinMargin: boolean;
  /** Liquidation: the USD price (1e18) of the `moving` token (the pair's more volatile one) below and above its price now */
  lowerWad?: bigint;
  upperWad?: bigint;
  moving?: "token0" | "token1";
}

/** The position as it is now */
export function currentState(c: EditContext): EditState {
  const p = c.position;
  const debt = (token: Address) => p.debts.find((d) => sameToken(d.asset, token))?.assets ?? 0n;
  return { liquidity: p.liquidity, debt0: debt(p.token0), debt1: debt(p.token1) };
}

/**
 * The numbers of the position in `state`, from the contracts' own health math. `withLiquidationPrices: false` skips the
 * liquidation price search (the slow part) when only health is needed
 */
export function previewState(c: EditContext, state: EditState, withLiquidationPrices = true): EditPreview {
  const p = core.previewState({ position: editPosition(c), state: toCoreState(state), withLiquidationPrices });
  const liquidation = p.liquidation;
  return {
    liquidity: state.liquidity,
    collateralUsdWad: BigInt(p.collateralUsdWad),
    debtUsdWad: BigInt(p.debtUsdWad),
    marginUsdWad: BigInt(p.marginUsdWad),
    leverage: Number(BigInt(p.leverageWad) / 10n ** 15n) / 1000,
    healthWad: BigInt(p.healthWad),
    allowed: p.allowed,
    withinMargin: p.withinMargin,
    lowerWad: liquidation?.lowerWad ? BigInt(liquidation.lowerWad) : undefined,
    upperWad: liquidation?.upperWad ? BigInt(liquidation.upperWad) : undefined,
    moving: liquidation?.moving,
  };
}

/** The position after adding `margin0` and `margin1` (token units) as liquidity; the debts stay */
export function addMarginState(c: EditContext, margin0: bigint, margin1: bigint): EditState {
  const margin = { token0: margin0.toString(), token1: margin1.toString() };
  return fromCoreState(core.addMarginState({ position: editPosition(c), state: toCoreState(currentState(c)), margin }));
}

/** The position after repaying `repay0` and `repay1` (token units); a repayment over the debt clears it */
export function repayState(c: EditContext, repay0: bigint, repay1: bigint): EditState {
  const repay = { token0: repay0.toString(), token1: repay1.toString() };
  return fromCoreState(core.repayState({ state: toCoreState(currentState(c)), repay }));
}

/** The position after redeeming `fractionWad` of its liquidity (1e18 = all); the debts stay */
export function removeMarginState(c: EditContext, fractionWad: bigint): EditState {
  return fromCoreState(
    core.removeMarginState({ state: toCoreState(currentState(c)), fractionWad: fractionWad.toString() }),
  );
}

/** The largest share of the liquidity (1e18 = all) that can be redeemed while keeping the 2% safety buffer; all of it without debt */
export function maxRemovableWad(c: EditContext): bigint {
  return BigInt(core.maxRemovableWad({ position: editPosition(c), state: toCoreState(currentState(c)) }));
}
