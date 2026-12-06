import assert from "node:assert/strict";
import { test } from "node:test";
import { liquidationUsd, loadCore, seizedShareWad, writtenOffUsdWad } from "../src/index";

await loadCore();

const WAD = 10n ** 18n;
const usd = (n: number) => BigInt(n) * WAD;
const view = (collateral: number, debt: number, penalty = (WAD * 108n) / 100n) => ({
  collateralUsdWad: usd(collateral),
  debtUsdWad: usd(debt),
  penaltyWad: penalty,
});
const lessMargin = (share: bigint) => (share * 9_950n) / 10_000n;

test("a liquidation seizes the debt's value times the penalty, over the collateral", () => {
  // $1,000 of debt at 1.08 seizes $1,080 of $2,000: 54%
  assert.equal(seizedShareWad(view(2_000, 1_000), usd(1_000)), lessMargin((54n * WAD) / 100n));
});

test("the penalty shrinks to what the collateral bears, not under 1.02", () => {
  // Collateral 1.05× the debt: the penalty is 1.05, so the whole position goes
  assert.equal(seizedShareWad(view(1_050, 1_000), usd(1_000)), lessMargin(WAD));
  // Two debts, collateral 1.05× their sum: repaying $500 of them seizes $525 of $1,050
  assert.equal(seizedShareWad(view(1_050, 1_000), usd(500)), lessMargin(WAD / 2n));
  // Underwater: the 1.02 floor, capped at the whole position
  assert.equal(seizedShareWad(view(990, 1_000), usd(1_000)), lessMargin(WAD));
});

test("nothing is seized from a position worth nothing", () => {
  assert.equal(seizedShareWad(view(0, 1_000), usd(1_000)), 0n);
});

test("the repaid debt's own penalty, when given, replaces the position's", () => {
  // The position's 1.10 comes from its other debt; the repaid one seizes at 1.04: $1,040 of $2,000
  assert.equal(
    seizedShareWad(view(2_000, 1_000, (WAD * 110n) / 100n), usd(1_000), (WAD * 104n) / 100n),
    lessMargin((52n * WAD) / 100n),
  );
});

test("only a liquidation that takes the last unit writes off, the rest of the debt", () => {
  // Seizes $1,080 of $2,000: nothing written off
  assert.equal(writtenOffUsdWad(view(2_000, 1_000), usd(1_000)), 0n);
  // Underwater: everything goes, the repayment capped at ceil($990 / 1.02), the rest written off
  const minIncentive = (WAD * 102n) / 100n;
  const coverable = (usd(990) * WAD + minIncentive - 1n) / minIncentive;
  assert.equal(writtenOffUsdWad(view(990, 1_000), usd(1_000)), usd(1_000) - coverable);
  // Collateral 1.05× two debts: repaying $500 of them takes half, nothing written off
  assert.equal(writtenOffUsdWad(view(1_050, 1_000), usd(500)), 0n);
});

test("liquidationUsd splits the bonus by the live fee and zeroes the protocol fee on any write-off", () => {
  const tenPct = WAD / 10n;
  const twentyPct = (WAD * 20n) / 100n;

  // Case 1: $1,100 collateral, $1,000 debt, 1.08 penalty -> $80 bonus -> $8 protocol, $72 liquidator
  const c1 = liquidationUsd(view(1_100, 1_000), usd(1_000), undefined, tenPct);
  assert.equal(c1.seizedUsdWad, usd(1_080));
  assert.equal(c1.protocolFeeUsdWad, usd(8));
  assert.equal(c1.liquidatorIncentiveUsdWad, usd(72));
  assert.equal(c1.writtenOffUsdWad, 0n);

  // Case 2: $1,050 collateral -> penalty shrinks to 1.05 -> $50 bonus -> $10 protocol at 20%, $40 liquidator
  const c2 = liquidationUsd(view(1_050, 1_000), usd(1_000), undefined, twentyPct);
  assert.equal(c2.protocolFeeUsdWad, usd(10));
  assert.equal(c2.liquidatorIncentiveUsdWad, usd(40));
  assert.equal(c2.writtenOffUsdWad, 0n);

  // Case 3: $1,010 collateral -> floor 1.02 -> protocol gets 0, repaid & write-off unchanged
  const minIncentive = (WAD * 102n) / 100n;
  const coverable = (usd(1_010) * WAD + minIncentive - 1n) / minIncentive;
  const c3 = liquidationUsd(view(1_010, 1_000), usd(1_000), undefined, tenPct);
  assert.equal(c3.protocolFeeUsdWad, 0n);
  assert.equal(c3.repaidUsdWad, coverable);
  assert.equal(c3.writtenOffUsdWad, usd(1_000) - coverable);
  assert.equal(c3.liquidatorIncentiveUsdWad, usd(1_010) - coverable);

  // Two-debt full seize: second debt writes off -> protocol fee is 0
  const c4 = liquidationUsd(view(1_020, 1_200), usd(1_000), undefined, tenPct, true);
  assert.equal(c4.protocolFeeUsdWad, 0n);
  assert.equal(c4.writtenOffUsdWad, usd(200));

  // Partial liquidation under 1.02x total debt -> protocol fee is 0 even before the last unit is taken
  const c5 = liquidationUsd(view(1_010, 1_000), usd(500), undefined, tenPct, true);
  assert.equal(c5.protocolFeeUsdWad, 0n);
  assert.equal(c5.writtenOffUsdWad, 0n);

  // Two-debt between 1.02x and 1.08x -> fee on both calls, nothing written off
  const c6a = liquidationUsd(view(1_050, 1_000), usd(500), undefined, tenPct, true);
  assert.equal(c6a.seizedUsdWad, usd(525));
  assert.equal(c6a.protocolFeeUsdWad, (usd(25) * 10n) / 100n);
  assert.equal(c6a.writtenOffUsdWad, 0n);
  const c6b = liquidationUsd(view(525, 500), usd(500), undefined, tenPct, false);
  assert.equal(c6b.seizedUsdWad, usd(525));
  assert.equal(c6b.protocolFeeUsdWad, (usd(25) * 10n) / 100n);
  assert.equal(c6b.writtenOffUsdWad, 0n);
});
