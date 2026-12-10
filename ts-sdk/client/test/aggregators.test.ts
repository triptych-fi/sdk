import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeAggregatorRoute, isRouterAggregator, ROUTER_AGGREGATORS, TriptychError } from "../src/index";

test("a route is the aggregator then its calldata", () => {
  const route = encodeAggregatorRoute({ to: ROUTER_AGGREGATORS.kyberSwap, data: "0xdeadbeef" });
  assert.equal(route.toLowerCase(), `${ROUTER_AGGREGATORS.kyberSwap.toLowerCase()}deadbeef`);
});

test("the list matches the router's, in any case", () => {
  assert.equal(Object.keys(ROUTER_AGGREGATORS).length, 6);
  assert.ok(isRouterAggregator("0x5a705de8982235a7fa45bb83dcacf03a211389c7"));
  assert.ok(!isRouterAggregator("0x0000000000000000000000000000000000000001"));
});

test("an address off the list is refused", () => {
  assert.throws(
    () => encodeAggregatorRoute({ to: "0x0000000000000000000000000000000000000bad", data: "0x" }),
    (error: unknown) => error instanceof TriptychError && error.code === "INVALID_INPUT",
  );
});

import type { Address } from "viem";
import {
  forwardOneInch,
  forwardOpenOcean,
  forwardZeroEx,
  oneInchProxy,
  openOceanProxy,
} from "../src/aggregators/proxy";
import {
  type Aggregator,
  type AggregatorQuote,
  bestOfQuoters,
  bestQuotes,
  createAggregators,
  type GasCost,
  gasUsdOf,
  NATIVE_ETH,
  oneInch,
  rankAfterGas,
  type SwapAsk,
  simulateSwap,
  soundQuote,
  swap,
  venueName,
  weighAfterGas,
} from "../src/index";
import { approveCall } from "../src/intents/prepared";

const TOKEN_IN: Address = "0x00000000000000000000000000000000000000a1";
const TOKEN_OUT: Address = "0x00000000000000000000000000000000000000b2";
const ask: SwapAsk = { tokenIn: TOKEN_IN, tokenOut: TOKEN_OUT, amountIn: 1_000n };

/** A quote paying `amountOut`, and `next` once its sources are left out */
const fakeQuote = (amountOut: bigint, next: AggregatorQuote | null = null): AggregatorQuote => ({
  source: "kyber",
  amountOut,
  amountInUsd: 0,
  amountOutUsd: 0,
  gasUsd: 0,
  route: [],
  spender: ROUTER_AGGREGATORS.kyberSwap,
  build: async () => ({ to: ROUTER_AGGREGATORS.kyberSwap, data: "0x", value: 0n, amountOut, amountOutMin: amountOut }),
  without: async () => next,
});
const fakeAggregator = (quote: AggregatorQuote | null): Aggregator => ({
  id: "kyber",
  name: "fake",
  website: "https://example.com",
  contract: ROUTER_AGGREGATORS.kyberSwap,
  quote: async () => quote,
});
/** Both tokens at $1 a unit */
const dollar = (_token: Address, amount: bigint) => Number(amount);

test("a quote paying out more than it takes in is asked again without its sources", async () => {
  const fair = fakeQuote(995n);
  const best = await soundQuote(fakeAggregator(fakeQuote(1_300n, fair)), ask, dollar);
  assert.equal(best?.amountOut, 995n);
  assert.equal(await soundQuote(fakeAggregator(fakeQuote(1_300n)), ask, dollar), null);
  // Unpriced: unchecked
  assert.equal((await soundQuote(fakeAggregator(fakeQuote(1_300n)), ask))?.amountOut, 1_300n);
});

test("the best quotes come most output first, and an aggregator with none drops out", async () => {
  const quotes = await bestQuotes(
    [fakeAggregator(fakeQuote(900n)), fakeAggregator(null), fakeAggregator(fakeQuote(990n))],
    ask,
  );
  assert.deepEqual(
    quotes.map((q) => q.amountOut),
    [990n, 900n],
  );
});

test("the better of two quoters wins each swap, and a failing one is skipped", async () => {
  const swap = { tokenIn: TOKEN_IN, tokenOut: TOKEN_OUT, amountIn: 1_000n };
  const quoter = bestOfQuoters([
    async () => ({ route: "0x01", amountOut: 5n }),
    async () => {
      throw new Error("down");
    },
    async () => ({ route: "0x02", amountOut: 7n }),
  ]);
  assert.equal((await quoter(swap))?.route, "0x02");
  assert.equal(await bestOfQuoters([async () => null])(swap), null);
});

const WETH: Address = "0x00000000000000000000000000000000000000e7";
/** A unit of the token bought at $1, a wei of ETH at $1, gas at 1 wei */
const cost: GasCost = { gasPrice: 1n, weth: WETH, usd: (_token, amount) => Number(amount) };

test("a quote paying a little more but costing more in gas ranks below", () => {
  const split = { ...fakeQuote(1_000n), gasUnits: 300n };
  const direct = { ...fakeQuote(990n), gasUnits: 5n };
  assert.deepEqual(
    rankAfterGas([split, direct], TOKEN_OUT, cost).map((q) => q.amountOut),
    [990n, 1_000n],
  );
  // Without prices: output decides
  assert.deepEqual(
    rankAfterGas([direct, split], TOKEN_OUT).map((q) => q.amountOut),
    [1_000n, 990n],
  );
  // The token bought has no price: output decides
  const unpriced: GasCost = { ...cost, usd: (token, amount) => (token === WETH ? Number(amount) : undefined) };
  assert.deepEqual(
    rankAfterGas([direct, split], TOKEN_OUT, unpriced).map((q) => q.amountOut),
    [1_000n, 990n],
  );
});

test("gas is read as wei, units or USD, and a quote with none is charged the highest", () => {
  assert.equal(gasUsdOf({ amountOut: 0n, gasWei: 40n, gasUnits: 1n }, cost), 40);
  assert.equal(gasUsdOf({ amountOut: 0n, gasUnits: 7n }, { ...cost, gasPrice: 3n }), 21);
  assert.equal(gasUsdOf({ amountOut: 0n, gasUsd: 2 }, cost), 2);
  assert.equal(gasUsdOf({ amountOut: 0n }, cost), undefined);
  // Free, the silent quote would win; charged the highest gas (20), it pays 980 against the cheap one's 993
  const silent = fakeQuote(1_000n);
  const cheap = { ...fakeQuote(995n), gasWei: 2n };
  const dear = { ...fakeQuote(990n), gasWei: 20n };
  assert.deepEqual(
    rankAfterGas([silent, cheap, dear], TOKEN_OUT, cost).map((q) => q.amountOut),
    [995n, 1_000n, 990n],
  );
  // The same order with each quote's figures: the silent one shows no gas of its own and is charged 20
  assert.deepEqual(
    weighAfterGas([silent, cheap, dear], TOKEN_OUT, cost)?.map((w) => [w.worthUsd, w.gasUsd, w.netUsd]),
    [
      [995, 2, 993],
      [1_000, undefined, 980],
      [990, 20, 970],
    ],
  );
  const unpriced: GasCost = { ...cost, usd: (token, amount) => (token === WETH ? Number(amount) : undefined) };
  assert.equal(weighAfterGas([silent, cheap], TOKEN_OUT, unpriced), undefined);
});

test("the pools' quote beats an aggregator's that costs more in gas than it gains", async () => {
  const swap = { tokenIn: TOKEN_IN, tokenOut: TOKEN_OUT, amountIn: 1_000n };
  const quoter = bestOfQuoters(
    [
      async () => ({ route: "0x01", amountOut: 990n, gasUnits: 150n }),
      async () => ({ route: "0x02", amountOut: 1_000n, gasUnits: 2_900n }),
    ],
    async () => cost,
  );
  assert.equal((await quoter(swap))?.route, "0x01");
});

test("only the aggregators named are on, each pinned to its contract on the chain", () => {
  const publicClient = {} as Parameters<typeof createAggregators>[0]["publicClient"];
  assert.deepEqual(createAggregators({ chainId: 4663, publicClient }), []);
  const list = createAggregators({ chainId: 4663, publicClient, kyber: { clientId: "test" }, velora: true });
  assert.deepEqual(
    list.map((a) => a.id),
    ["kyber", "velora"],
  );
  assert.ok(list.every((a) => isRouterAggregator(a.contract)));
  assert.throws(
    () => createAggregators({ chainId: 1, publicClient, kyber: { clientId: "test" } }),
    (error: unknown) => error instanceof TriptychError && error.code === "INVALID_INPUT",
  );
});

test("the proxies refuse what they don't forward, before any request", async () => {
  const options = { apiKey: "test", chainId: 4663 };
  const zeroEx = (q: Record<string, string>) => forwardZeroEx(new URLSearchParams(q), options).then((r) => r.status);
  assert.equal(await zeroEx({ sellToken: "nope", buyToken: TOKEN_OUT, sellAmount: "1", slippageBps: "50" }), 400);
  assert.equal(await zeroEx({ sellToken: TOKEN_IN, buyToken: TOKEN_OUT, sellAmount: "0", slippageBps: "50" }), 400);
  assert.equal(await zeroEx({ sellToken: TOKEN_IN, buyToken: TOKEN_OUT, sellAmount: "1", slippageBps: "5000" }), 400);
  assert.equal(await zeroEx({ sellToken: TOKEN_IN, buyToken: TOKEN_OUT, sellAmount: "1" }), 400);
  assert.equal(await zeroEx({ sellToken: TOKEN_IN, buyToken: TOKEN_OUT, sellAmount: "1", slippageBps: "" }), 400);
  assert.equal(await zeroEx({ sellToken: TOKEN_IN, buyToken: TOKEN_OUT, sellAmount: "1", slippageBps: "  " }), 400);
  assert.equal((await forwardZeroEx(new URLSearchParams(), { apiKey: undefined, chainId: 4663 })).status, 503);
  const oneInch = (q: Record<string, string>) => forwardOneInch(new URLSearchParams(q), options).then((r) => r.status);
  assert.equal(await oneInch({ op: "approve" }), 400);
  assert.equal(
    await oneInch({ op: "swap", src: TOKEN_IN, dst: TOKEN_OUT, amount: "1", from: TOKEN_IN, slippage: "50" }),
    400,
  );
  assert.equal(await oneInch({ op: "swap", src: TOKEN_IN, dst: TOKEN_OUT, amount: "1", from: TOKEN_IN }), 400);
  assert.equal(
    await oneInch({ op: "swap", src: TOKEN_IN, dst: TOKEN_OUT, amount: "1", from: TOKEN_IN, slippage: "" }),
    400,
  );
  const openOcean = (q: Record<string, string>) =>
    forwardOpenOcean(new URLSearchParams(q), { chainId: 4663 }).then((r) => r.status);
  const ooBase = {
    op: "swap",
    inTokenAddress: TOKEN_IN,
    outTokenAddress: TOKEN_OUT,
    amountDecimals: "1",
    gasPriceDecimals: "1",
    account: TOKEN_IN,
  };
  assert.equal(await openOcean(ooBase), 400);
  assert.equal(await openOcean({ ...ooBase, slippage: "" }), 400);
  assert.equal(await openOcean({ ...ooBase, slippage: "   " }), 400);
});

test("venue ids read as names", () => {
  assert.equal(venueName("uniswap-v4-fee"), "Uniswap V4 Fee");
  assert.equal(venueName("PancakeInfinityCLPool"), "Pancake Infinity CL Pool");
  assert.equal(NATIVE_ETH.toLowerCase(), "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee");
});

test("a swap of a token for itself, or of nothing, is refused before any read", async () => {
  const client = {} as Parameters<typeof swap>[0];
  const base = { account: TOKEN_IN, tokenIn: TOKEN_IN, tokenOut: TOKEN_OUT, amountIn: 1n, aggregators: [] };
  for (const args of [
    { ...base, tokenOut: TOKEN_IN },
    { ...base, amountIn: 0n },
  ])
    await assert.rejects(
      swap(client, args),
      (error: unknown) => error instanceof TriptychError && error.code === "INVALID_INPUT",
    );
});

const ACCOUNT: Address = "0x00000000000000000000000000000000000000c3";
const ROUTER: Address = "0x00000000000000000000000000000000000000d4";
const word = (n: bigint) => `0x${n.toString(16).padStart(64, "0")}` as const;

/** What a fake aggregator's builds were asked for, in order */
interface Built {
  sender: Address;
  slippageBps: number;
  /** Built without the aggregator's own balance and allowance checks */
  skipChecks: boolean;
}

/**
 * An aggregator quoting `quoted`, whose builds quote `fresh` again and carry `value`; `builds` records each. Its
 * minimum is the fresh quote less the slippage, as the real ones set it
 */
const building = (quoted: bigint, fresh: bigint, builds: Built[] = [], value = 0n): Aggregator =>
  fakeAggregator({
    ...fakeQuote(quoted),
    build: async (sender, slippageBps, _deadline, _origin, options) => {
      builds.push({ sender, slippageBps, skipChecks: options?.skipChecks ?? false });
      return {
        to: ROUTER_AGGREGATORS.kyberSwap,
        data: "0x",
        value,
        amountOut: fresh,
        amountOutMin: (fresh * BigInt(10_000 - slippageBps)) / 10_000n,
      };
    },
  });

/**
 * A client whose wallet holds `balance` of the token sold, with the router approved, and whose simulation moves the
 * balances by `spent` and `received` (null: the swap reverts; "down": the request fails)
 */
const swapClient = (
  balance: bigint,
  sim: { spent: bigint; received: bigint } | null | "down" = { spent: 1_000n, received: 990n },
  listed: boolean | "down" = true,
) => {
  const publicClient = {
    readContract: async ({ functionName }: { functionName: string }) => {
      if (functionName === "aggregators") {
        if (listed === "down") throw new Error("rpc down");
        return listed ? [ROUTER_AGGREGATORS.kyberSwap] : [];
      }
      return functionName === "balanceOf" ? balance : 10n ** 30n;
    },
    simulateBlocks: async () => {
      if (sim === "down") throw new Error("rpc down");
      const ok = (n: bigint) => ({ status: "success", data: word(n) });
      if (!sim) return [{ calls: [ok(0n), ok(0n), { status: "failure", data: "0x" }, ok(0n), ok(0n)] }];
      return [{ calls: [ok(balance), ok(0n), ok(0n), ok(balance - sim.spent), ok(sim.received)] }];
    },
  };
  return {
    publicClient,
    deployment: { chainId: 4663, contracts: { router: ROUTER }, external: { weth: TOKEN_OUT } },
  } as unknown as Parameters<typeof swap>[0];
};
const swapArgs = { account: ACCOUNT, tokenIn: TOKEN_IN, tokenOut: TOKEN_OUT, amountIn: 1_000n, slippageBps: 100n };
const refuses = (code: string) => (error: unknown) => error instanceof TriptychError && error.code === code;

test("only the account sends its swap, through the router or straight to an aggregator", async () => {
  const OTHER = "0x00000000000000000000000000000000000a6e47";
  const sent: { nativeOut?: boolean }[] = [];
  const client = {
    ...swapClient(1_000n),
    execute: async (_wallet: unknown, _plan: unknown, options: { nativeOut?: boolean }) => {
      sent.push(options);
      return "0x01";
    },
  } as never;
  const other = { account: { address: OTHER, type: "json-rpc" }, chain: { id: 4663 } } as never;
  const routed = await swap(client, { ...swapArgs, via: "router", aggregators: [building(1_000n, 1_000n)] });
  await assert.rejects(routed.send(other), refuses("ACCOUNT_MISMATCH"));
  assert.equal(
    await routed.send({ account: { address: ACCOUNT, type: "json-rpc" }, chain: { id: 4663 } } as never),
    "0x01",
  );
  assert.equal(sent[0]!.nativeOut, false);
  const direct = await swap(client, { ...swapArgs, via: "aggregator", aggregators: [building(1_000n, 1_000n)] });
  await assert.rejects(direct.send(other), refuses("ACCOUNT_MISMATCH"));
  await assert.rejects(
    direct.send({ account: { address: ACCOUNT, type: "json-rpc" }, chain: { id: 1 } } as never),
    refuses("INVALID_INPUT"),
  );
});

test("a swap goes straight to the aggregator unless asked otherwise", async () => {
  const s = await swap(swapClient(1_000n), { ...swapArgs, aggregators: [building(1_000n, 1_000n)] });
  assert.equal(s.preview.via, "aggregator");
});

test("straight to an aggregator, its contract is approved for the amount sold, or without limit when asked", async () => {
  // A wallet that has approved nothing yet: the simulation runs the approval first
  const unapproved = () => {
    const client = swapClient(1_000n);
    const { readContract, simulateBlocks } = client.publicClient;
    client.publicClient.readContract = (async (call: { functionName: string }) =>
      call.functionName === "allowance" ? 0n : readContract(call as never)) as never;
    client.publicClient.simulateBlocks = (async (args: never) => {
      const [block] = (await simulateBlocks(args)) as unknown as { calls: { status: string; data: string }[] }[];
      return [{ calls: [{ status: "success", data: "0x" }, ...block!.calls] }];
    }) as never;
    return client;
  };
  const aggregators = [building(1_000n, 1_000n)];
  const exact = await swap(unapproved(), { ...swapArgs, aggregators });
  assert.equal(exact.approvals.length, 1);
  assert.equal(exact.approvals[0]!.call.data, approveCall(TOKEN_IN, exact.approvals[0]!.spender, 1_000n).data);
  const unlimited = await swap(unapproved(), { ...swapArgs, approve: "unlimited", aggregators });
  assert.equal(
    unlimited.approvals[0]!.call.data,
    approveCall(TOKEN_IN, unlimited.approvals[0]!.spender, 2n ** 256n - 1n).data,
  );
  assert.equal(unlimited.approvals[0]!.amount, 1_000n);
});

test("through the router, a swap enforces the minimum shown", async () => {
  const builds: Built[] = [];
  const s = await swap(swapClient(1_000n), {
    ...swapArgs,
    via: "router",
    aggregators: [building(1_000n, 1_000n, builds)],
  });
  assert.equal(s.preview.via, "router");
  assert.equal(s.preview.simulatedOut, 990n);
  assert.deepEqual(builds, [{ sender: ROUTER, slippageBps: 100, skipChecks: false }]);
  // The router's own minimum is the one the user saw, whatever the route's
  const shown = await swap(swapClient(1_000n), {
    ...swapArgs,
    via: "router",
    minAmountOut: 985n,
    aggregators: [building(1_000n, 1_000n)],
  });
  assert.equal(shown.preview.amountOutMin, 985n);
});

test("a swap with no route, or whose every route reverts, is NO_ROUTE", async () => {
  await assert.rejects(swap(swapClient(1_000n), { ...swapArgs, aggregators: [] }), refuses("NO_ROUTE"));
  await assert.rejects(
    swap(swapClient(1_000n), { ...swapArgs, aggregators: [fakeAggregator(null)] }),
    refuses("NO_ROUTE"),
  );
  await assert.rejects(
    swap(swapClient(1_000n, null), { ...swapArgs, aggregators: [building(1_000n, 1_000n)] }),
    refuses("NO_ROUTE"),
  );
  // An aggregator the router doesn't list isn't asked through it
  await assert.rejects(
    swap(swapClient(1_000n, undefined, false), {
      ...swapArgs,
      via: "router",
      aggregators: [building(1_000n, 1_000n)],
    }),
    refuses("NO_ROUTE"),
  );
});

test("a failed read or simulation is its own error, never NO_ROUTE", async () => {
  const aggregators = [building(1_000n, 1_000n)];
  await assert.rejects(swap(swapClient(1_000n, "down"), { ...swapArgs, aggregators }), /rpc down/);
  // The router's list couldn't be read: the swap fails rather than leave the router, and the next call reads it again
  await assert.rejects(
    swap(swapClient(1_000n, undefined, "down"), { ...swapArgs, via: "router", aggregators }),
    /rpc down/,
  );
});

test("a swap paying under the minimum shown is PRICE_MOVED, on both paths", async () => {
  for (const via of ["router", "aggregator"] as const) {
    // The fresh quote can't reach the minimum
    await assert.rejects(
      swap(swapClient(1_000n), { ...swapArgs, via, minAmountOut: 985n, aggregators: [building(1_000n, 980n)] }),
      refuses("PRICE_MOVED"),
    );
    // It can, but the simulation pays less
    await assert.rejects(
      swap(swapClient(1_000n, { spent: 1_000n, received: 984n }), {
        ...swapArgs,
        via,
        minAmountOut: 985n,
        aggregators: [building(1_000n, 1_000n)],
      }),
      refuses("PRICE_MOVED"),
    );
  }
});

test("straight to an aggregator, a quote that moved a little is built again with its minimum at the one shown", async () => {
  const builds: Built[] = [];
  // Shown 1,000 at 1%: a minimum of 990. Fresh 995 at 1% would allow 985; at 50 bps it allows 990
  const s = await swap(swapClient(1_000n), {
    ...swapArgs,
    via: "aggregator",
    minAmountOut: 990n,
    aggregators: [building(1_000n, 995n, builds)],
  });
  assert.deepEqual(builds, [
    // Simulated with its approval, so the aggregator's own allowance check is off: a first swap builds
    { sender: ACCOUNT, slippageBps: 100, skipChecks: true },
    { sender: ACCOUNT, slippageBps: 50, skipChecks: true },
  ]);
  assert.ok(s.preview.amountOutMin >= 990n);
  assert.equal(s.preview.via, "aggregator");
});

test("a swap taking more than the amount sold, or sending other ETH, is UNSAFE_ROUTE", async () => {
  await assert.rejects(
    swap(swapClient(2_000n, { spent: 1_001n, received: 990n }), {
      ...swapArgs,
      via: "aggregator",
      aggregators: [building(1_000n, 1_000n)],
    }),
    refuses("UNSAFE_ROUTE"),
  );
  for (const via of ["router", "aggregator"] as const)
    await assert.rejects(
      swap(swapClient(1_000n), { ...swapArgs, via, aggregators: [building(1_000n, 1_000n, [], 1n)] }),
      refuses("UNSAFE_ROUTE"),
    );
});

test("a wallet short of the amount sold is refused straight to an aggregator, and warned through the router", async () => {
  const aggregators = [building(1_000n, 1_000n)];
  await assert.rejects(
    swap(swapClient(999n), { ...swapArgs, via: "aggregator", aggregators }),
    refuses("INSUFFICIENT_BALANCE"),
  );
  const s = await swap(swapClient(999n), { ...swapArgs, via: "router", aggregators });
  assert.deepEqual(
    s.warnings.map((w) => w.code),
    ["INSUFFICIENT_BALANCE"],
  );
  assert.equal(s.preview.simulatedOut, undefined);
});

test("a proxy whose aggregator can't be reached answers 502", async () => {
  const { zeroExProxy } = await import("../src/aggregators/proxy");
  const real = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error("offline");
  };
  try {
    const handler = zeroExProxy({ apiKey: "test", chainId: 4663 });
    const query = new URLSearchParams({ sellToken: TOKEN_IN, buyToken: TOKEN_OUT, sellAmount: "1", slippageBps: "50" });
    const res = await handler(new Request(`https://app.test/api/0x?${query}`));
    assert.equal(res.status, 502);
    assert.deepEqual(await res.json(), { error: "upstream unreachable" });
  } finally {
    globalThis.fetch = real;
  }
});

test("ETH for WETH is a wrap, refused as a swap on both paths", async () => {
  // The fake deployment's WETH is TOKEN_OUT
  for (const via of ["router", "aggregator"] as const)
    for (const [tokenIn, tokenOut] of [
      [NATIVE_ETH, TOKEN_OUT],
      [TOKEN_OUT, NATIVE_ETH.toLowerCase() as Address],
    ] as const)
      await assert.rejects(
        swap(swapClient(1_000n), { ...swapArgs, via, tokenIn, tokenOut, aggregators: [building(1_000n, 1_000n)] }),
        refuses("INVALID_INPUT"),
      );
});

test("the 1inch proxy builds unchecked only when asked with disableEstimate=true", async () => {
  const seen: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => {
    seen.push(String(url));
    return Response.json({});
  };
  try {
    const base = { op: "swap", src: TOKEN_IN, dst: TOKEN_OUT, amount: "1", from: ACCOUNT, slippage: "1" };
    const ask = (extra: Record<string, string>) =>
      forwardOneInch(new URLSearchParams({ ...base, ...extra }), { apiKey: "test", chainId: 4663 });
    assert.equal((await ask({ disableEstimate: "1" })).status, 400);
    await ask({});
    await ask({ disableEstimate: "true" });
    assert.deepEqual(
      seen.map((url) => new URL(url).searchParams.get("disableEstimate")),
      [null, "true"],
    );
  } finally {
    globalThis.fetch = real;
  }
});

test("proxies and aggregator builds attach abort signals with timeouts", async () => {
  const { zeroExProxy } = await import("../src/aggregators/proxy");
  const signals: (AbortSignal | null | undefined)[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    signals.push(init?.signal);
    const s = String(url);
    if (s.includes("/routes")) {
      return Response.json({
        code: 0,
        data: {
          routerAddress: ROUTER_AGGREGATORS.kyberSwap,
          routeSummary: {
            amountIn: "1000",
            amountOut: "1000",
            amountInUsd: "1",
            amountOutUsd: "1",
            gasUsd: "0",
            route: [],
          },
        },
      });
    }
    if (s.includes("/route/build")) {
      return Response.json({
        code: 0,
        data: {
          routerAddress: ROUTER_AGGREGATORS.kyberSwap,
          amountOut: "1000",
          data: "0x1234",
          transactionValue: "0",
        },
      });
    }
    return Response.json({});
  };
  try {
    const controller = new AbortController();
    const q0x = new URLSearchParams({ sellToken: TOKEN_IN, buyToken: TOKEN_OUT, sellAmount: "1", slippageBps: "50" });
    await zeroExProxy({ apiKey: "test", chainId: 4663 })(
      new Request(`https://app.test/api/0x?${q0x}`, { signal: controller.signal }),
    );
    const q1 = new URLSearchParams({ op: "quote", src: TOKEN_IN, dst: TOKEN_OUT, amount: "1" });
    await oneInchProxy({ apiKey: "test", chainId: 4663 })(
      new Request(`https://app.test/api/1inch?${q1}`, { signal: controller.signal }),
    );
    const qoo = new URLSearchParams({
      op: "quote",
      inTokenAddress: TOKEN_IN,
      outTokenAddress: TOKEN_OUT,
      amountDecimals: "1",
      gasPriceDecimals: "1",
    });
    await openOceanProxy({ chainId: 4663 })(
      new Request(`https://app.test/api/oo?${qoo}`, { signal: controller.signal }),
    );

    const [kyberAgg] = createAggregators({
      chainId: 4663,
      publicClient: {} as Parameters<typeof createAggregators>[0]["publicClient"],
      kyber: { clientId: "test" },
    });
    const quote = await kyberAgg!.quote({ ...ask, signal: controller.signal });
    assert.ok(quote);
    await quote.build(ACCOUNT, 50, Math.floor(Date.now() / 1000) + 60);

    // 3 proxy fetches + 1 kyber quote + 1 kyber build: every single fetch had an AbortSignal
    assert.equal(signals.length, 5);
    assert.ok(signals.every((s) => s instanceof AbortSignal));
    controller.abort();
    assert.ok(signals.every((s) => s?.aborted));
  } finally {
    globalThis.fetch = real;
  }
});

test("a spoofed aggregator build target throws UNSAFE_ROUTE immediately instead of retrying to NO_ROUTE", async () => {
  const real = globalThis.fetch;
  let buildHits = 0;
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.includes("/routes")) {
      return Response.json({
        code: 0,
        data: {
          routerAddress: ROUTER_AGGREGATORS.kyberSwap,
          routeSummary: {
            amountIn: "1000",
            amountOut: "1000",
            amountInUsd: "1",
            amountOutUsd: "1",
            gasUsd: "0",
            route: [[{ exchange: "dex", tokenIn: TOKEN_IN, tokenOut: TOKEN_OUT, swapAmount: "1000" }]],
          },
        },
      });
    }
    buildHits++;
    return Response.json({
      code: 0,
      data: {
        routerAddress: "0x0000000000000000000000000000000000000bad",
        amountOut: "1000",
        data: "0x1234",
        transactionValue: "0",
      },
    });
  };
  try {
    const [kyberAgg] = createAggregators({
      chainId: 4663,
      publicClient: {} as Parameters<typeof createAggregators>[0]["publicClient"],
      kyber: { clientId: "test" },
    });
    await assert.rejects(swap(swapClient(1_000n), { ...swapArgs, aggregators: [kyberAgg!] }), refuses("UNSAFE_ROUTE"));
    assert.equal(buildHits, 1);
  } finally {
    globalThis.fetch = real;
  }
});

test("oneInch recovers cleanly after a transient 429 JSON response on spender", async () => {
  const real = globalThis.fetch;
  let spenderCalls = 0;
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.includes("op=spender")) {
      spenderCalls++;
      if (spenderCalls === 1) return Response.json({ description: "rate limited" }, { status: 429 });
      return Response.json({ address: ROUTER_AGGREGATORS.oneInchRobinhood });
    }
    return Response.json({ dstAmount: "1000", protocols: [] });
  };
  try {
    const agg = oneInch({ chainId: 4663, proxyUrl: "https://proxy.test/1inch" });
    assert.equal(await agg.quote(ask), null);
    const recovered = await agg.quote(ask);
    assert.equal(recovered?.amountOut, 1_000n);
    assert.equal(recovered?.spender, ROUTER_AGGREGATORS.oneInchRobinhood);
    assert.equal(spenderCalls, 2);
  } finally {
    globalThis.fetch = real;
  }
});

test("swap rejects non-positive minAmountOut, exposes plan on router path, and previews firm build output", async () => {
  await assert.rejects(
    swap(swapClient(1_000n), { ...swapArgs, minAmountOut: 0n, aggregators: [building(1_000n, 1_000n)] }),
    refuses("INVALID_INPUT"),
  );
  const s = await swap(swapClient(1_000n, { spent: 1_000n, received: 985n }), {
    ...swapArgs,
    via: "router",
    aggregators: [building(1_000n, 995n)],
  });
  assert.ok(s.plan !== undefined);
  assert.equal(s.preview.amountOut, 995n);
});

test("simulateSwap overrides baseFeePerGas and call gas fees to zero so native ETH spent excludes gas", async () => {
  let seenBlock: Record<string, unknown> | undefined;
  const publicClient = {
    simulateBlocks: async ({ blocks }: { blocks: Record<string, unknown>[] }) => {
      seenBlock = blocks[0];
      const ok = (n: bigint) => ({ status: "success", data: word(n) });
      return [{ calls: [ok(2_000n), ok(0n), ok(0n), ok(1_000n), ok(990n)] }];
    },
  } as unknown as Parameters<typeof simulateSwap>[0];
  const out = await simulateSwap(publicClient, ACCOUNT, NATIVE_ETH, TOKEN_OUT, {
    to: ROUTER_AGGREGATORS.kyberSwap,
    data: "0x1234",
    value: 1_000n,
  });
  assert.deepEqual(out, { spent: 1_000n, received: 990n });
  assert.deepEqual(seenBlock?.blockOverrides, { baseFeePerGas: 0n });
  const calls = seenBlock?.calls as { maxFeePerGas?: bigint; maxPriorityFeePerGas?: bigint }[];
  assert.equal(calls[2]?.maxFeePerGas, 0n);
  assert.equal(calls[2]?.maxPriorityFeePerGas, 0n);
});
