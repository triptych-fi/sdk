import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import {
  createIndexerClient,
  type FablesStream,
  fablesFullRangeApr,
  fablesPoolApr,
  fablesRewardsPerYearUsd,
  fablesStream,
  fetchFablesBudget,
  loadCore,
  stakedDepth,
} from "../src/index";

await loadCore();

const WAD = 10n ** 18n;
const POOL = "0xBAC3aa3b91584a53a579b3c999a56756e954e59247e497bad1d25a4334bde551";
const close = (a: number, b: number) => Math.abs(a - b) <= Math.abs(b) * 1e-9;

test("staked depth counts only the ranges holding the tick", () => {
  const ranges = [
    { tickLower: -100, tickUpper: 100, staked: "1000000" },
    { tickLower: 100, tickUpper: 200, staked: 5_000_000n },
  ];
  const depth = stakedDepth(ranges, 0, 2n ** 96n);
  assert.equal(depth.liquidity, 1_000_000n);
  assert.ok(close(depth.depth1, 1e6 * (2 - 2 * 1.0001 ** -50)));
});

/** Fables' ETH/USDG pool on 2026-12-01, when Fables' app showed a pool APR of 68.95% */
const ETH_USDG: FablesStream = {
  perWeek: 2_729_023n * WAD,
  budgetPriceUsd: 0.01486,
  fees24hUsd: 6185.8,
  incentivesUsd: 0,
  staked: 117_977_455_183_829_723n,
  liquidity: 339_203_150_974_096_822n,
  depth1: 593_391.64e6,
  refDepth1: 1_212_658_078_637,
};
const FABLES_USD = 0.0176063861385069;
const TVL_USD = 4_850_554;

test("a Fables pool's APR matches Fables' app", () => {
  const apr = fablesPoolApr(ETH_USDG, FABLES_USD, TVL_USD)!;
  assert.ok(Math.abs(apr - 0.6895) < 0.01, String(apr));
  // Without the staked liquidity (the indexer can't say) there is no figure
  assert.equal(fablesPoolApr({ ...ETH_USDG, staked: null, depth1: null }, FABLES_USD, TVL_USD), null);
  assert.equal(fablesPoolApr(ETH_USDG, FABLES_USD, undefined), null);
});

test("a Fables pool's rewards at full range are what its stakers are paid over their liquidity's full-range value", () => {
  // ETH at $2,950 in USDG: the sqrt price of 2950e6 raw USDG for 1e18 raw ETH
  const price = { sqrtPriceX96: 4_303_139_955_164_806_870_000_000n, token1Usd: 1, decimals1: 6 };
  const full = fablesFullRangeApr(ETH_USDG, FABLES_USD, price)!;
  const paid = fablesRewardsPerYearUsd(ETH_USDG, FABLES_USD, ETH_USDG.staked!)!;
  const sqrt = Number(price.sqrtPriceX96) / 2 ** 96;
  assert.ok(close(full, paid / ((2 * Number(ETH_USDG.staked) * sqrt) / 1e6)));
  // Far below the pool APR over in-range TVL: that one is quoted for liquidity as narrow as the pool's own
  assert.ok(full > 0 && full < fablesPoolApr(ETH_USDG, FABLES_USD, TVL_USD)!);
  assert.equal(fablesFullRangeApr({ ...ETH_USDG, staked: null, depth1: null }, FABLES_USD, price), null);
});

test("a Fables position earns its share of what the stakers are paid", () => {
  const all = fablesRewardsPerYearUsd(ETH_USDG, FABLES_USD, ETH_USDG.staked!)!;
  const tenth = fablesRewardsPerYearUsd(ETH_USDG, FABLES_USD, ETH_USDG.staked! / 10n)!;
  assert.ok(Math.abs(tenth - all / 10) <= all * 1e-9);
  assert.equal(fablesRewardsPerYearUsd(ETH_USDG, FABLES_USD, 0n), null);
});

test("a stream is the pool's reads, its budget line and its staked ranges", () => {
  const pool = { sqrtPriceX96: 2n ** 96n, tick: 0, liquidity: 4_000_000n, perWeek: 7n * WAD };
  const ranges = [{ tickLower: -100, tickUpper: 100, staked: "1000000" }];
  const stream = fablesStream(pool, {
    budget: { perWeek: 5n * WAD, refDepth1: 1e9, incentivesUsd: 12 },
    budgetPriceUsd: 0.02,
    ranges,
    fees24hUsd: 100,
  });
  assert.equal(stream.perWeek, 5n * WAD);
  assert.equal(stream.staked, 1_000_000n);
  assert.equal(stream.refDepth1, 1e9);
  assert.equal(stream.incentivesUsd, 12);
  // No budget file and no indexer: the on-chain vote share, and no staked figure
  const bare = fablesStream(pool);
  assert.equal(bare.perWeek, 7n * WAD);
  assert.equal(bare.staked, null);
  assert.equal(bare.refDepth1, null);
});

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

test("the budget file is read for this week, then last week", async () => {
  const asked: string[] = [];
  const week = 2969;
  globalThis.fetch = (async (input: string) => {
    asked.push(input);
    if (!input.endsWith(`/${week - 1}.json`)) return { ok: false, status: 404 } as Response;
    const body = {
      refDepth: { [POOL]: "1212658078637" },
      lpBudgets: { [POOL]: "2729023257638508500000000" },
      meta: { fablesUsd1e18: "14860000000000000", pools: [{ poolId: POOL, bribesUsd1e18: "3000000000000000000" }] },
    };
    return { ok: true, status: 200, json: async () => body } as Response;
  }) as typeof fetch;
  const budget = await fetchFablesBudget({ url: "/fables-budget", now: week * 7 * 86_400 + 5 });
  assert.deepEqual(asked, [`/fables-budget/${week}.json`, `/fables-budget/${week - 1}.json`]);
  assert.equal(budget.week, week - 1);
  assert.ok(close(budget.priceUsd!, 0.01486));
  assert.deepEqual(budget.pools.get(POOL.toLowerCase()), {
    refDepth1: 1_212_658_078_637,
    perWeek: 2_729_023_257_638_508_500_000_000n,
    incentivesUsd: 3,
  });
});

test("no budget file leaves the budget empty", async () => {
  globalThis.fetch = (async () => ({ ok: false, status: 503 }) as Response) as typeof fetch;
  const budget = await fetchFablesBudget({ now: 1_800_000_000 });
  assert.equal(budget.priceUsd, null);
  assert.equal(budget.pools.size, 0);
});

test("the indexer's staked ranges come back by lowercase pool id", async () => {
  const indexer = createIndexerClient({
    url: "https://indexer.test/",
    fetch: (async () =>
      new Response(JSON.stringify({ [POOL]: [{ tickLower: -10, tickUpper: 10, staked: "5" }] }))) as typeof fetch,
  });
  const staked = await indexer.fablesStaked();
  assert.deepEqual(staked.get(POOL.toLowerCase()), [{ tickLower: -10, tickUpper: 10, staked: "5" }]);
});
