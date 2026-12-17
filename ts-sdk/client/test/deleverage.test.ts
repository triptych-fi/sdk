import assert from "node:assert/strict";
import { test } from "node:test";
import type { Address, Hex } from "viem";
import * as sdk from "../src/index";
import { AGGREGATOR_ROUTE, loadCore } from "./flows.scenarios";

loadCore();
const W = 10n ** 18n;
const { weth: t0, stable: t1 } = sdk.getDeployment(4663, "uniswap-v3")!.external;
const word = (s: Hex, i: number) => BigInt(`0x${s.slice(2 + i * 64, 66 + i * 64)}`);
const side = (address: bigint) => {
  assert.ok(address === BigInt(t0) || address === BigInt(t1));
  return address === BigInt(t0) ? 0 : 1;
};
const min = (a: bigint, b: bigint) => (a < b ? a : b);

// Interpret the bytes sent to execute. Both tokens are worth $1, with different decimals.
// An unpayable action aborts the entire model transaction. No planner helpers size the fills.
function execute(
  plan: sdk.RouterPlan,
  p: sdk.PositionView,
  scale: bigint[],
  debt: bigint[],
  price: bigint,
  fill: bigint,
) {
  const { actions, params } = plan.encode();
  const held = [0n, 0n],
    owed = [...debt];
  let units = p.units;
  for (const [i, s] of params.entries()) {
    const action = Number.parseInt(actions.slice(i * 2 + 2, i * 2 + 4), 16);
    if (action === sdk.Action.Redeem) {
      assert.equal(word(s, 0), p.id);
      const cut = word(s, 1);
      assert.ok(cut > 0n && cut < units);
      units -= cut;
      const out = sdk.amountsForLiquidity(p, price, cut);
      if (out.amount0 < word(s, 2) || out.amount1 < word(s, 3)) return;
      held[0] += out.amount0;
      held[1] += out.amount1;
    } else if (action === sdk.Action.Swap) {
      const a = side(word(s, 0)),
        b = side(word(s, 1));
      assert.notEqual(a, b);
      const n = word(s, 2) === sdk.ALL ? held[a]! : word(s, 2);
      const got = (n * scale[b]! * fill) / (scale[a]! * 10000n);
      if (n > held[a]! || got < word(s, 3)) return;
      held[a] -= n;
      held[b] += got;
    } else {
      assert.ok(action === sdk.Action.Repay || action === sdk.Action.RepayAtLeast);
      assert.equal(word(s, 0), p.id);
      const a = side(word(s, 1)),
        requested = word(s, 2);
      if (requested !== sdk.ALL && min(requested, owed[a]!) > held[a]!) return;
      const paid = min(owed[a]!, action === sdk.Action.RepayAtLeast || requested === sdk.ALL ? held[a]! : requested);
      held[a] -= paid;
      owed[a] -= paid;
    }
  }
  return { held, owed, units };
}

test("seeded edits execute their encoded repayments or revert across range boundaries, decimals and debt splits", () => {
  let seed = Number(process.env.SDK_SEED ?? 1234567) >>> 0;
  const pick = (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * n);
  };
  const count = Number(process.env.SDK_CASES ?? 300);
  let accepted = 0,
    rejected = 0,
    aggregated = 0;
  for (let i = 0; i < count; i++) {
    const decimals0 = [6, 8, 18][pick(3)]!,
      decimals1 = [6, 8, 18][pick(3)]!;
    const scale = [10n ** BigInt(decimals0), 10n ** BigInt(decimals1)];
    const price = (v: number) => sdk.sqrtPriceX96AtPrice(v, decimals0, decimals1);
    const center = price(1);
    const width = [0.002, 0.01, 0.054, 0.4][pick(4)]!;
    const offset = [0, -1, 1, -1.1, 1.1, 0.4][pick(6)]! * width;
    const range = { sqrtPaX96: price(1 + (offset - width)), sqrtPbX96: price(1 + (offset + width)) };
    assert.ok(range.sqrtPaX96 > 0n);
    const budget = BigInt(10 + pick(100000));
    let units = sdk.liquidityForAmounts(range, center, budget * scale[0]!, budget * scale[1]!);
    const value = (amounts: bigint[]) => (amounts[0]! * W) / scale[0]! + (amounts[1]! * W) / scale[1]!;
    const collateral = (u: bigint) => {
      const a = sdk.amountsForLiquidity(range, center, u);
      return value([a.amount0, a.amount1]);
    };
    const split = [0, 1, 40, 50, 60, 99, 100][pick(7)]!;
    const total = (collateral(units) * BigInt(65 + pick(24))) / 100n;
    let debt = scale.map((s, k) => (total * s * BigInt(k === 0 ? split : 100 - split)) / (100n * W));
    const pairView = {
      price0Wad: W,
      price1Wad: W,
      sigma0Wad: (104n * W) / 100n,
      sigma1Wad: (102n * W) / 100n,
      penaltyWad: (104n * W) / 100n,
      oracleSqrtPriceX96: center,
    } as sdk.PairView;
    const markets = [t0, t1].map(
      (asset, k) => ({ asset, priceWad: W, decimals: k === 0 ? decimals0 : decimals1 }) as sdk.MarketView,
    );
    const bps = [50n, 100n, 500n][pick(3)]!;
    for (const target of [(230 + pick(40)) / 100, (170 + pick(40)) / 100, (110 + pick(40)) / 100]) {
      const p = {
        id: 17n,
        token0: t0,
        token1: t1,
        ...range,
        units,
        totalUnits: units,
        liquidity: units,
        poolSqrtPriceX96: center,
        penaltyWad: pairView.penaltyWad,
        collateralUsdWad: collateral(units),
        debtUsdWad: value(debt),
        debts: [t0, t1].map((asset, k) => ({ asset, assets: debt[k]! })),
      } as unknown as sdk.PositionView;
      const change = sdk.leverageChange({ position: p, pairView, decimals0, decimals1 }, target, "pair");
      const wanted: sdk.SwapRequest[] = [];
      const ctx = {
        poolSqrtPriceX96: center,
        slippageBps: bps,
        swapFeeWad: 0n,
        route: (a: Address, b: Address) => sdk.encodeV3Route([a, b], [100]),
      };
      const legacy = sdk.leveragePlan(p, change, markets, { ...ctx, wanted });
      const compact = sdk.leveragePlan(p, change, markets, { ...ctx, repayAtLeast: true });
      const request = wanted[0];
      let plan = legacy;
      if (request?.exact && pick(2)) {
        const a = side(BigInt(request.tokenIn));
        const amountOut = (request.amountIn * scale[1 - a]!) / scale[a]!;
        plan = sdk.leveragePlan(p, change, markets, {
          ...ctx,
          quotes: new Map([[sdk.swapKey(request), { route: AGGREGATOR_ROUTE, amountOut }]]),
        });
        aggregated++;
      }
      const fair = execute(plan, p, scale, debt, center, 10000n);
      assert.ok(fair, `fair fill rejected for case ${i} seed ${seed} target ${target}`);
      const moved = price(1 + ((pick(2) ? 1 : -1) * Number(bps)) / 20000);
      for (const [spot, rate] of [
        [center, 10000n],
        [center, 8000n],
        [moved, 9999n],
      ] as const) {
        const actual = execute(plan, p, scale, debt, spot, rate);
        assert.deepEqual(execute(legacy, p, scale, debt, spot, rate), execute(compact, p, scale, debt, spot, rate));
        if (!actual) {
          rejected++;
          continue;
        }
        accepted++;
        const size = collateral(actual.units),
          margin = size - value(actual.owed);
        assert.ok(margin > 0n);
        assert.ok(Number(size) / Number(margin) <= target / (1 - Number(bps) / 10000) + 0.0001);
        assert.ok(value(actual.held) <= 4n * 10n ** 12n, "unexpected margin withdrawal");
        for (const k of [0, 1]) {
          const paid = debt[k]! - actual.owed[k]!;
          assert.ok(paid * 10000n >= (k === 0 ? change.repay0 : change.repay1) * (10000n - bps));
        }
      }
      units = fair.units;
      debt = fair.owed;
    }
  }
  assert.ok(accepted >= count * 2 && rejected > 0 && aggregated > 0);
});
