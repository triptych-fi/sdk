import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { type Address, decodeErrorResult, type PublicClient, toFunctionSelector } from "viem";
import { robinhood } from "viem/chains";
import { createBaseClient, getDeployment, intentTools, loadCore, triptychErrorsAbi, withdraw } from "../src/index";

const deployment = getDeployment(robinhood.id, "uniswap-v3")!;
const { stable } = deployment.external;
const ACCOUNT: Address = "0x1111111111111111111111111111111111111111";

// Runs before anything else loads WASM in this worker process: proves both that a failed loadCore() does not
// stay poisoned, and that withdraw() loads the core on its own before calling core.withdrawal().
test("loadCore resets after a failed load, and withdraw loads the core on its own", async () => {
  const g = globalThis as { window?: unknown; fetch: typeof fetch };
  const realWindow = g.window;
  const realFetch = g.fetch;
  g.window = {};
  g.fetch = async () => {
    throw new Error("wasm offline");
  };
  try {
    await assert.rejects(loadCore(), /wasm offline/);
  } finally {
    if (realWindow === undefined) delete g.window;
    else g.window = realWindow;
    g.fetch = realFetch;
  }

  const publicClient = {
    readContract: async ({ functionName }: { functionName: string }) => {
      if (functionName === "getLender") {
        return [
          {
            asset: stable,
            shares: 900_000000n,
            assets: 1000_000000n,
            valueUsdWad: 1000n * 10n ** 18n,
            maxRedeem: 900_000000n,
            maxRedeemAssets: 1000_000000n,
          },
        ];
      }
      throw new Error(`unexpected read: ${functionName}`);
    },
  } as unknown as PublicClient;

  const client = createBaseClient({ publicClient, deployment });
  const withdrawn = await withdraw(client, { account: ACCOUNT, asset: stable, amount: "all" });
  assert.equal(withdrawn.preview.amount, 1000_000000n);
  assert.equal(withdrawn.preview.shares, 900_000000n);
});

test("the generated error list names a revert from any contract in a call, each error once", () => {
  const signatures = triptychErrorsAbi.map((e) => `${e.name}(${e.inputs.map((input) => input.type).join(",")})`);
  assert.equal(new Set(signatures).size, signatures.length);
  // The core's, the router's, an adapter's, the token helper's, and Permit2's (one of them in no artifact)
  for (const known of [
    "NotLiquidatable()",
    "ExcessiveInput(address,uint256,uint256)",
    "GaugeOff(bytes32)",
    "TransferFromFailed()",
    "AllowanceExpired(uint256)",
    "InvalidNonce()",
  ]) {
    assert.ok(signatures.includes(known), known);
  }
  for (const bare of ["NotLiquidatable", "TransferFromFailed", "InvalidNonce"]) {
    const { errorName } = decodeErrorResult({ abi: triptychErrorsAbi, data: toFunctionSelector(`${bare}()`) });
    assert.equal(errorName, bare);
  }
});

test("llms.txt intents table and tool count stay in sync with intentTools", () => {
  const llms = readFileSync(new URL("../llms.txt", import.meta.url), "utf8");
  const section = /## Intents\n([\s\S]*?)\n## /.exec(llms)?.[1];
  assert.ok(section, "llms.txt must have an ## Intents section");
  const documented = [...section.matchAll(/^\| `([a-zA-Z0-9]+)` \|/gm)].map((m) => m[1]);
  assert.deepEqual(
    documented,
    intentTools.map((t) => t.name),
  );
  assert.ok(llms.includes("all fourteen intents"), "llms.txt intent count must match intentTools.length");
});
