import assert from "node:assert/strict";
import { test } from "node:test";
import type { Address } from "viem";
import {
  bookAmounts,
  bookLevels,
  claimedRewardsWad,
  closedPnl,
  exposure0,
  exposureMultiple,
  feesPending,
  impermanentLoss,
  inputForOutputAtPrices,
  inRange,
  isFullRange,
  isMarketOpen,
  type LiquidityCurve,
  loadCore,
  neutralLeverage,
  neutralShare,
  nextMarketOpen,
  openPositionPnl,
  type PayoffInputs,
  type PositionFlow,
  payoffAt,
  payoffCarry,
  payoffReadout,
  positionVsHold,
  priceImpact,
  spread,
  tokenFlows,
} from "../src/index";

await loadCore();

const TOKEN0 = "0x0000000000000000000000000000000000000001" as Address;
const TOKEN1 = "0x0000000000000000000000000000000000000002" as Address;
const PAIR = { token0: TOKEN0, token1: TOKEN1, decimals0: 18, decimals1: 18 };
const WAD = 10n ** 18n;

/** 100 token1 of margin and 900 borrowed, all added as liquidity */
const flow = (borrowFees?: [string, string][]): PositionFlow =>
  ({
    added0: "0",
    added1: (1000n * WAD).toString(),
    removed0: "0",
    removed1: "0",
    borrowedNet: [[TOKEN1.toLowerCase(), (900n * WAD).toString()]],
    borrowFees,
  }) as PositionFlow;

test("an open position's LP PnL leaves a borrow's fee out: it counts as borrowed", () => {
  const fee = (9n * WAD) / 10n;
  const flows = tokenFlows(flow([[TOKEN1.toLowerCase(), fee.toString()]]), PAIR, { excludeBorrowFees: true });
  assert.equal(flows?.borrowedNet1, 900n * WAD + fee);
  // The position holds 1000 and owes 900.9: its equity is 99.1, and so is what was put in less the fee
  const vsHold = positionVsHold(PAIR, flows!, {
    valueUsdWad: 1000n * WAD - (900n * WAD + fee),
    price0Wad: WAD,
    price1Wad: WAD,
  });
  assert.ok(Math.abs(vsHold!) < 1e-9);
});

test("the fee is a cost in the plain ledger (a closed position), and without the indexer's fees", () => {
  const fee = (9n * WAD) / 10n;
  const flows = tokenFlows(flow([[TOKEN1.toLowerCase(), fee.toString()]]), PAIR);
  assert.equal(flows?.borrowedNet1, 900n * WAD);
  assert.deepEqual(tokenFlows(flow(), PAIR, { excludeBorrowFees: true }), flows);
  const vsHold = positionVsHold(PAIR, flows!, {
    valueUsdWad: 1000n * WAD - (900n * WAD + fee),
    price0Wad: WAD,
    price1Wad: WAD,
  });
  assert.ok(Math.abs(vsHold! + 0.9) < 1e-9);
});

test("impermanent loss is the liquidity's tokens held against what it holds now, fees and debt aside", () => {
  // 1 token0 and 100 token1 went in; 5 token1 of fees were paid out, which the ledger counts as taken out
  const flows = tokenFlows(
    {
      ...flow(),
      added0: WAD.toString(),
      added1: (100n * WAD).toString(),
      removed1: (5n * WAD).toString(),
    } as PositionFlow,
    PAIR,
  );
  // The price went from 100 to 121: the liquidity now holds 1/1.1 token0 and 110 token1
  const loss = impermanentLoss(PAIR, flows!, {
    feesPaid0: 0n,
    feesPaid1: 5n * WAD,
    amount0: (10n * WAD) / 11n,
    amount1: 110n * WAD,
    price0Wad: 121n * WAD,
    price1Wad: WAD,
  });
  // Held: 121 + 100 = 221. In the pool: 110 + 110 = 220
  assert.ok(Math.abs(loss! - 1) < 1e-9);
});

test("uncollected fees are what was owed plus the liquidity's share of the fee growth since, across a wrap", () => {
  const Q128 = 1n << 128n;
  const last = { feeGrowthInside0X128: 5n * Q128, feeGrowthInside1X128: (1n << 256n) - 1n, owed0: 7n, owed1: 0n };
  // Token0 grew 3 per unit of liquidity; token1's counter wrapped past 2^256 and grew 1.5
  const owed = feesPending(1_000n, last, 8n * Q128, Q128 + Q128 / 2n - 1n);
  assert.deepEqual(owed, { amount0: 3_007n, amount1: 1_500n });
});

test("the market calendar is the contracts': closed on a weekend and a holiday, open again at 20:00 New York", () => {
  // Wednesday 2026-12-02 12:00 New York
  assert.equal(isMarketOpen(1_796_230_800), true);
  assert.equal(nextMarketOpen(1_796_230_800), 1_796_230_800);
  // Saturday 2026-12-05 12:00 New York: until Sunday 20:00
  assert.equal(isMarketOpen(1_796_490_000), false);
  assert.equal(nextMarketOpen(1_796_490_000), 1_796_605_200);
  // Thanksgiving 2026-11-26 12:00 New York: until 20:00 that evening
  assert.equal(nextMarketOpen(1_795_712_400), 1_795_741_200);
});

test("a closed position's PnL counts its rewards: a staked position earns no fees, only rewards", () => {
  assert.equal(closedPnl({ depositedUsd: 1_000, withdrawnUsd: 990, rewardsUsd: 25 }), 15);
  assert.equal(closedPnl({ depositedUsd: 1_000, withdrawnUsd: 990, feesUsd: 4 }), -6);
});

test("a range holds its lower end and not its upper, and full range is the pool's widest", () => {
  // Sqrt prices (Q96) of 1 and 4 token1 per token0
  const [lower, upper] = [2n ** 96n, 2n ** 97n];
  assert.equal(inRange(lower, lower, upper), true);
  assert.equal(inRange(upper - 1n, upper, lower), true);
  assert.equal(inRange(upper, lower, upper), false);
  assert.equal(inRange(lower - 1n, lower, upper), false);
  assert.equal(isFullRange({ tickLower: -887_220, tickUpper: 887_220 }, 60), true);
  assert.equal(isFullRange({ tickLower: -887_160, tickUpper: 887_220 }, 60), false);
});

test("swap costs: price impact is the value lost, the spread about twice the fee", () => {
  assert.ok(Math.abs(priceImpact(100, 99) - 0.01) < 1e-12);
  assert.equal(priceImpact(100, 101), 0);
  assert.ok(Math.abs(spread(0.003) - (1 / 0.997 - 0.997)) < 1e-15);
  // 1 ETH wanted at $3,000, paid in a 6-decimal dollar: 3,000 and 0.3% on top
  const pay = inputForOutputAtPrices(WAD, { decimals: 18, priceUsd: 3_000 }, { decimals: 6, priceUsd: 1 });
  assert.ok(pay >= 3_008_999_999n && pay <= 3_009_000_001n);
});

test("a payoff readout adds the carry, splits out impermanent loss and gives the return on margin", () => {
  const i: PayoffInputs = {
    liquidity: WAD,
    sqrtLowerX96: 2n ** 96n,
    sqrtUpperX96: 2n ** 97n,
    decimals0: 18,
    decimals1: 18,
    debt0: WAD / 100n,
    debt1: 0n,
    price: 2,
    token1Usd: 1,
  };
  const carry = payoffCarry({ fees: 5, interest: 1.5, openingFee: 0.5 });
  assert.equal(carry, 3);
  const { pnl, hold } = payoffAt(i, 2.5);
  const r = payoffReadout(i, 2.5, carry, 50);
  assert.equal(r.total, pnl + 3);
  assert.equal(r.hold, hold);
  assert.equal(r.il, pnl - hold);
  assert.equal(r.roi, (pnl + 3) / 50);
  assert.equal(payoffReadout(i, 2.5, carry, 0).roi, null);
  assert.equal(exposureMultiple(i, 50), (exposure0(i) * 2) / 50);
});

test("the neutral split and leverage are where exposure crosses zero", () => {
  assert.equal(neutralShare(3, -1), 0.75);
  assert.equal(neutralShare(3, 1), null);
  assert.equal(neutralLeverage(1, -3, 5), 2);
  assert.equal(neutralLeverage(-0.5, -3, 5), 1);
  assert.equal(neutralLeverage(1, 0.5, 5), null);
});

test("book levels match the levels built by hand from bookAmounts, in both orientations", () => {
  const curve = {
    segments: [
      [-6_000, 0, 10n ** 18n],
      [0, 6_000, 2n * 10n ** 18n],
    ],
  } as unknown as LiquidityCurve;
  const [d0, d1, fee, step, count] = [18, 6, 0.003, 5e9, 12];
  for (const flipped of [false, true]) {
    const shift = 10 ** (d0 - d1);
    const mid = flipped ? 1 / shift : shift;
    const scaled = flipped ? step / shift / shift : step;
    const sqrtOf = (shown: number) => Math.sqrt((flipped ? 1 / shown : shown) / shift);
    const byHand = (ask: boolean) => {
      const factor = ask ? 1 / (1 - fee) : 1 - fee;
      const first = mid * factor;
      const edges = Array.from(
        { length: count },
        (_, k) => (ask ? Math.floor(first / scaled) + 1 + k : Math.ceil(first / scaled) - 1 - k) * scaled,
      ).filter((x) => x > 0);
      let total = 0;
      return bookAmounts(
        curve,
        1,
        edges.map((edge) => sqrtOf(edge / factor)),
        d0,
        d1,
      ).map((a, k) => {
        const held = ask === !flipped ? a.amount0 : a.amount1;
        const from = k === 0 ? first : (edges[k - 1] ?? 0);
        const size = ask ? held : held / ((from + (edges[k] ?? 0)) / 2);
        total += size;
        return { price: edges[k] ?? 0, size, total };
      });
    };
    const book = bookLevels(curve, {
      sqrtNow: 1,
      mid,
      flipped,
      step: scaled,
      fee,
      levels: count,
      decimals0: d0,
      decimals1: d1,
    });
    for (const [got, want] of [
      [book.asks, byHand(true)],
      [book.bids, byHand(false)],
    ] as const) {
      assert.equal(got.length, want.length);
      assert.ok(got.length > 0 && got.every((level) => level.size > 0));
      got.forEach((level, k) => {
        const w = want[k];
        assert.ok(w);
        for (const key of ["price", "size", "total"] as const)
          assert.ok(
            Math.abs(level[key] - w[key]) <= 1e-9 * Math.abs(w[key]),
            `${flipped} ${key} ${level[key]} ${w[key]}`,
          );
      });
    }
  }
});

test("an open position's PnL adds back its borrow fees and counts claimed rewards", () => {
  const WAD = 10n ** 18n;
  const token0 = "0x0000000000000000000000000000000000000011" as Address;
  const token1 = "0x0000000000000000000000000000000000000022" as Address;
  const outside = "0x0000000000000000000000000000000000000033" as Address;
  const flow = {
    depositedUsd: 100,
    withdrawnUsd: 0,
    rewardsClaimed: (2n * WAD).toString(),
    // 0.5 token0 at $4, 1 token1 at $1 and 2 of an outside token at $0.50: $4 of fees in the debt
    borrowFees: [
      [token0, (WAD / 2n).toString()],
      [token1, "1000000"],
      [outside, (2n * WAD).toString()],
    ],
  } as unknown as PositionFlow;
  const claimed = claimedRewardsWad(flow, { decimals: 18, priceWad: WAD / 2n });
  assert.equal(claimed, WAD);
  const input = {
    mark: {
      equityUsdWad: 90n * WAD,
      feesUsdWad: 5n * WAD,
      rewardsUsdWad: 3n * WAD,
      price0Wad: 4n * WAD,
      price1Wad: WAD,
    },
    pair: { token0, token1, decimals0: 18, decimals1: 6 },
    openingUsdWad: 100n * WAD,
    flow,
    claimedRewardsUsdWad: claimed ?? 0n,
    markets: [{ asset: outside, decimals: 18, priceWad: WAD / 2n }],
  };
  // 90 + 4 of fees added back + 5 fees + 3 pending + 1 claimed - 100 put in
  assert.equal(openPositionPnl(input)?.usdWad, 3n * WAD);
  assert.equal(openPositionPnl(input)?.pct, 3);
  // Without the outside token's market its fee has no price and counts 0
  assert.equal(openPositionPnl({ ...input, markets: [] })?.usdWad, 2n * WAD);
  // Pending rewards without a price: no PnL to show; a claim without a price: null, unless nothing was claimed
  assert.equal(openPositionPnl({ ...input, mark: { ...input.mark, rewardsUsdWad: null } }), null);
  assert.equal(claimedRewardsWad(flow, { decimals: 18, priceWad: null }), null);
  assert.equal(claimedRewardsWad(undefined, { decimals: 18, priceWad: null }), 0n);
});
