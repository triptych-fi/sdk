import * as core from "@triptych-fi/sdk-core";
import type { OpenInputs } from "./inputs";
import { collateralInput } from "./preview";
import { borrowSplit } from "./shared";

/** The leverage offered for a maxLeverage (WAD): 97% of the way from 1x, one decimal, rounded down, at least 1x */
export const leverageCap = (maxLeverageWad: bigint): number => core.leverageCap(maxLeverageWad.toString()) / 10;

/** Highest leverage (WAD) a new position in this range opens with, keeping a 2% safety margin; a mix gets its own maximum, between the pair's and one token's */
export function maxLeverage(i: OpenInputs): bigint {
  return BigInt(
    core.openMaxLeverage({
      collateral: collateralInput(i),
      borrow: borrowSplit(i.borrow),
      penaltyWad: i.pairView.penaltyWad.toString(),
      borrowFeeWad: i.borrowFeeWad.toString(),
    }),
  );
}
