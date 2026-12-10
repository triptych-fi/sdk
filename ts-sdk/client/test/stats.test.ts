import assert from "node:assert/strict";
import { test } from "node:test";
import {
  activityTotals,
  createIndexerClient,
  leaderboard,
  loadCore,
  type OpenPositionRow,
  openByMarket,
  type Trade,
  tradeCursor,
} from "../src/index";

await loadCore();

const trade = (
  account: string,
  kind: Trade["kind"],
  sizeUsd: number,
  feesEarnedUsd: number,
  pnlUsd: number | null,
  timestamp: number,
  blockNumber = timestamp,
): Trade => ({
  id: `0x${timestamp.toString(16)}:${account}`,
  deployment: "uniswap-v3",
  pairKey: null,
  positionId: "1",
  account,
  kind,
  side: "balanced",
  sizeUsd,
  leverage: null,
  price: null,
  netInUsd: 0,
  pnlUsd,
  pnlPct: null,
  feesEarnedUsd,
  txHash: "0x",
  blockNumber,
  timestamp,
});

const TRADES = [
  trade("0xA", "open", 1000, 0, null, 100),
  trade("0xa", "collect", 0, 12, null, 150),
  trade("0xa", "close", 1050, 8, 40, 200),
  trade("0xb", "open", 5000, 0, null, 120),
  trade("0xb", "liquidation", 5000, 0, -300, 210),
];

test("a window's trades add up, and only size changes count as volume", () => {
  assert.deepEqual(activityTotals(TRADES, 100), {
    trades: 4,
    volumeUsd: 12_050,
    feesEarnedUsd: 20,
    liquidations: 1,
    accounts: 2,
  });
});

test("the leaderboard ranks by fees earned unless asked for profit", () => {
  const byFees = leaderboard(TRADES, 0);
  assert.deepEqual(
    byFees.map((l) => [l.rank, l.account, l.feesEarnedUsd, l.closed, l.profitShare]),
    [
      [1, "0xa", 20, 1, 1],
      [2, "0xb", 0, 1, 0],
    ],
  );
  assert.equal(leaderboard(TRADES, 0, "pnl")[0]?.account, "0xa");
  assert.deepEqual(leaderboard([trade("0xc", "open", 10, 0, null, 5)], 0)[0]?.profitShare, null);
});

test("open positions are valued per market and direction; a pool not asked for is left out", () => {
  const ONE = 1n << 96n;
  const TOKEN0 = "0x0000000000000000000000000000000000000001";
  const TOKEN1 = "0x0000000000000000000000000000000000000002";
  const row = (pool: string | null, debts: OpenPositionRow["debts"]): OpenPositionRow => ({
    deployment: "uniswap-v3",
    positionId: "1",
    pool,
    hooks: null,
    account: "0x0000000000000000000000000000000000000009",
    pairKey: null,
    token0: TOKEN0,
    token1: TOKEN1,
    sqrtPaX96: (ONE / 2n).toString(),
    sqrtPbX96: (ONE * 2n).toString(),
    liquidity: (10n ** 18n).toString(),
    debts,
  });
  const [market] = openByMarket(
    [
      row("0xPOOL", [
        { asset: TOKEN0, assets: "1" },
        { asset: TOKEN1.toUpperCase().replace("0X", "0x") as `0x${string}`, assets: "1" },
      ]),
      row("0xpool", [{ asset: TOKEN1, assets: "5" }]),
      row("0xpool", [{ asset: TOKEN1, assets: "0" }]),
      row("0xother", []),
      row(null, []),
    ],
    [
      {
        market: "0xpool",
        pricing: {
          poolSqrtPriceX96: ONE,
          quote: "token1",
          quotePriceWad: 10n ** 18n,
          decimals0: 18,
          decimals1: 18,
        },
      },
    ],
  );
  assert.equal(market?.market, "0xpool");
  assert.deepEqual(
    [market?.balanced.positions, market?.long.positions, market?.unleveraged.positions, market?.total.positions],
    [1, 1, 1, 3],
  );
  // Half a token of each at $1: about $1 a position
  const each = market!.balanced.sizeUsdWad;
  assert.ok(each <= 10n ** 18n && each > 10n ** 18n - 100n);
  assert.equal(market?.total.sizeUsdWad, each * 3n);
});

test("tradesSince reads page after page until a short one", async () => {
  const asked: string[] = [];
  const page = (from: number, count: number) =>
    Array.from({ length: count }, (_, i) => trade("0xa", "open", 1, 0, null, 10_000, from - i));
  const pages = [page(5000, 1000), page(4000, 3)];
  const indexer = createIndexerClient({
    url: "https://indexer.test",
    fetch: (async (input: string) => {
      const url = new URL(input);
      asked.push(url.search);
      return new Response(JSON.stringify(pages[asked.length - 1] ?? []));
    }) as typeof fetch,
  });
  const all = await indexer.tradesSince(9_000);
  assert.equal(all.length, 1003);
  assert.equal(asked.length, 2);
  assert.equal(asked[0], "?since=9000&limit=1000");
  const cursor = tradeCursor(pages[0]!.at(-1)!);
  assert.equal(asked[1], `?since=9000&before=${encodeURIComponent(cursor!)}&limit=1000`);
  assert.equal(tradeCursor({ ...pages[0]![0]!, blockNumber: undefined }), null);
});
