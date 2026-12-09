import assert from "node:assert/strict";
import { test } from "node:test";
import { type Address, createPublicClient, custom, decodeFunctionData, encodeFunctionResult, type Hex } from "viem";
import { robinhood } from "viem/chains";
import {
  DEPLOYMENTS,
  type DexKey,
  getDeployments,
  type RealtimeStatus,
  readPoolProtocolFee,
  startRealtimeFeed,
  TriptychError,
  uniswapV3PoolAbi,
  uniswapV4StateViewAbi,
} from "../src/index";
import { v3LiquidityEvent, v3SwapEvent, v4LiquidityEvent, v4SwapEvent } from "../src/realtime/events";

const POOL: Address = "0xabcd000000000000000000000000000000000001";
const POOL_ID: Hex = `0x${"Ab".repeat(32)}`;
const OWNER: Address = "0xc011000000000000000000000000000000000002";
const TX: Hex = `0x${"11".repeat(32)}`;
const SALT: Hex = `0x${"00".repeat(32)}`;
const SQRT_1 = 1n << 96n;

const fails = (code: string) => (error: unknown) => error instanceof TriptychError && error.code === code;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// No WebSocket to listen on: the feed polls, so nothing here leaves the process
const quietChain = { ...robinhood, rpcUrls: { default: { http: ["http://rpc.test"] } } };

/** A chain that answers from `request`, and records the calls it was asked */
function fakeChain(answer: (to: Address, data: Hex) => Hex = () => "0x") {
  const calls: Address[] = [];
  const publicClient = createPublicClient({
    chain: quietChain,
    transport: custom({
      request: async ({ method, params }: { method: string; params: [{ to: Address; data: Hex }] }) => {
        if (method === "eth_blockNumber") return "0x10";
        if (method !== "eth_call") throw new Error(`unexpected ${method}`);
        calls.push(params[0].to);
        return answer(params[0].to, params[0].data);
      },
    }),
  });
  return { publicClient, calls };
}

/** What every decoded log carries besides its arguments */
const logBase = {
  address: POOL,
  blockHash: TX,
  blockNumber: 7n,
  data: "0x",
  logIndex: 3,
  transactionHash: TX,
  transactionIndex: 0,
  removed: false,
  topics: [] as never,
} as const;

test("a v3 swap's amounts are the pool's balance change: positive is paid in", () => {
  const swap = v3SwapEvent({
    ...logBase,
    eventName: "Swap",
    args: {
      sender: OWNER,
      recipient: OWNER,
      amount0: 500n,
      amount1: -1_200n,
      sqrtPriceX96: SQRT_1,
      liquidity: 9n,
      tick: -4,
    },
  });
  assert.deepEqual(swap, {
    pool: POOL.toLowerCase(),
    poolRef: POOL,
    txHash: TX,
    logIndex: 3,
    blockNumber: 7n,
    sqrtPriceX96: SQRT_1,
    tick: -4,
    liquidity: 9n,
    in0: 500n,
    in1: 0n,
    out0: 0n,
    out1: 1_200n,
  });
});

test("a v4 swap's amounts are the swapper's: negative is paid in, and it carries its fee", () => {
  const swap = v4SwapEvent({
    ...logBase,
    eventName: "Swap",
    args: {
      id: POOL_ID,
      sender: OWNER,
      amount0: -500n,
      amount1: 1_200n,
      sqrtPriceX96: SQRT_1,
      liquidity: 9n,
      tick: -4,
      fee: 3000,
    },
  });
  assert.equal(swap.pool, POOL_ID.toLowerCase());
  assert.equal(swap.poolRef, POOL_ID);
  assert.equal(swap.feePips, 3000);
  assert.deepEqual([swap.in0, swap.in1, swap.out0, swap.out1], [500n, 0n, 0n, 1_200n]);
});

test("liquidity changes: one position keeps one key, and a change of no liquidity is not one", () => {
  const range = { owner: OWNER, tickLower: -60, tickUpper: 60, amount0: 10n, amount1: 20n };
  const mint = v3LiquidityEvent({ ...logBase, eventName: "Mint", args: { ...range, sender: OWNER, amount: 5n } }, true);
  const burn = v3LiquidityEvent({ ...logBase, eventName: "Burn", args: { ...range, amount: 5n } }, false);
  assert.equal(mint?.kind, "v3");
  assert.equal(mint?.add, true);
  assert.equal(burn?.add, false);
  assert.equal(mint?.position, burn?.position);
  assert.equal(mint?.position, `${OWNER.toLowerCase()}:-60:60`);
  // On v3 a burn of nothing only books the position's fees
  assert.equal(v3LiquidityEvent({ ...logBase, eventName: "Burn", args: { ...range, amount: 0n } }, false), null);

  const modify = { id: POOL_ID, sender: OWNER, tickLower: -60, tickUpper: 60, salt: SALT };
  const removed = v4LiquidityEvent({
    ...logBase,
    eventName: "ModifyLiquidity",
    args: { ...modify, liquidityDelta: -5n },
  });
  assert.deepEqual(removed && [removed.kind, removed.add, removed.pool], ["v4", false, POOL_ID.toLowerCase()]);
  assert.equal(removed?.kind === "v4" && removed.liquidityDelta, -5n);
  assert.equal(
    v4LiquidityEvent({ ...logBase, eventName: "ModifyLiquidity", args: { ...modify, liquidityDelta: 0n } }),
    null,
  );
});

test("with no socket the feed polls, and stops when told", async () => {
  const { publicClient } = fakeChain();
  const statuses: RealtimeStatus[] = [];
  const blocks: bigint[] = [];
  let polls = 0;
  const stop = startRealtimeFeed({
    publicClient,
    pollMs: 10,
    onStatus: (status) => statuses.push(status),
    onBlock: (block) => blocks.push(block),
    onPoll: () => polls++,
  });
  await wait(60);
  stop();
  const polled = polls;
  assert.deepEqual(statuses, ["polling", "off"]);
  // A block is told once, however often it is read
  assert.deepEqual(blocks, [16n]);
  assert.ok(polled >= 2);
  await wait(40);
  assert.equal(polls, polled);
});

test("the feed refuses a chain it can't serve and a pool that is neither an address nor an id", () => {
  const { publicClient } = fakeChain();
  assert.throws(() => startRealtimeFeed({ publicClient, pools: ["0x1234"] }), fails("INVALID_INPUT"));
  const elsewhere = createPublicClient({
    chain: { ...quietChain, id: 999_999 },
    transport: custom({ request: async () => "0x10" }),
  });
  assert.throws(() => startRealtimeFeed({ publicClient: elsewhere }), fails("INVALID_INPUT"));
  const nowhere = createPublicClient({ transport: custom({ request: async () => "0x10" }) });
  assert.throws(() => startRealtimeFeed({ publicClient: nowhere }), fails("INVALID_INPUT"));
});

test("readPoolProtocolFee reads a v3 pool's fee switch from the pool and a v4 pool's from StateView", async () => {
  const stateView = getDeployments(robinhood.id)[0]!.external.uniswapV4StateView;
  const { publicClient, calls } = fakeChain((_, data) => {
    if (decodeFunctionData({ abi: [...uniswapV3PoolAbi, ...uniswapV4StateViewAbi], data }).functionName === "slot0") {
      // feeProtocol 0x54: 1/4 of the fee on token0 in, 1/5 on token1 in
      return encodeFunctionResult({
        abi: uniswapV3PoolAbi,
        functionName: "slot0",
        result: [SQRT_1, 0, 0, 0, 0, 0x54, true],
      });
    }
    // protocolFee: 100 pips on token0 in, 200 on token1 in
    return encodeFunctionResult({
      abi: uniswapV4StateViewAbi,
      functionName: "getSlot0",
      result: [SQRT_1, 0, (200 << 12) | 100, 3000],
    });
  });
  assert.deepEqual(await readPoolProtocolFee(publicClient, POOL), [{ div: 4 }, { div: 5 }]);
  assert.deepEqual(await readPoolProtocolFee(publicClient, POOL_ID), [{ pips: 100 }, { pips: 200 }]);
  assert.deepEqual(calls, [POOL, stateView]);
});

/**
 * Which events each DEX's pools emit. A DEX added to `DexKey` fails the typecheck here until it has a line. If its
 * pools emit neither Uniswap v3's events nor v4's, the feed can't hear them yet: teach `src/realtime/events.ts` and
 * `feed.ts` its events first, then add it here
 */
const POOL_EVENTS: Record<DexKey, "uniswap-v3" | "uniswap-v4"> = {
  "uniswap-v3": "uniswap-v3",
  "uniswap-v4": "uniswap-v4",
  fables: "uniswap-v4",
};

test("the feed knows the pool events of every deployed DEX", () => {
  for (const { key } of DEPLOYMENTS) assert.ok(key in POOL_EVENTS, `the realtime feed has no events for "${key}"`);
});
