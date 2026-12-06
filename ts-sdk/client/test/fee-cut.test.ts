import assert from "node:assert/strict";
import { test } from "node:test";
import { afterCut, feesPerYear, holderKeep, loadCore } from "../src/index";

await loadCore();

const CUT = 20_000_000_000_000_000n; // 2%

test("a payout takes the cut rounded down, so tiny fees are all the holder's", () => {
  assert.equal(afterCut(1_000_000n, CUT), 980_000n);
  assert.equal(afterCut(49n, CUT), 49n);
  assert.equal(afterCut(1_000_000n, 0n), 1_000_000n);
});

test("what holders keep is the DEX's share less the cut, and scales a pool's yearly fees", () => {
  assert.equal(holderKeep(1, CUT), 0.98);
  assert.equal(holderKeep(0.5, 0n), 0.5);
  assert.equal(feesPerYear(100, 86_400, holderKeep(1, CUT)), 100 * 365 * 0.98);
});
