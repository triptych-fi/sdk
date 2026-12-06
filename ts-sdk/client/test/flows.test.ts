import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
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
