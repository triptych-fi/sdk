import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { FABLES_ACTION_SETTLE_REWARDS } from "../src/dexes";
import { Action, DEX_ACTION_START, RouterPlan } from "../src/router";

// The contracts' source, from the `contracts/` submodule at the repository root; skipped while it isn't checked out
const ROOT = new URL("../../../", import.meta.url);
const SOURCE = new URL("contracts/src/interfaces/ITriptychRouter.sol", ROOT);
const FABLES_ROUTER = new URL("contracts/src/periphery/routers/TriptychFablesRouter.sol", ROOT);

test("the router's actions are numbered as the contract's enum orders them", { skip: !existsSync(SOURCE) }, () => {
  const body = /enum Action \{([^}]*)\}/.exec(readFileSync(SOURCE, "utf8"))?.[1];
  assert.ok(body, "ITriptychRouter.Action not found");
  const names = body
    .split(",")
    .map((name) => name.replace(/\/\/.*$/gm, "").trim())
    .filter(Boolean);
  assert.ok(names.length <= DEX_ACTION_START, "shared actions must stay below DEX_ACTION_START");
  assert.deepEqual(Object.fromEntries(names.map((name, i) => [name, i])), Action);
});

test("Fables' DEX-local router action matches TriptychFablesRouter", { skip: !existsSync(FABLES_ROUTER) }, () => {
  const match = /ACTION_SETTLE_REWARDS\s*=\s*(\d+)/.exec(readFileSync(FABLES_ROUTER, "utf8"));
  assert.ok(match, "TriptychFablesRouter.ACTION_SETTLE_REWARDS not found");
  assert.equal(Number(match[1]), FABLES_ACTION_SETTLE_REWARDS);
});

test("RouterPlan.dex accepts 128..255 and rejects shared or out-of-range codes", () => {
  const plan = new RouterPlan().dex(DEX_ACTION_START, "0x1234").dex(255, "0x5678");
  assert.equal(plan.encode().actions, "0x80ff");
  assert.throws(() => new RouterPlan().dex(0, "0x"), RangeError);
  assert.throws(() => new RouterPlan().dex(127, "0x"), RangeError);
  assert.throws(() => new RouterPlan().dex(256, "0x"), RangeError);
});
