import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { sqrtPriceX96FromUsd } from "@triptych-fi/sdk-core";
import * as sdk from "../src/index";
import { AGGREGATOR_ROUTE, loadCore, scenarios } from "./flows.scenarios";

/**
 * Snapshot test: every flow on fixed inputs must keep producing the same plans and previews. The snapshot holds one
 * hash per scenario. After an intended change, rewrite it with `UPDATE_GOLDEN=1 pnpm test` and review the diff
 */
const GOLDEN = fileURLToPath(new URL("./flows.golden.json", import.meta.url));

loadCore();
const results = scenarios(sdk);
const hashes = Object.fromEntries(
  Object.entries(results).map(([name, value]) => [
    name,
    createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16),
  ]),
);

if (process.env.UPDATE_GOLDEN || !existsSync(GOLDEN)) writeFileSync(GOLDEN, `${JSON.stringify(hashes, null, 2)}\n`);
const golden: Record<string, string> = JSON.parse(readFileSync(GOLDEN, "utf8"));

test("the scenarios are the snapshot's", () => {
  assert.deepEqual(Object.keys(hashes).sort(), Object.keys(golden).sort());
});

for (const [name, hash] of Object.entries(hashes)) {
  test(name, () => {
    assert.equal(hash, golden[name], `${name} changed:\n${JSON.stringify(results[name], null, 1).slice(0, 2000)}`);
  });
}

test("a close quoted through an aggregator sells there only what is short now, then tops up on its own DEX within the same cap", () => {
  const words = (params: string) => params.slice(2).match(/.{64}/g)!;
  const uint = (params: string, i: number) => BigInt(`0x${words(params)[i]}`);
  let checked = 0;
  let covered = 0;
  for (const [name, value] of Object.entries(results)) {
    if (!name.includes("/plans/")) continue;
    const { close, closeAggregator } = value as Record<string, { actions: string; params: string[] }>;
    const actions = (plan: { actions: string }) =>
      plan.actions
        .slice(2)
        .match(/../g)
        ?.map((a) => Number.parseInt(a, 16)) ?? [];
    const plain = actions(close).indexOf(sdk.Action.SwapForDebt);
    if (plain < 0) {
      assert.equal(actions(closeAggregator).indexOf(sdk.Action.Swap), -1, name);
      continue;
    }
    const aggregated = actions(closeAggregator);
    const at = aggregated.indexOf(sdk.Action.Swap);
    if (at < 0) {
      // The redeem covers the debt at the pool's price: the close is the one on its own DEX, nothing sold up front
      assert.deepEqual(closeAggregator, close, name);
      covered++;
      continue;
    }
    assert.equal(aggregated[at + 1], sdk.Action.SwapForDebt, name);
    const [swap, topUp] = [closeAggregator.params[at]!, closeAggregator.params[at + 1]!];
    assert.ok(
      swap.toLowerCase().includes(AGGREGATOR_ROUTE.slice(2).toLowerCase()),
      `${name}: the sale takes the aggregator`,
    );
    assert.ok(
      !topUp.toLowerCase().includes(AGGREGATOR_ROUTE.slice(2, 42).toLowerCase()),
      `${name}: the top-up stays on the DEX`,
    );
    assert.ok(uint(swap, 3) > 0n, `${name}: a minimum above zero`);
    // Together they sell no more than the close on its own DEX may
    assert.equal(uint(swap, 2) + uint(topUp, 3), uint(close.params[plain]!, 3), name);
    checked++;
  }
  assert.ok(checked > 0);
  assert.ok(covered > 0);
});

test("no scenario throws", () => {
  const threw = Object.entries(results).filter(([, value]) => value && typeof value === "object" && "threw" in value);
  assert.deepEqual(
    threw.map(([name]) => name),
    [],
  );
});

test("ETH margin is sent as value only when the context names the native token", () => {
  const native = results["open/ethMargin/plan/100"] as { plan: { actions: string }; value: string };
  const erc20 = results["sdk:open/ethMargin/erc20/100"] as { plan: { actions: string }; value: string };
  assert.equal(native.value, "500000000000000000n");
  assert.equal(erc20.value, "0n");
  assert.equal(erc20.plan.actions, `0x00${native.plan.actions.slice(2)}`);
});

test("lowering leverage on a narrow single-debt range swaps ALL of the non-debt token instead of capping at min", () => {
  const WAD = 10n ** 18n;
  const WETH = "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73" as const;
  const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168" as const;
  const price0Wad = 1470n * WAD;
  const sqrtPrice = BigInt(sqrtPriceX96FromUsd(price0Wad.toString(), WAD.toString(), 18, 6));
  const mkPairView = () =>
    ({
      price0Wad,
      price1Wad: WAD,
      sigma0Wad: (WAD * 110n) / 100n,
      sigma1Wad: (WAD * 101n) / 100n,
      penaltyWad: (WAD * 108n) / 100n,
      oracleSqrtPriceX96: sqrtPrice,
    }) as sdk.PairView;
  const markets = [
    { asset: WETH, decimals: 18, priceWad: price0Wad } as unknown as sdk.MarketView,
    { asset: USDG, decimals: 6, priceWad: WAD } as unknown as sdk.MarketView,
  ];
  const makePos = (lowPrice: number, highPrice: number, ethDebt: bigint, usdgDebt = 0n) => {
    const sqrtPaX96 = sdk.sqrtAt(sdk.alignTick(sdk.priceToTick(lowPrice, 18, 6), 1, "down"));
    const sqrtPbX96 = sdk.sqrtAt(sdk.alignTick(sdk.priceToTick(highPrice, 18, 6), 1, "up"));
    const liq = sdk.liquidityForAmounts({ sqrtPaX96, sqrtPbX96 }, sqrtPrice, 5_000_000_000_000_000n, 7_500_000n);
    const debts = [
      ...(ethDebt > 0n
        ? [{ asset: WETH, assets: ethDebt, valueUsdWad: (ethDebt * price0Wad) / WAD, borrowAprWad: 0n }]
        : []),
      ...(usdgDebt > 0n
        ? [{ asset: USDG, assets: usdgDebt, valueUsdWad: usdgDebt * 10n ** 12n, borrowAprWad: 0n }]
        : []),
    ];
    return {
      id: 17n,
      account: "0x1111111111111111111111111111111111111111",
      token0: WETH,
      token1: USDG,
      sqrtPaX96,
      sqrtPbX96,
      poolSqrtPriceX96: sqrtPrice,
      liquidity: liq,
      units: liq,
      totalUnits: liq,
      collateralUsdWad: 16n * WAD,
      debtUsdWad: (ethDebt * price0Wad) / WAD + usdgDebt * 10n ** 12n,
      healthWad: (WAD * 103n) / 100n,
      feesOwed0: 0n,
      feesOwed1: 0n,
      penaltyWad: (WAD * 108n) / 100n,
      debts,
    } as unknown as sdk.PositionView;
  };
  const decodeActions = (plan: sdk.RouterPlan) =>
    plan
      .encode()
      .actions.slice(2)
      .match(/../g)!
      .map((a) => Number.parseInt(a, 16));
  const word = (hex: string, index: number) => BigInt(`0x${hex.slice(2).match(/.{64}/g)![index]}`);
  const dexRoute = (a: `0x${string}`, b: `0x${string}`) => sdk.encodeV3Route([a, b], [100]);

  // 1. Narrow ±5.4% range, 100% ETH debt (Short ETH ~9.7x -> 7.6x), 1% slippage: swaps ALL USDG with minOut > 0
  const narrow = makePos(1397, 1556, 9_700_000_000_000_000n);
  const narrowCtx: sdk.EditContext = { position: narrow, pairView: mkPairView(), decimals0: 18, decimals1: 6 };
  const narrowChange = sdk.leverageChange(narrowCtx, 7.6, "pair");
  const planCtx = {
    slippageBps: 100n,
    swapFeeWad: WAD / 10_000n,
    route: dexRoute,
    poolSqrtPriceX96: sqrtPrice,
  };
  const narrowPlan = sdk.leveragePlan(narrow, narrowChange, markets, planCtx);
  assert.deepEqual(decodeActions(narrowPlan), [sdk.Action.Redeem, sdk.Action.Swap, sdk.Action.Repay, sdk.Action.Repay]);
  const swapParams = narrowPlan.encode().params[1]!;
  assert.equal(word(swapParams, 2), sdk.ALL, "DEX swap must sell ALL redeemed USDG, not min1");
  assert.ok(word(swapParams, 3) > 0n, "DEX swap keeps positive minOut floor from min1");

  // 2. Aggregator quote on the same narrow range: aggregator sells guaranteed floor, DEX sweeps ALL remainder
  const wanted: sdk.SwapRequest[] = [];
  sdk.leveragePlan(narrow, narrowChange, markets, { ...planCtx, wanted });
  assert.equal(wanted.length, 1);
  const aggPlan = sdk.leveragePlan(narrow, narrowChange, markets, {
    ...planCtx,
    quotes: new Map([[sdk.swapKey(wanted[0]!), { route: AGGREGATOR_ROUTE, amountOut: 1_000_000_000_000_000n }]]),
  });
  assert.deepEqual(decodeActions(aggPlan), [
    sdk.Action.Redeem,
    sdk.Action.Swap,
    sdk.Action.Swap,
    sdk.Action.Repay,
    sdk.Action.Repay,
  ]);
  assert.equal(word(aggPlan.encode().params[1]!, 2), wanted[0]!.amountIn);
  assert.equal(word(aggPlan.encode().params[2]!, 2), sdk.ALL);
  assert.equal(word(aggPlan.encode().params[2]!, 3), 0n);

  // 3. Ultra-narrow ±1% range with 1% slippage (min1 === 0): still emits DEX swap(ALL) for redeemed USDG
  const tight = makePos(1456, 1485, 9_700_000_000_000_000n);
  const tightCtx: sdk.EditContext = { position: tight, pairView: mkPairView(), decimals0: 18, decimals1: 6 };
  const tightChange = sdk.leverageChange(tightCtx, 7.6, "pair");
  const tightPlan = sdk.leveragePlan(tight, tightChange, markets, planCtx);
  assert.deepEqual(decodeActions(tightPlan), [sdk.Action.Redeem, sdk.Action.Swap, sdk.Action.Repay, sdk.Action.Repay]);
  assert.equal(word(tightPlan.encode().params[1]!, 2), sdk.ALL);

  // 4. Two-sided debt where surplus token's min covers its target repay: repays surplus first, swaps ALL left
  const wide = makePos(1000, 2000, 6_000_000_000_000_000n, 1_500_000n);
  const wideCtx: sdk.EditContext = { position: wide, pairView: mkPairView(), decimals0: 18, decimals1: 6 };
  const wideChange = sdk.leverageChange(wideCtx, 2.0, "pair");
  const widePlan = sdk.leveragePlan(wide, wideChange, markets, planCtx);
  assert.deepEqual(decodeActions(widePlan), [
    sdk.Action.Redeem,
    sdk.Action.Repay,
    sdk.Action.Swap,
    sdk.Action.Repay,
    sdk.Action.Repay,
  ]);
  assert.equal(word(widePlan.encode().params[1]!, 2), wideChange.repay1);
  assert.equal(word(widePlan.encode().params[2]!, 2), sdk.ALL);
  assert.ok(word(widePlan.encode().params[3]!, 2) > 0n && word(widePlan.encode().params[3]!, 2) <= wideChange.repay0);
  assert.equal(word(widePlan.encode().params[4]!, 2), sdk.ALL);

  // 5. noSwap=true emits no swaps
  const noSwapPlan = sdk.leveragePlan(narrow, narrowChange, markets, planCtx, true);
  assert.deepEqual(decodeActions(noSwapPlan), [sdk.Action.Redeem, sdk.Action.Repay, sdk.Action.Repay]);
});
