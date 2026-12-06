import assert from "node:assert/strict";
import { test } from "node:test";
import type { Address } from "viem";
import {
  accountNetValue,
  type BaseClient,
  lenderTotals,
  loadCore,
  marketTotals,
  positionAtLastClose,
  positionsSummary,
  type SummaryPosition,
  timeInRange,
  type UnpricedPosition,
} from "../src/index";

await loadCore();

const WAD = 10n ** 18n;
const usd = (x: number) => BigInt(x) * WAD;

const position = (size: number, debt: number, health: number, inRange: boolean): SummaryPosition => ({
  sizeUsdWad: usd(size),
  equityUsdWad: usd(size) - usd(debt),
  debtUsdWad: usd(debt),
  feesUsdWad: usd(1),
  healthWad: BigInt(Math.round(health * 100)) * 10n ** 16n,
  inRange,
});

test("an account's positions add up to one line", () => {
  const total = positionsSummary([
    position(1000, 750, 1.3, true),
    position(500, 0, 0, false),
    position(300, 100, 2.1, true),
  ]);
  assert.deepEqual(total, {
    count: 3,
    inRange: 2,
    marginUsdWad: usd(950),
    sizeUsdWad: usd(1800),
    debtUsdWad: usd(850),
    feesUsdWad: usd(3),
    leverageWad: (usd(1800) * WAD) / usd(950),
    minHealthWad: 13n * 10n ** 17n,
  });
  // Nothing borrowed: no health to show; an underwater position adds no margin
  assert.equal(positionsSummary([position(500, 0, 0, true)]).minHealthWad, null);
  assert.equal(positionsSummary([position(100, 150, 0.8, true)]).marginUsdWad, 0n);
});

test("time in range weighs each step by its length", () => {
  const points = [
    [0, 100],
    [10, 105],
    [30, 120],
    [40, 110],
  ] as const;
  assert.equal(timeInRange(points, 95, 120), 0.5);
  assert.equal(timeInRange(points, 0, 1), 0);
  assert.equal(timeInRange([[5, 100]], 0, 200), 0);
});

const STOCK: Address = "0x0000000000000000000000000000000000000001";
const USD: Address = "0x0000000000000000000000000000000000000002";
const ACCOUNT: Address = "0x00000000000000000000000000000000000000aa";
const Q96 = 2n ** 96n;

/** A full-ish range around price 1 with 1,000 units of liquidity, owing 100 of the dollar token */
const UNPRICED: UnpricedPosition = {
  account: ACCOUNT,
  id: 7n,
  adapter: "0x00000000000000000000000000000000000000ad",
  pairKey: "0x00",
  token0: STOCK,
  token1: USD,
  sqrtPaX96: Q96 / 2n,
  sqrtPbX96: Q96 * 2n,
  poolSqrtPriceX96: Q96,
  inRange: true,
  units: 1n,
  totalUnits: 1n,
  liquidity: 1000n * WAD,
  feesOwed0: 0n,
  feesOwed1: 0n,
  debts: [{ asset: USD, assets: 100n * WAD, borrowAprWad: WAD / 10n }],
  penaltyWad: (108n * WAD) / 100n,
  unpricedToken: STOCK,
};

/** A client whose oracle refuses the stock's price, with or without a last answer for it */
const client = (lastClose: { priceWad: bigint; updatedAt: number } | undefined) =>
  ({
    publicClient: { readContract: async () => 18 },
    pairOrUnpriced: async () => ({
      view: { price0Wad: 0n, price1Wad: WAD, sigma0Wad: (115n * WAD) / 100n, sigma1Wad: WAD },
      unpriced: STOCK,
      lastClose,
    }),
    markets: async () => [],
    tokenSigmaWad: async () => WAD,
  }) as unknown as BaseClient;

test("a position on a closed market is valued at the stock's last close", async () => {
  const view = await positionAtLastClose(client({ priceWad: WAD, updatedAt: 1_800_000_000 }), UNPRICED);
  assert.ok(view);
  assert.equal(view.atLastClose.price0Wad, WAD);
  assert.equal(view.atLastClose.sqrtPriceX96, Q96);
  // At price 1 the liquidity holds 500 of each token, $1,000 in all, against a $100 debt
  assert.equal(view.amount0, 500n * WAD);
  assert.equal(view.amount1, 500n * WAD);
  assert.equal(view.debtUsdWad, usd(100));
  assert.equal(view.debts[0]?.valueUsdWad, usd(100));
  assert.equal(view.marginUsdWad, view.collateralUsdWad - view.debtUsdWad);
  assert.ok(view.healthWad > WAD);
  assert.equal(view.stale, true);
});

test("no last close, or a debt without a market, leaves the position unvalued", async () => {
  assert.equal(await positionAtLastClose(client(undefined), UNPRICED), null);
  const outside = { ...UNPRICED, debts: [{ asset: ACCOUNT, assets: 1n, borrowAprWad: 0n }] };
  assert.equal(await positionAtLastClose(client({ priceWad: WAD, updatedAt: 1 }), outside), null);
});

const TOKEN_A: Address = "0x000000000000000000000000000000000000000A";
const TOKEN_B: Address = "0x000000000000000000000000000000000000000b";
const pct = (x: number) => (BigInt(x) * WAD) / 100n;
const market = (
  asset: Address,
  supply: number,
  borrow: number,
  price: number,
  supplyApr: number,
  borrowApr: number,
) => ({
  asset,
  supplyAssets: usd(supply),
  borrowAssets: usd(borrow),
  cash: usd(supply - borrow),
  decimals: 18,
  priceWad: usd(price),
  supplyAprWad: pct(supplyApr),
  borrowAprWad: pct(borrowApr),
});

test("markets add up at their prices, and name the one that pays lenders most", () => {
  const markets = [
    market(TOKEN_A, 1000, 400, 2, 3, 9),
    market(TOKEN_B, 500, 400, 1, 7, 12),
    market(TOKEN_A, 100, 0, 2, 0, 5),
  ];
  const total = marketTotals(markets);
  assert.equal(total.suppliedUsdWad, usd(2700));
  assert.equal(total.borrowedUsdWad, usd(1200));
  assert.equal(total.availableUsdWad, usd(1500));
  assert.equal(total.utilizationWad, (usd(1200) * WAD) / usd(2700));
  assert.equal(total.best, markets[1]);
  assert.equal(total.bestSupplyAprWad, pct(7));
  assert.equal(total.maxBorrowAprWad, pct(12));
  // No market pays: none is the best; no markets: all zero
  assert.equal(marketTotals([market(TOKEN_A, 100, 0, 2, 0, 5)]).best, undefined);
  assert.equal(marketTotals([]).utilizationWad, 0n);
});

test("a lender's deposits add up, a stale market's at its shown price", () => {
  const markets = [
    market(TOKEN_A, 1000, 400, 2, 4, 9),
    { ...market(TOKEN_B, 500, 400, 3, 10, 12), lastClose: { at: 1 } },
  ];
  const lenders = [
    { asset: TOKEN_A.toLowerCase() as Address, assets: usd(50), valueUsdWad: usd(100) },
    // The lens valued it at the last close ($2); the market shows $3
    { asset: TOKEN_B, assets: usd(100), valueUsdWad: usd(200) },
  ];
  const total = lenderTotals(lenders, markets);
  assert.equal(total.suppliedUsdWad, usd(400));
  assert.equal(total.yearlyUsdWad, usd(4) + usd(30));
  assert.equal(total.aprWad, (usd(34) * WAD) / usd(400));
  // A deposit whose market is unknown keeps the lens's value and earns nothing
  assert.deepEqual(lenderTotals([lenders[0]!], []), { suppliedUsdWad: usd(100), yearlyUsdWad: 0n, aprWad: 0n });
});

test("an account's net value is its positions and its lending", () => {
  const markets = [market(TOKEN_A, 1000, 400, 2, 4, 9)];
  const net = accountNetValue({
    positions: [
      { equityUsdWad: usd(250), debtUsdWad: usd(750), feesUsdWad: usd(3), rewardsUsdWad: usd(2) },
      // Underwater: no margin, its debt and fees still count; rewards without a price count 0
      { equityUsdWad: -usd(50), debtUsdWad: usd(150), feesUsdWad: usd(1), rewardsUsdWad: null },
    ],
    lending: [
      { lenders: [{ asset: TOKEN_A, assets: usd(50), valueUsdWad: usd(100) }], markets },
      { lenders: [{ asset: TOKEN_A, assets: usd(10), valueUsdWad: usd(20) }], markets },
    ],
  });
  assert.deepEqual(net, {
    marginUsdWad: usd(250),
    pendingUsdWad: usd(6),
    lpsUsdWad: usd(256),
    borrowedUsdWad: usd(900),
    lendingUsdWad: usd(120),
    netUsdWad: usd(376),
  });
  assert.equal(accountNetValue({ positions: [] }).netUsdWad, 0n);
});
