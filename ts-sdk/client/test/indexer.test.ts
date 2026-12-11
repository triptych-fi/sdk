import assert from "node:assert/strict";
import { test } from "node:test";
import type { Address } from "viem";
import { type BaseClient, createIndexerClient, positionIds, TriptychError } from "../src/index";

const ACCOUNT: Address = "0xAbCd000000000000000000000000000000000001";
const COLLATERAL: Address = "0xC011000000000000000000000000000000000002";

/** An indexer that answers from a table of path → body, and records what was asked */
function fake(answers: Record<string, unknown>, status = 200) {
  const asked: string[] = [];
  const indexer = createIndexerClient({
    url: "https://indexer.test/",
    fetch: (async (input: string) => {
      const url = new URL(input);
      asked.push(url.pathname + url.search);
      const body = answers[url.pathname];
      return new Response(JSON.stringify(body ?? null), {
        status: body === undefined && status === 200 ? 404 : status,
      });
    }) as typeof fetch,
  });
  return { indexer, asked };
}

const fails = (code: string) => (error: unknown) => error instanceof TriptychError && error.code === code;

test("requests carry lowercase addresses and only the options given", async () => {
  const { indexer, asked } = fake({
    "/flows": [],
    "/trades": [],
    [`/pools/${COLLATERAL.toLowerCase()}/candles`]: [],
    [`/pools/${COLLATERAL.toLowerCase()}/lps`]: [],
    [`/pools/${COLLATERAL.toLowerCase()}/days`]: [],
    [`/pools/${COLLATERAL.toLowerCase()}/fee-growth`]: [],
  });
  await indexer.flows(ACCOUNT);
  await indexer.trades({ account: ACCOUNT, deployment: "uniswap-v3", limit: 10 });
  await indexer.candles(COLLATERAL, { interval: 3600, before: 1700000000 });
  await indexer.poolLps(COLLATERAL, { sort: "pnl", direction: "asc", openOnly: true });
  await indexer.days(COLLATERAL, { limit: 30 });
  await indexer.feeGrowth(COLLATERAL, { interval: 86_400, limit: 30 });
  assert.deepEqual(asked, [
    `/flows?account=${ACCOUNT.toLowerCase()}`,
    `/trades?account=${ACCOUNT.toLowerCase()}&deployment=uniswap-v3&limit=10`,
    `/pools/${COLLATERAL.toLowerCase()}/candles?interval=3600&before=1700000000`,
    `/pools/${COLLATERAL.toLowerCase()}/lps?sort=pnl&dir=asc&open=1`,
    `/pools/${COLLATERAL.toLowerCase()}/days?limit=30`,
    `/pools/${COLLATERAL.toLowerCase()}/fee-growth?interval=86400&limit=30`,
  ]);
});

test("lps passes global sort, pagination, inRange, dex, pool keys and search query", async () => {
  const { indexer, asked } = fake({
    "/lps": { rows: [], total: 0, poolCount: 0, updatedAt: 1700000000 },
  });
  await indexer.lps({
    sort: "fees",
    direction: "desc",
    limit: 50,
    offset: 100,
    inRange: true,
    dex: ["uniswap-v3", "fables"],
    pools: [COLLATERAL],
    q: " 0xabcd ",
  });
  assert.deepEqual(asked, [
    `/lps?sort=fees&dir=desc&limit=50&offset=100&inRange=1&dex=uniswap-v3%2Cfables&pools=${COLLATERAL.toLowerCase()}&q=0xabcd`,
  ]);
});

test("lpPositions passes position sort, pagination, range, strategy, minValue, maxValue, beatingHold, owners, dex, pools and q", async () => {
  const { indexer, asked } = fake({
    "/lps/positions": { rows: [], total: 0, poolCount: 0, updatedAt: 1700000000 },
    "/lps/summary": {
      updatedAt: 1700000000,
      poolCount: 0,
      walletCount: 0,
      positionCount: 0,
      totalValueUsd: 0,
      inRangeUsd: 0,
      outOfRangeUsd: 0,
      inRangePositions: 0,
      outOfRangePositions: 0,
      totalFeesUsd: 0,
      whalesCount: 0,
      whalePositionsCount: 0,
      beatingHoldWallets: 0,
      beatingHoldPositions: 0,
      strategies: [],
      tiers: [],
    },
  });
  await indexer.lpPositions({
    sort: "apr",
    direction: "desc",
    limit: 50,
    offset: 0,
    range: "out",
    strategy: "tight",
    minValue: 1_000,
    maxValue: 100_000,
    beatingHold: true,
    owners: [ACCOUNT],
    dex: "fables",
    pools: [COLLATERAL],
    q: "1234",
  });
  await indexer.lpSummary();
  assert.deepEqual(asked, [
    `/lps/positions?sort=apr&dir=desc&limit=50&offset=0&range=out&strategy=tight&minValue=1000&maxValue=100000&beatingHold=1&owners=${ACCOUNT.toLowerCase()}&dex=fables&pools=${COLLATERAL.toLowerCase()}&q=1234`,
    "/lps/summary",
  ]);
});

test("leaderboard passes since, order, pagination, pairKeys and q", async () => {
  const { indexer, asked } = fake({
    "/leaderboard": {
      leaders: [],
      total: 0,
      totals: { trades: 0, volumeUsd: 0, feesEarnedUsd: 0, liquidations: 0, accounts: 0 },
    },
  });
  await indexer.leaderboard({
    since: 1700000000,
    order: "pnl",
    limit: 100,
    offset: 0,
    deployment: "uniswap-v3",
    pairKeys: [COLLATERAL],
    q: "0xabcd",
  });
  assert.deepEqual(asked, [
    `/leaderboard?since=1700000000&order=pnl&limit=100&offset=0&deployment=uniswap-v3&pairKeys=${COLLATERAL.toLowerCase()}&q=0xabcd`,
  ]);
});

test("fablesPools keys each pool by its lowercase id", async () => {
  const pool = {
    sqrtPriceX96: "79228162514264337593543950336",
    tick: -120,
    liquidity: "5000",
    claimFeeBps: 1000,
    shareWad: "250000000000000000",
    epoch: "9",
    budget: "1000000000000000000000",
    fees: [3000, 4500],
  };
  const { indexer, asked } = fake({ "/fables/pools": { "0xABC1": pool } });
  assert.deepEqual([...(await indexer.fablesPools())], [["0xabc1", pool]]);
  assert.deepEqual(asked, ["/fables/pools"]);
});

test("accountValues asks for one account or several as one line", async () => {
  const { indexer, asked } = fake({ "/account-value": [] });
  await indexer.accountValues(ACCOUNT);
  await indexer.accountValues([ACCOUNT, COLLATERAL]);
  assert.deepEqual(asked, [
    `/account-value?account=${ACCOUNT.toLowerCase()}`,
    `/account-value?account=${ACCOUNT.toLowerCase()}%2C${COLLATERAL.toLowerCase()}`,
  ]);
});

test("an unreachable indexer, an error status and a non-JSON answer are all INDEXER_UNAVAILABLE", async () => {
  await assert.rejects(fake({}, 500).indexer.pools(), fails("INDEXER_UNAVAILABLE"));
  await assert.rejects(
    fake({}).indexer.pools(),
    (e: unknown) => fails("INDEXER_UNAVAILABLE")(e) && (e as TriptychError).details.status === 404,
  );
  const down = createIndexerClient({
    url: "https://indexer.test",
    fetch: (async () => Promise.reject(new TypeError("fetch failed"))) as typeof fetch,
  });
  await assert.rejects(down.status(), fails("INDEXER_UNAVAILABLE"));
  const html = createIndexerClient({
    url: "https://indexer.test",
    fetch: (async () => new Response("<html>")) as typeof fetch,
  });
  await assert.rejects(html.pools(), fails("INDEXER_UNAVAILABLE"));
});

test("status reads the indexed block, and waitUntilIndexed reports whether it got there", async () => {
  const { indexer } = fake({ "/status": { robinhood: { id: 4663, block: { number: 120, timestamp: 1700000000 } } } });
  assert.deepEqual(await indexer.status(), { block: 120n, timestamp: 1700000000 });
  assert.equal(await indexer.waitUntilIndexed(120n), true);
  assert.equal(await indexer.waitUntilIndexed(121n, { timeoutMs: 30, pollMs: 5 }), false);
  assert.equal(await fake({ "/status": {} }).indexer.status(), null);
});

/** Position 3 of the adapter at index 1 */
const V4_ID = (1n << 248n) | 3n;

test("positionIds keeps the ids held in the client's deployment", async () => {
  const { indexer } = fake({
    "/status": { robinhood: { block: { number: 50, timestamp: 1 } } },
    "/positions": [
      { deployment: "uniswap-v3", positionManager: COLLATERAL.toLowerCase(), positionId: "7", units: "5" },
      {
        deployment: "fables",
        positionManager: "0x00000000000000000000000000000000000000aa",
        positionId: "9",
        units: "1",
      },
      { deployment: "uniswap-v3", positionManager: COLLATERAL.toLowerCase(), positionId: "12", units: "1" },
      // The set's second DEX: the same position manager, its adapter's index in the id's top byte
      { deployment: "uniswap-v4", positionManager: COLLATERAL.toLowerCase(), positionId: V4_ID.toString(), units: "1" },
    ],
  });
  const client = (adapterIndex: number) =>
    ({
      publicClient: { getBlockNumber: async () => 50n },
      deployment: { adapterIndex, contracts: { positionManager: COLLATERAL } },
    }) as unknown as BaseClient;
  assert.deepEqual(await positionIds(indexer, client(0), ACCOUNT), [7n, 12n]);
  assert.deepEqual(await positionIds(indexer, client(1), ACCOUNT), [V4_ID]);
});

test("pool endpoints validate pool addresses and v4 pool ids before issuing a request", async () => {
  const v4PoolId = `0x${"ab".repeat(32)}`;
  const { indexer, asked } = fake({
    [`/pools/${v4PoolId}/candles`]: [],
    "/liquidity": null,
  });
  for (const bad of ["../admin", "0x1234", `${COLLATERAL}/extra`, `0x${"zz".repeat(20)}`]) {
    await assert.rejects(indexer.candles(bad), fails("INVALID_INPUT"));
    await assert.rejects(indexer.days(bad), fails("INVALID_INPUT"));
    await assert.rejects(indexer.swaps(bad), fails("INVALID_INPUT"));
    await assert.rejects(indexer.poolLps(bad), fails("INVALID_INPUT"));
    await assert.rejects(indexer.liquidity(bad), fails("INVALID_INPUT"));
  }
  assert.deepEqual(asked, []);
  await indexer.candles(v4PoolId);
  await indexer.liquidity(v4PoolId);
  assert.deepEqual(asked, [`/pools/${v4PoolId}/candles`, `/liquidity?pool=${v4PoolId}`]);
});

test("borrowers queries /borrowers with optional dex list and lowercased asset", async () => {
  const sample = [
    {
      deployment: "uniswap-v3",
      positionId: "7",
      account: ACCOUNT.toLowerCase(),
      pairKey: `0x${"11".repeat(32)}`,
      token0: ACCOUNT.toLowerCase(),
      token1: COLLATERAL.toLowerCase(),
      sqrtPaX96: "1000",
      sqrtPbX96: "2000",
      liquidity: "5000",
      debts: [{ asset: COLLATERAL.toLowerCase(), shares: "10", assets: "11", usd: 11 }],
      collateralUsd: 20,
      debtUsd: 11,
      health: 1.05,
      updatedAt: 1700000000,
    },
  ];
  const { indexer, asked } = fake({ "/borrowers": sample });
  assert.deepEqual(await indexer.borrowers(), sample);
  await indexer.borrowers({ dex: "uniswap-v3" });
  await indexer.borrowers({ dex: ["uniswap-v3", "fables"], asset: COLLATERAL });
  await indexer.borrowers({ dex: [] });
  assert.deepEqual(asked, [
    "/borrowers",
    "/borrowers?dex=uniswap-v3",
    `/borrowers?dex=uniswap-v3%2Cfables&asset=${COLLATERAL.toLowerCase()}`,
    "/borrowers",
  ]);
});
