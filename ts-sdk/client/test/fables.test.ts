import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { type Address, decodeFunctionData, type Hex, type PublicClient, zeroAddress } from "viem";
import { robinhood } from "viem/chains";
import { fablesDex } from "../src/dexes/fables";
import { DYNAMIC_FEE } from "../src/dexes/fables/encode";
import { dexOfPool } from "../src/dexes/registry";
import {
  Action,
  claimRewards,
  createBaseClient,
  encodeFablesMintData,
  encodeV4MintData,
  FABLES_ACTION_SETTLE_REWARDS,
  fablesAccountRewards,
  fablesAdapterAbi,
  fablesEmissionStreamAbi,
  fablesPoolRewards,
  fablesPoolStateOf,
  fablesRouterSettles,
  fablesSettlement,
  fablesStakeable,
  fablesState,
  getDeployment,
  resolvePool,
  type TriptychDeployment,
  TriptychError,
  type TriptychWallet,
  type V4PoolKey,
} from "../src/index";
import type { FablesPoolNow } from "../src/indexer";

const fails = (code: string) => (error: unknown) => error instanceof TriptychError && error.code === code;

const v4 = getDeployment(robinhood.id, "uniswap-v4")!;
const STREAM: Address = "0x4aA54fA62bC8f6052fB4D3494A3fA79741Bda14c";
const HOOK: Address = "0x06a889870C8f83640D6816319f72e2aA579b6080";
const FABLES: Address = "0xb63d07CEf74bE747231d601bb2FAa6B252c68106";
const ACCOUNT: Address = "0x1111111111111111111111111111111111111111";
const POSITION_ACCOUNT: Address = "0x2222222222222222222222222222222222222222";
const ROOT: Hex = `0x${"ab".repeat(32)}`;
const PROOF: Hex[] = [`0x${"01".repeat(32)}`, `0x${"02".repeat(32)}`];

const fables: TriptychDeployment = {
  ...v4,
  key: "fables",
  external: { ...v4.external, fablesEmissionStream: STREAM },
};

const ethKey: V4PoolKey = {
  currency0: zeroAddress,
  currency1: v4.external.stable,
  fee: DYNAMIC_FEE,
  tickSpacing: 10,
  hooks: HOOK,
};

type Read = { functionName: string; args?: readonly unknown[] };

const clientWith = (read: (call: Read) => unknown) =>
  createBaseClient({
    deployment: fables,
    publicClient: {
      getBlockNumber: async () => 1_000n,
      readContract: async (call: Read) => read(call),
    } as unknown as PublicClient,
  });

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const serveProofs = (body: unknown, ok = true) => {
  globalThis.fetch = (async () => ({ ok, status: ok ? 200 : 503, json: async () => body }) as Response) as typeof fetch;
};

test("Fables mint data is the Uniswap v4 adapter's: there is no stake choice, every position is staked", () => {
  const range = { tickLower: -600, tickUpper: 600, liquidity: 5n };
  assert.equal(encodeFablesMintData({ poolKey: ethKey, ...range }), encodeV4MintData({ poolKey: ethKey, ...range }));
});

test("a hooked v4 key is a Fables pool, a hookless one Triptych's Uniswap v4 set", () => {
  assert.equal(dexOfPool({ fee: DYNAMIC_FEE, tickSpacing: 10, v4Key: ethKey }).key, "fables");
  assert.equal(
    dexOfPool({ fee: 500, tickSpacing: 10, v4Key: { ...ethKey, fee: 500, hooks: zeroAddress } }).key,
    "uniswap-v4",
  );
});

test("resolvePool on Fables takes only the adapter's hooks and prices the pool at its hook's higher fee", async () => {
  const client = clientWith(({ functionName, args }) => {
    if (functionName === "isHook") return args?.[0] === HOOK;
    if (functionName === "getSlot0") return [2n ** 96n, 0, 0, 0];
    if (functionName === "currentFee") return args?.[1] ? 6000 : 3000;
    throw new Error(`unexpected ${functionName}`);
  });
  await assert.rejects(
    resolvePool(client, v4.external.weth, v4.external.stable, { tickSpacing: 10 }),
    fails("INVALID_INPUT"),
  );
  await assert.rejects(
    resolvePool(client, v4.external.weth, v4.external.stable, { tickSpacing: 10, hooks: ACCOUNT }),
    fails("INVALID_INPUT"),
  );
  const pool = await fablesDex.resolvePool(
    client,
    { token0: v4.external.weth, token1: v4.external.stable },
    { tickSpacing: 10, hooks: HOOK },
  );
  assert.equal(pool.ref.v4Key?.fee, DYNAMIC_FEE);
  assert.equal(pool.ref.v4Key?.hooks, HOOK);
  assert.equal(pool.swapFeeWad, 6000n * 10n ** 12n);
});

/** A Fables position whose holder is owed `rewards`, with the stream's latest root `root` and `claimed` of the leaf */
const claimClient = (rewards: bigint, root: Hex, claimed: bigint) =>
  clientWith(({ functionName }) => {
    if (functionName === "positions") return [ethKey, ROOT, -600, 600, 5n, POSITION_ACCOUNT];
    if (functionName === "rewardsOwed") return rewards;
    if (functionName === "rewardToken") return FABLES;
    if (functionName === "rootCount") return 3n;
    if (functionName === "rootAt") return [root, 0n, 0n];
    if (functionName === "keyOf") return `0x${"cd".repeat(32)}`;
    if (functionName === "claimedOf") return claimed;
    throw new Error(`unexpected ${functionName}`);
  });

const proofsFile = {
  root: ROOT,
  leaves: [
    { kind: 1, id: BigInt(POSITION_ACCOUNT).toString(), cumulative: "999", proof: [] },
    { kind: 0, id: BigInt(POSITION_ACCOUNT).toString(), cumulative: "700", proof: PROOF },
  ],
};

test("a Fables claim first claims what Fables settled to the position's account, then the adapter's", async () => {
  serveProofs(proofsFile);
  const claim = await claimRewards(claimClient(40n, ROOT, 300n), { account: ACCOUNT, id: 7n });
  assert.deepEqual(claim.preview, { rewardToken: FABLES, rewards: 40n, settling: 400n });
  assert.deepEqual(claim.warnings, []);
  const [settle, pay] = await claim.calls();
  assert.equal(settle?.to, STREAM);
  assert.deepEqual(decodeFunctionData({ abi: fablesEmissionStreamAbi, data: settle!.data }).args, [
    0,
    BigInt(POSITION_ACCOUNT),
    700n,
    PROOF,
  ]);
  assert.equal(pay?.to, fables.contracts.adapter);
  assert.deepEqual(decodeFunctionData({ abi: fablesAdapterAbi, data: pay!.data }).args, [ACCOUNT, 7n, ACCOUNT]);
});

test("a Fables claim skips the settlement when the leaf is claimed, the file is of neither of the last two roots, or it can't be read", async () => {
  serveProofs(proofsFile);
  const claimed = await claimRewards(claimClient(40n, ROOT, 700n), { account: ACCOUNT, id: 7n });
  assert.equal(claimed.preview.settling, 0n);
  assert.equal((await claimed.calls()).length, 1);

  const outdated = await claimRewards(claimClient(40n, `0x${"ef".repeat(32)}`, 0n), { account: ACCOUNT, id: 7n });
  assert.equal(outdated.preview.settling, 0n);
  assert.deepEqual(
    outdated.warnings.map((w) => w.code),
    ["PROOFS_UNAVAILABLE"],
  );

  // The file read above is the chain's root still: it isn't read again, so its host being down changes nothing
  serveProofs({}, false);
  const kept = await claimRewards(claimClient(40n, ROOT, 0n), { account: ACCOUNT, id: 7n });
  assert.ok(kept.preview.settling > 0n);
  assert.deepEqual(kept.warnings, []);

  const elsewhere = "https://offline.example/latest.json";
  const offline = await claimRewards(claimClient(40n, ROOT, 0n), { account: ACCOUNT, id: 7n, proofsUrl: elsewhere });
  assert.equal(offline.preview.settling, 0n);
  assert.deepEqual(
    offline.warnings.map((w) => w.code),
    ["PROOFS_UNAVAILABLE"],
  );
  await assert.rejects(
    claimRewards(claimClient(0n, ROOT, 0n), { account: ACCOUNT, id: 7n, proofsUrl: elsewhere }),
    fails("NOTHING_TO_DO"),
  );
});

/** The stream's roots by sequence, the last one the latest; `claimed` of the position account's leaf */
const streamClient = (roots: Hex[], claimed: bigint) =>
  clientWith(({ functionName, args }) => {
    if (functionName === "rootCount") return BigInt(roots.length);
    if (functionName === "rootAt") return [roots[Number(args?.[0])], 0n, 0n];
    if (functionName === "keyOf") return `0x${"cd".repeat(32)}`;
    if (functionName === "claimedOf") return claimed;
    throw new Error(`unexpected ${functionName}`);
  });

test("while Fables has posted a root and not yet its file, the file of the root before still counts and claims", async () => {
  const posted: Hex = `0x${"ef".repeat(32)}`;
  const url = "https://proxy.example/fables/root-before.json";
  serveProofs(proofsFile);
  const rewards = await fablesAccountRewards(streamClient([ROOT, posted], 300n), POSITION_ACCOUNT, url);
  assert.deepEqual(rewards, { earned: 700n, claimed: 300n, unclaimed: 400n, leaf: { cumulative: 700n, proof: PROOF } });
  const settlement = await fablesSettlement(streamClient([ROOT, posted], 300n), POSITION_ACCOUNT, url);
  assert.equal(settlement?.unclaimed, 400n);
  assert.deepEqual(settlement?.args, [0, BigInt(POSITION_ACCOUNT), 700n, PROOF]);

  // Two roots behind: the stream may not pay it any more, and the amount is not shown as nothing
  const older = streamClient([ROOT, posted, `0x${"12".repeat(32)}`], 300n);
  await assert.rejects(fablesAccountRewards(older, POSITION_ACCOUNT, url), fails("INDEXER_UNAVAILABLE"));
  // The only root ever posted has no root before it
  const first = streamClient([posted], 0n);
  await assert.rejects(fablesAccountRewards(first, POSITION_ACCOUNT, url), fails("INDEXER_UNAVAILABLE"));
});

/** `claimClient` on a router that settles in the same call */
const settlingClient = (rewards: bigint, root: Hex, claimed: bigint) =>
  clientWith(({ functionName }) => {
    if (functionName === "emissionStream") return STREAM;
    if (functionName === "positions") return [ethKey, ROOT, -600, 600, 5n, POSITION_ACCOUNT];
    if (functionName === "rewardsOwed") return rewards;
    if (functionName === "rewardToken") return FABLES;
    if (functionName === "rootCount") return 3n;
    if (functionName === "rootAt") return [root, 0n, 0n];
    if (functionName === "keyOf") return `0x${"cd".repeat(32)}`;
    if (functionName === "claimedOf") return claimed;
    throw new Error(`unexpected ${functionName}`);
  });

const actionsOf = (actions: Hex) => (actions.slice(2).match(/../g) ?? []).map((byte) => Number.parseInt(byte, 16));

test("on a router that settles, a Fables claim is one router call: settle the leaf, then claim", async () => {
  serveProofs(proofsFile);
  const client = settlingClient(40n, ROOT, 300n);
  assert.equal(await fablesRouterSettles(client), true);
  const claim = await claimRewards(client, { account: ACCOUNT, id: 7n });
  assert.deepEqual(claim.preview, { rewardToken: FABLES, rewards: 40n, settling: 400n });
  assert.ok(claim.plan, "a router plan, not direct calls");
  const { actions, params } = claim.plan.encode();
  assert.deepEqual(actionsOf(actions), [FABLES_ACTION_SETTLE_REWARDS, Action.ClaimRewards]);
  assert.equal(params.length, 2);

  const claimed = await claimRewards(settlingClient(40n, ROOT, 700n), { account: ACCOUNT, id: 7n });
  assert.deepEqual(actionsOf(claimed.plan!.encode().actions), [Action.ClaimRewards], "nothing to settle: claim only");
});

test("the first Fables router can't settle: the claim stays two direct calls", async () => {
  serveProofs(proofsFile);
  const client = claimClient(40n, ROOT, 300n);
  assert.equal(await fablesRouterSettles(client), false);
  const claim = await claimRewards(client, { account: ACCOUNT, id: 7n });
  assert.equal(claim.plan, undefined);
  assert.equal((await claim.calls()).length, 2);
});

test("a Fables smart-wallet claim batches stream claim and adapter claim into one sendTransaction", async () => {
  serveProofs(proofsFile);
  const claim = await claimRewards(claimClient(40n, ROOT, 300n), { account: ACCOUNT, id: 7n });
  let batched: readonly { to: Address; data: Hex }[] | undefined;
  const smartWallet = {
    account: { address: ACCOUNT, type: "smart" },
    chain: robinhood,
    sendTransaction: async ({ calls }: { calls: readonly { to: Address; data: Hex }[] }) => {
      batched = calls;
      return `0x${"12".repeat(32)}` as Hex;
    },
  } as unknown as TriptychWallet;
  await claim.send(smartWallet);
  assert.equal(batched?.length, 2);
  assert.equal(batched?.[0]?.to, STREAM);
  assert.equal(batched?.[1]?.to, fables.contracts.adapter);
});

test("fablesState: a position is staked while it holds liquidity, and its rewards are the adapter's count", async () => {
  const clientAt = (liquidity: bigint) =>
    clientWith(({ functionName }) => {
      if (functionName === "positions") return [ethKey, ROOT, -600, 600, liquidity, POSITION_ACCOUNT];
      // After the last units left, the adapter counts the FABLES in the position's account for its last holder
      if (functionName === "rewardsOwed") return 980n;
      if (functionName === "rewardToken") return FABLES;
      throw new Error(`unexpected ${functionName}`);
    });
  const open = await fablesState(clientAt(5n), ACCOUNT, 7n);
  assert.equal(open?.staked, true);
  assert.equal(open?.rewards, 980n);
  const closed = await fablesState(clientAt(0n), ACCOUNT, 7n);
  assert.equal(closed?.staked, false);
  assert.equal(closed?.rewards, 980n);
});

test("fablesSettlement retries with the on-chain root when a proxy serves a stale root", async () => {
  const staleRoot: Hex = `0x${"ef".repeat(32)}`;
  const urls: string[] = [];
  globalThis.fetch = (async (input: string | URL) => {
    const url = String(input);
    urls.push(url);
    const body = url.includes(`root=${ROOT}`) ? proofsFile : { root: staleRoot, leaves: [] };
    return { ok: true, status: 200, json: async () => body } as Response;
  }) as typeof fetch;
  const settlement = await fablesSettlement(
    claimClient(0n, ROOT, 300n),
    POSITION_ACCOUNT,
    (acct, root) => `https://proxy.example/fables/proofs/${acct}${root ? `?root=${root}` : ""}`,
  );
  assert.equal(urls.length, 2);
  assert.equal(settlement?.unclaimed, 400n);
});

test("fablesPoolRewards returns 0 emissions when ballotGate is zeroAddress", async () => {
  const client = clientWith(({ functionName }) => {
    if (functionName === "ballotGate") return zeroAddress;
    if (functionName === "claimFeeBps") return 1000;
    throw new Error(`unexpected ${functionName}`);
  });
  const rewards = await fablesPoolRewards(client, ethKey);
  assert.deepEqual(rewards, { perWeek: 0n, shareWad: 0n, epoch: 0n, claimFeeBps: 1000 });
});

test("the indexer's reading of a pool makes the state the chain reads make", () => {
  const id = `0x${"ab".repeat(32)}` as const;
  // Typed as the indexer answers it: its extra fields (the swap fees) are left alone
  const read: FablesPoolNow = {
    sqrtPriceX96: (2n ** 96n).toString(),
    tick: -120,
    liquidity: "5000",
    claimFeeBps: 1000,
    shareWad: (25n * 10n ** 16n).toString(),
    epoch: "9",
    budget: (1_000n * 10n ** 18n).toString(),
    fees: [3000, 4500],
  };
  const state = fablesPoolStateOf(id, read);
  // A quarter of the week's 1,000 FABLES
  assert.deepEqual(state, {
    id,
    sqrtPriceX96: 2n ** 96n,
    tick: -120,
    liquidity: 5_000n,
    perWeek: 250n * 10n ** 18n,
    shareWad: 25n * 10n ** 16n,
    epoch: 9n,
    claimFeeBps: 1000,
  });
});

test("fablesPoolRewards reads the claim fee per pool, and hook-wide on a hook without that", async () => {
  const withFee = (perPool: number | undefined) =>
    clientWith(({ functionName, args }) => {
      if (functionName === "ballotGate") return zeroAddress;
      if (functionName === "claimFeeBps" && args?.length === 1 && perPool !== undefined) return perPool;
      if (functionName === "claimFeeBps" && !args?.length) return 1000;
      throw new Error(`unexpected ${functionName}`);
    });
  assert.equal((await fablesPoolRewards(withFee(500), ethKey))?.claimFeeBps, 500);
  assert.equal((await fablesPoolRewards(withFee(undefined), ethKey))?.claimFeeBps, 1000);
});

test("a Fables pool takes opens only while it is unpaused and its gauge earns", async () => {
  const pool = (state: { paused?: boolean; pausedFor?: boolean; earning?: boolean; gate?: Address }) =>
    clientWith(({ functionName }) => {
      if (functionName === "paused") return state.paused ?? false;
      if (functionName === "pausedFor") return state.pausedFor ?? false;
      if (functionName === "ballotGate") return state.gate ?? ACCOUNT;
      if (functionName === "isGaugeEarning") return state.earning ?? true;
      throw new Error(`unexpected ${functionName}`);
    });

  assert.equal(await fablesStakeable(pool({}), ethKey), true);
  assert.equal(await fablesStakeable(pool({ paused: true }), ethKey), false);
  assert.equal(await fablesStakeable(pool({ pausedFor: true }), ethKey), false);
  assert.equal(await fablesStakeable(pool({ earning: false }), ethKey), false);
  assert.equal(await fablesStakeable(pool({ gate: zeroAddress }), ethKey), false);
});
