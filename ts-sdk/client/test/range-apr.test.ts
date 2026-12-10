import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type BaseClient,
  concentration,
  concentrationOf,
  dilution,
  fullRangeApr,
  loadCore,
  type PoolStats,
  poolFeeGrowth,
  poolRangeApr,
  rangeApr,
  typicalFullRangeApr,
} from "../src/index";

await loadCore();

const CUT = 20_000_000_000_000_000n; // 2%
const Q96 = 2n ** 96n;

// Uniswap v3 ETH/USDG 0.01% on Robinhood Chain: its fee growth between blocks 132231380 and 133047180
const POOL: PoolStats = {
  key: "0x52e65b17fb6e5ba00ed806f37afcd2daa50271ca",
  exchange: "uniswap-v3",
  label: "0.01%",
  indexed: true,
  sqrtPriceX96: "3025229757716239754038075",
  feeGrowth0X128: "1697322849199720215612746733700409411864",
  feeGrowth1X128: "2458100896214632141001881699940",
  feeGrowthSeconds: 86_330,
};

const near = (actual: number | null, expected: number, tolerance: number) =>
  assert.ok(
    actual !== null && Math.abs(actual - expected) < tolerance,
    `${actual} is not within ${tolerance} of ${expected}`,
  );

/** A client whose deployment takes `cutWad` of the fees */
const clientWithCut = (cutWad: bigint) => ({ feeCutWad: async () => cutWad }) as unknown as BaseClient;

test("a day of a live pool's fee growth reads as its full-range APR", () => {
  const growth = poolFeeGrowth(POOL);
  assert.ok(growth);
  near(fullRangeApr(growth, BigInt(POOL.sqrtPriceX96 ?? 0)), 0.0694, 0.0002);
  assert.equal(fullRangeApr({ ...growth, seconds: 0 }, Q96), null);
});

test("a typical day is the median day: two spikes move nothing", () => {
  const growth = poolFeeGrowth(POOL);
  assert.ok(growth);
  const sqrt = BigInt(POOL.sqrtPriceX96 ?? 0);
  const busy = { ...growth, growth0X128: growth.growth0X128 * 10n, growth1X128: growth.growth1X128 * 10n };
  const week = [growth, busy, growth, growth, busy, growth, growth];
  near(typicalFullRangeApr(week, sqrt), 0.0694, 0.0002);
  assert.equal(typicalFullRangeApr([], sqrt), null);
});

test("a point of the indexer's fee growth history reads the same way", () => {
  // An hour of the history: the same fields as the pool's stats
  const hour = { time: 0, feeGrowth0X128: "100", feeGrowth1X128: "200", feeGrowthSeconds: 3_600, sqrtPriceX96: "1" };
  assert.deepEqual(poolFeeGrowth(hour), { growth0X128: 100n, growth1X128: 200n, seconds: 3_600 });
});

test("a pool the indexer has no fee growth for has none", () => {
  assert.equal(poolFeeGrowth({ ...POOL, feeGrowth0X128: null }), null);
  assert.equal(poolFeeGrowth({ ...POOL, feeGrowthSeconds: 0 }), null);
});

test("a narrower range buys more liquidity, and none out of range", () => {
  near(concentrationOf(0.05, 0.05), 40.47, 0.01);
  near(concentrationOf(1, Number.POSITIVE_INFINITY), 1, 1e-9);
  assert.equal(concentrationOf(0, 0), null);
  // The same range as sqrt prices: sqrt(0.81) = 0.9 and sqrt(1.21) = 1.1 of the price
  const [lower, upper] = [(Q96 * 9n) / 10n, (Q96 * 11n) / 10n];
  near(concentration(Q96, lower, upper), concentrationOf(0.19, 0.21) ?? 0, 1e-9);
  assert.equal(concentration(upper, lower, upper), 0);
});

test("a large position dilutes its own APR", () => {
  assert.equal(dilution(900n, 100n), 0.9);
  assert.equal(dilution(900n, 0n), 1);
});

test("a range's APR is the full-range APR, concentrated, less what the holder doesn't keep", () => {
  near(rangeApr(0.07, 40, 0.9, CUT), 0.07 * 40 * 0.9 * 0.98, 1e-12);
  near(rangeApr(0.07, 40, 1, 0n), 2.8, 1e-12);
});

test("one call reads the cut from the chain and quotes a pool's range", async () => {
  const range = { below: 0.05, above: 0.05 };
  const uncut = await poolRangeApr(clientWithCut(0n), { pool: POOL, range });
  near(uncut, 0.0694 * 40.47, 0.01);
  // The cut is whatever the chain says at the time, and a DEX's own share comes off too
  near(await poolRangeApr(clientWithCut(CUT), { pool: POOL, range, keep: 0.9 }), (uncut ?? 0) * 0.9 * 0.98, 1e-9);
  assert.equal(await poolRangeApr(clientWithCut(0n), { pool: { ...POOL, feeGrowth1X128: undefined }, range }), null);
  assert.equal(await poolRangeApr(clientWithCut(0n), { pool: POOL, range: { below: 0, above: 0 } }), null);
});
