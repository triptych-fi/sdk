import assert from "node:assert/strict";
import { test } from "node:test";
import { type Address, decodeFunctionData, type Hex, type PublicClient, parseAbi } from "viem";
import { robinhood } from "viem/chains";
import {
  Action,
  ALL,
  createBaseClient,
  getDeployment,
  MAX_PERMIT2_AMOUNT,
  RouterPlan,
  TriptychError,
  type TriptychWallet,
} from "../src";

const deployment = getDeployment(robinhood.id, "uniswap-v3")!;
const { stable, weth } = deployment.external;
const ACCOUNT: Address = "0x1111111111111111111111111111111111111111";
const SIGNATURE = `0x${"ab".repeat(65)}` as const;

interface Signed {
  details: { token: Address; amount: bigint; expiration: number; nonce: number }[];
  spender: Address;
  sigDeadline: bigint;
}

/** A wallet sending a plan for itself, with what each token lets the router and Permit2 move */
function setup(
  over: {
    direct?: bigint;
    permit2?: [bigint, number, number];
    mode?: "exact" | "standing";
    standingSeconds?: number;
  } = {},
) {
  const signed: Signed[] = [];
  const sent: { actions: string }[] = [];
  const publicClient = {
    readContract: async ({ functionName, args }: { functionName: string; args: readonly unknown[] }) => {
      if (functionName !== "allowance") throw new Error(functionName);
      // Permit2's allowance (user, token, spender) is a tuple; a token's (owner, spender) is one number
      if (args.length === 3) return over.permit2 ?? [0n, 0, 7];
      return args[1] === deployment.contracts.router ? (over.direct ?? 0n) : 10n ** 30n;
    },
    simulateContract: async (call: { args: readonly unknown[] }) => {
      sent.push({ actions: call.args[0] as string });
      return { request: call };
    },
    estimateContractGas: async () => 100_000n,
  } as unknown as PublicClient;
  const wallet = {
    account: { address: ACCOUNT, type: "json-rpc" },
    chain: robinhood,
    signTypedData: async ({ message }: { message: Signed }) => {
      signed.push(message);
      return SIGNATURE;
    },
    writeContract: async () => "0xsent",
  } as unknown as TriptychWallet;
  const client = createBaseClient({
    publicClient,
    deployment,
    permitMode: over.mode ? () => over.mode! : undefined,
    standingSeconds: over.standingSeconds === undefined ? undefined : () => over.standingSeconds!,
  });
  return { client, wallet, signed, sent };
}

const plan = () => new RouterPlan().pull(stable, 40n).pull(weth, 5n).supply(stable, ALL);
const first = (actions: string) => Number.parseInt(actions.slice(2, 4), 16);

test("a wallet's send signs the router's Permit2 allowance for exactly what the plan pulls, ending at its deadline", async () => {
  const { client, wallet, signed, sent } = setup();
  const before = Math.floor(Date.now() / 1000);
  assert.equal(await client.execute(wallet, plan(), { deadlineSeconds: 600 }), "0xsent");
  assert.equal(signed.length, 1);
  const [{ details, spender, sigDeadline }] = signed as [Signed];
  assert.equal(spender, deployment.contracts.router);
  assert.deepEqual(
    details.map((d) => [d.token, d.amount, d.nonce]),
    [
      [stable, 40n, 7],
      [weth, 5n, 7],
    ],
  );
  assert.ok(details.every((d) => BigInt(d.expiration) === sigDeadline));
  assert.ok(sigDeadline >= BigInt(before + 600) && sigDeadline <= BigInt(before + 605));
  // The PERMIT action runs before the pulls
  assert.equal(first(sent[0]!.actions), Action.Permit);
});

test("a standing allowance is no limit for 30 days", async () => {
  const { client, wallet, signed } = setup({ mode: "standing" });
  const before = Math.floor(Date.now() / 1000);
  await client.execute(wallet, plan());
  const [{ details }] = signed as [Signed];
  assert.ok(details.every((d) => d.amount === MAX_PERMIT2_AMOUNT));
  assert.ok(details.every((d) => d.expiration >= before + 30 * 86_400 && d.expiration <= before + 30 * 86_400 + 5));
  // The option on a send wins over the client's setting
  const exact = setup({ mode: "standing" });
  await exact.client.execute(exact.wallet, plan(), { permit: "exact" });
  assert.deepEqual(
    exact.signed[0]!.details.map((d) => d.amount),
    [40n, 5n],
  );
});

test("a standing allowance lasts as long as the client says, and 0 is never", async () => {
  const week = setup({ mode: "standing", standingSeconds: 7 * 86_400 });
  const before = Math.floor(Date.now() / 1000);
  await week.client.execute(week.wallet, plan());
  assert.ok(
    week.signed[0]!.details.every(
      (d) => d.expiration >= before + 7 * 86_400 && d.expiration <= before + 7 * 86_400 + 5,
    ),
  );
  const never = setup({ mode: "standing", standingSeconds: 0 });
  await never.client.execute(never.wallet, plan());
  assert.ok(never.signed[0]!.details.every((d) => d.expiration === 2 ** 48 - 1));
});

test("nothing is signed for a token the router may already pull enough of", async () => {
  const far = Math.floor(Date.now() / 1000) + 86_400;
  for (const over of [{ direct: 10n ** 30n }, { permit2: [MAX_PERMIT2_AMOUNT, far, 3] as [bigint, number, number] }]) {
    const { client, wallet, signed, sent } = setup(over);
    await client.execute(wallet, plan());
    assert.equal(signed.length, 0);
    assert.equal(first(sent[0]!.actions), Action.Pull);
  }
  // An allowance that is too small, or ends before the call's deadline, is signed again
  for (const permit2 of [
    [39n, far, 3],
    [MAX_PERMIT2_AMOUNT, Math.floor(Date.now() / 1000) + 60, 3],
  ] as [bigint, number, number][]) {
    const { client, wallet, signed } = setup({ permit2 });
    await client.execute(wallet, plan());
    assert.equal(signed.length, 1);
    assert.ok(signed[0]!.details.every((d) => d.nonce === 3));
  }
});

/** A smart account's send: the Permit2 allowances among the calls of its batch */
async function smartSend(permit2: [bigint, number, number] | undefined, permit?: "exact" | "standing") {
  const { client } = setup({ permit2 });
  const batches: { to: Address; data: Hex }[][] = [];
  const wallet = {
    account: { address: ACCOUNT, type: "smart" },
    chain: robinhood,
    sendTransaction: async ({ calls }: { calls: { to: Address; data: Hex }[] }) => {
      batches.push(calls);
      return "0xsent";
    },
  } as unknown as TriptychWallet;
  await client.execute(wallet, plan(), { permit });
  const abi = parseAbi(["function approve(address token, address spender, uint160 amount, uint48 expiration)"]);
  return batches[0]!
    .filter((call) => call.to === deployment.external.permit2)
    .map((call) => decodeFunctionData({ abi, data: call.data }).args);
}

test("a smart account's allowance is a call it pays for, so it is a standing one that later sends reuse", async () => {
  const now = Math.floor(Date.now() / 1000);
  const standing = await smartSend(undefined);
  assert.deepEqual(
    standing.map(([token, spender, amount]) => [token, spender, amount]),
    [
      [stable, deployment.contracts.router, MAX_PERMIT2_AMOUNT],
      [weth, deployment.contracts.router, MAX_PERMIT2_AMOUNT],
    ],
  );
  for (const [, , , expiration] of standing) assert.ok(Math.abs(expiration - (now + 30 * 86_400)) < 5);

  // With one standing, the batch is the action alone
  assert.deepEqual(await smartSend([MAX_PERMIT2_AMOUNT, now + 86_400, 7]), []);

  const exact = await smartSend(undefined, "exact");
  assert.deepEqual(
    exact.map(([, , amount]) => amount),
    [40n, 5n],
  );
});

test("RouterPlan.pulls deduplicates tokens case-insensitively and exact permits clamp to uint160 max", async () => {
  const mixed = new RouterPlan()
    .pull(stable, 15n)
    .pull(stable.toLowerCase() as Address, 25n)
    .supply(stable, ALL);
  assert.equal(mixed.pulls.length, 1);
  assert.equal(mixed.pulls[0]!.amount, 40n);

  const { client, wallet, signed } = setup({ mode: "exact" });
  await client.execute(wallet, mixed);
  assert.equal(signed[0]!.details.length, 1);
  assert.equal(signed[0]!.details[0]!.amount, 40n);

  const huge = setup({ mode: "exact" });
  await huge.client.execute(huge.wallet, new RouterPlan().pull(stable, ALL).supply(stable, ALL));
  assert.equal(huge.signed[0]!.details[0]!.amount, MAX_PERMIT2_AMOUNT);
});

test("wallet on the wrong or missing chain is refused before any signature or send", async () => {
  const { client, wallet, signed } = setup();
  const wrongChain = { ...wallet, chain: { id: 1 } } as unknown as TriptychWallet;
  const noChain = { ...wallet, chain: undefined } as unknown as TriptychWallet;
  const invalid = (error: unknown) => error instanceof TriptychError && error.code === "INVALID_INPUT";
  for (const bad of [wrongChain, noChain]) {
    await assert.rejects(client.execute(bad, plan()), invalid);
    await assert.rejects(client.withdrawShares(bad, stable, 1n), invalid);
    await assert.rejects(client.approvePermit2(bad, stable), invalid);
  }
  assert.equal(signed.length, 0);
});
