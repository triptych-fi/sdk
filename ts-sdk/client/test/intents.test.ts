import assert from "node:assert/strict";
import { test } from "node:test";
import { sqrtPriceX96FromUsd } from "@triptych-fi/sdk-core";
import {
  type Address,
  createPublicClient,
  custom,
  decodeFunctionData,
  erc20Abi,
  maxUint256,
  type PublicClient,
  parseAbi,
  type TransactionReceipt,
  toFunctionSelector,
  zeroAddress,
} from "viem";
import { robinhood } from "viem/chains";
import {
  ALL,
  addMargin,
  type BaseClient,
  batched,
  buildClosePlan,
  buildOpenPlan,
  closePosition,
  collectFees,
  collectLeftoverFees,
  compound,
  createBaseClient,
  createTriptychClient,
  encodeV3Route,
  getDeployment,
  getDeployments,
  intentTools,
  leftover,
  liquidate,
  liquidityForAmounts,
  loadCore,
  nearestUsableTick,
  type OpenPositionArgs,
  openPosition,
  poolValuedMarkets,
  preparedToJson,
  prepareIntent,
  priceToTick,
  RouterPlan,
  removeMargin,
  repay,
  resolvePool,
  seizedShareWad,
  setLeverage,
  sqrtAt,
  supply,
  switchDebt,
  TriptychError,
  type TriptychWallet,
  triptychRouterAbi,
  withdraw,
} from "../src/index";

await loadCore();

const WAD = 10n ** 18n;
const deployment = getDeployment(robinhood.id, "uniswap-v3")!;
const { weth, stable } = deployment.external;
const ACCOUNT: Address = "0x1111111111111111111111111111111111111111";
const POOL: Address = "0x3333333333333333333333333333333333333333";
const price0Wad = 3000n * WAD;
const oracleSqrtPriceX96 = BigInt(sqrtPriceX96FromUsd(price0Wad.toString(), WAD.toString(), 18, 6));
const poolSqrtPriceX96 = (oracleSqrtPriceX96 * 1001n) / 1000n;
const pairView = {
  enabled: true,
  token0: weth,
  token1: stable,
  price0Wad,
  price1Wad: WAD,
  sigma0Wad: (WAD * 110n) / 100n,
  sigma1Wad: (WAD * 101n) / 100n,
  penaltyWad: (WAD * 108n) / 100n,
  oracleSqrtPriceX96,
};
const market = (asset: Address, decimals: number, priceWad: bigint, unit: bigint) => ({
  asset,
  decimals,
  priceWad,
  supplyAssets: 2_000_000n * unit,
  borrowAssets: 900_000n * unit,
  borrowPrincipal: 880_000n * unit,
  borrowIndex: (900n * 10n ** 27n) / 880n,
  cash: 1_100_000n * unit,
  reserveFactorWad: WAD / 10n,
  supplyAprWad: WAD / 20n,
});
const markets = [market(weth, 18, price0Wad, 10n ** 15n), market(stable, 6, WAD, 10n ** 6n)];
const borrowFeeWad = WAD / 1000n;
const range = { sqrtPaX96: sqrtAt(-197400), sqrtPbX96: sqrtAt(-195360) };
const position = {
  id: 7n,
  account: ACCOUNT,
  token0: weth,
  token1: stable,
  ...range,
  poolSqrtPriceX96,
  liquidity: liquidityForAmounts(range, poolSqrtPriceX96, WAD, 3000_000000n),
  units: WAD,
  totalUnits: WAD,
  collateralUsdWad: 6000n * WAD,
  debtUsdWad: 2000n * WAD,
  healthWad: 2n * WAD,
  feesOwed0: 10n ** 15n,
  feesOwed1: 3_000000n,
  penaltyWad: (WAD * 108n) / 100n,
  debts: [{ asset: stable, assets: 2000_000000n, valueUsdWad: 2000n * WAD, borrowAprWad: 0n }],
};

const lent = {
  asset: stable,
  shares: 900_000000n,
  assets: 1000_000000n,
  valueUsdWad: 1000n * WAD,
  maxRedeem: 360_000000n,
  maxRedeemAssets: 400_000000n,
};

/** The real client over a chain that answers from fixtures: no network. `sent` records what `execute` was given */
function mock(
  over: {
    allowance?: bigint;
    pair?: object;
    held?: boolean;
    balance?: bigint;
    /** ETH balances by address, over `balance` */
    eth?: Record<string, bigint>;
    quotes?: boolean;
    position?: object;
    fees?: readonly [bigint, bigint];
    operator?: boolean;
    markets?: readonly object[];
  } = {},
) {
  const sent: { plan: string; options: unknown }[] = [];
  const direct: string[] = [];
  const held = { ...position, ...over.position, ...(over.held === false ? { units: 0n } : {}) };
  const reads: Record<string, (args: readonly unknown[]) => unknown> = {
    getPair: () => ({ ...pairView, pairKey: "0x00", ...over.pair }),
    getMarkets: () => over.markets ?? markets,
    getMarket: ([asset]) => {
      const hit = (over.markets ?? markets).find(
        (m) => (m as { asset: string }).asset.toLowerCase() === String(asset).toLowerCase(),
      );
      if (!hit) throw new Error("market not listed");
      return hit;
    },
    tokenRisk: () => ({
      sigmaWad: (WAD * 110n) / 100n,
      penaltyWad: (WAD * 108n) / 100n,
      collateralEnabled: true,
      liquid: true,
    }),
    borrowFeeWad: () => borrowFeeWad,
    liquidationFeeWad: () => WAD / 10n,
    factory: () => "0x4444444444444444444444444444444444444444",
    getPool: () => POOL,
    tokens: () => [weth, stable],
    feesOwed: () => over.fees ?? [0n, 0n],
    slot0: () => [poolSqrtPriceX96],
    tickSpacing: () => 60,
    // A Uniswap v4 or Fables pool: its price, its hook's fee, and the Fables adapter taking the hook
    getSlot0: () => [poolSqrtPriceX96, 0, 0, 0],
    currentFee: () => 3000,
    isHook: () => true,
    positions: () => [POOL, -197400, -195360],
    fee: () => 3000,
    // Permit2's allowance (user, token, spender) is a tuple; a token's (owner, spender) is one number. No Permit2 here
    allowance: (args) => (args.length === 3 ? [0n, 0, 0] : (over.allowance ?? 0n)),
    isOperator: () => over.operator ?? false,
    balanceOf: () => over.balance ?? 10n ** 30n,
    getPosition: () => held,
    getPositions: ([, ids]) => (ids as readonly bigint[]).map((id) => ({ ...held, id })),
    getLender: () => [lent],
    convertToShares: ([, assets]) => ((assets as bigint) * 9n) / 10n,
    // The 0.05% tier pays the most; the others answer too
    quoteExactInputSingle: ([q]) => {
      if (!over.quotes) throw new Error("no quoter");
      const { tokenIn, amountIn, fee } = q as { tokenIn: Address; amountIn: bigint; fee: number };
      const fair = tokenIn === weth ? (amountIn * 3000n) / 10n ** 12n : (amountIn * 10n ** 12n) / 3000n;
      return [(fair * (fee === 500 ? 999n : 990n)) / 1000n];
    },
  };
  const publicClient = {
    readContract: async ({ functionName, args }: { functionName: string; args?: readonly unknown[] }) =>
      reads[functionName]!(args ?? []),
    getBalance: async ({ address }: { address: Address }) => over.eth?.[address] ?? over.balance ?? 10n ** 30n,
    simulateContract: async (call: { functionName: string }) => {
      direct.push(call.functionName);
      return { request: call };
    },
    estimateContractGas: async () => 100_000n,
  } as unknown as PublicClient;
  const client: BaseClient = {
    ...createBaseClient({ publicClient, deployment }),
    execute: async (_wallet, plan, options) => {
      sent.push({ plan: plan.encode().actions, options });
      return "0xsent";
    },
  };
  return { client, sent, direct };
}

const wallet = (address: Address) =>
  ({ account: { address }, chain: robinhood, writeContract: async () => "0xdirect" }) as unknown as TriptychWallet;
const args: OpenPositionArgs = {
  pair: { token0: stable, token1: weth },
  pool: { fee: 3000 },
  range: { lowerPrice: 2700, upperPrice: 3300 },
  margin: { token: stable, amount: 1000_000000n },
  leverage: 3,
  account: ACCOUNT,
};
const fails = (code: string) => (error: unknown) => error instanceof TriptychError && error.code === code;
/** `createTriptychClient` for Core over the same fixtures: every DEX's contracts answer alike */
const coreClient = (over: Parameters<typeof mock>[0] = {}, account?: Address) =>
  createTriptychClient({
    publicClient: mock(over).client.publicClient,
    deployments: getDeployments(robinhood.id),
    wallet: account && wallet(account),
  });

test("openPosition builds the plan the flows build for the same inputs", async () => {
  const open = await openPosition(mock().client, args);
  const tickLower = nearestUsableTick(priceToTick(2700, 18, 6), 60);
  const tickUpper = nearestUsableTick(priceToTick(3300, 18, 6), 60);
  const direct = buildOpenPlan(
    {
      pair: { token0: weth, token1: stable },
      pool: { fee: 3000, tickSpacing: 60 },
      pairView: pairView as never,
      decimals0: 18,
      decimals1: 6,
      tickLower,
      tickUpper,
      margin0: 0n,
      margin1: 1000_000000n,
      leverageWad: 3n * WAD,
      borrow: "pair",
      swap: true,
      borrowFeeWad,
      markets: markets as never,
      poolSqrtPriceX96,
    },
    {
      slippageBps: 50n,
      native: weth,
      swapFeeWad: 3000n * 10n ** 12n,
      route: (a, b) => encodeV3Route([a, b], [3000]),
      poolSqrtPriceX96,
    },
  );
  assert.deepEqual(open.plan.encode(), direct.plan.encode());
  assert.equal(open.value, 0n);
  assert.deepEqual(open.preview.range, {
    tickLower,
    tickUpper,
    lowerPrice: open.preview.range.lowerPrice,
    upperPrice: open.preview.range.upperPrice,
    quote: stable,
  });
  assert.ok(Math.abs(open.preview.range.lowerPrice - 2700) < 10 && Math.abs(open.preview.range.upperPrice - 3300) < 10);
  assert.ok(open.preview.allowed && open.preview.inRange);
  assert.deepEqual(open.warnings, []);
});

test("the preview's liquidation prices bracket the pool price, in the range's quote", async () => {
  const { liquidation, poolPrice } = (await openPosition(mock().client, args)).preview;
  assert.ok(liquidation?.lowerPrice && liquidation.upperPrice);
  assert.ok(liquidation.lowerPrice < poolPrice && poolPrice < liquidation.upperPrice);
});

test("a range quoted in token0 is the same range inverted", async () => {
  const usual = await openPosition(mock().client, args);
  const inverted = await openPosition(mock().client, {
    ...args,
    range: { lowerPrice: 1 / 3300, upperPrice: 1 / 2700, quote: weth },
  });
  assert.deepEqual(inverted.plan.encode(), usual.plan.encode());
  assert.equal(inverted.preview.range.quote, weth);
  assert.ok(Math.abs(inverted.preview.poolPrice - 1 / usual.preview.poolPrice) < 1e-9);
});

test("ticks are accepted as they are, and must sit on the pool's spacing", async () => {
  const open = await openPosition(mock().client, { ...args, range: { tickLower: -197400, tickUpper: -195360 } });
  assert.deepEqual([open.preview.range.tickLower, open.preview.range.tickUpper], [-197400, -195360]);
  await assert.rejects(
    openPosition(mock().client, { ...args, range: { tickLower: -197401, tickUpper: -195360 } }),
    fails("INVALID_RANGE"),
  );
});

test("bad inputs fail with their code before anything is built", async () => {
  await assert.rejects(
    openPosition(mock().client, { ...args, margin: { token: stable, amount: 0n } }),
    fails("INVALID_INPUT"),
  );
  await assert.rejects(openPosition(mock().client, { ...args, leverage: 0.5 }), fails("INVALID_INPUT"));
  await assert.rejects(
    openPosition(mock().client, { ...args, margin: { token: POOL, amount: 1n } }),
    fails("INVALID_INPUT"),
  );
  await assert.rejects(
    openPosition(mock().client, { ...args, range: { lowerPrice: 3300, upperPrice: 2700 } }),
    fails("INVALID_RANGE"),
  );
  await assert.rejects(
    openPosition(mock().client, { ...args, range: { lowerPrice: 3000, upperPrice: 3000.5 } }),
    fails("INVALID_RANGE"),
  );
  await assert.rejects(openPosition(mock({ pair: { enabled: false } }).client, args), fails("PAIR_NOT_LISTED"));
});

test("approvals list only what the router cannot pull yet", async () => {
  const none = await openPosition(mock({ allowance: 1000_000000n }).client, args);
  assert.deepEqual(none.approvals, []);
  const one = await openPosition(mock().client, args);
  assert.deepEqual(
    one.approvals.map(({ token, amount, allowance }) => ({ token, amount, allowance })),
    [{ token: stable, amount: 1000_000000n, allowance: 0n }],
  );
  const unknown = await openPosition(mock({ allowance: 1000_000000n }).client, { ...args, account: undefined });
  assert.equal(unknown.approvals.length, 1);
  assert.equal(unknown.approvals[0]!.allowance, undefined);
});

test("WETH margin is sent as ETH unless payNative is false", async () => {
  const eth = await openPosition(mock().client, { ...args, margin: { token: weth, amount: WAD } });
  assert.equal(eth.value, WAD);
  assert.deepEqual(eth.approvals, []);
  const erc20 = await openPosition(mock().client, { ...args, margin: { token: weth, amount: WAD }, payNative: false });
  assert.equal(erc20.value, 0n);
  assert.equal(erc20.approvals[0]!.token, weth);
});

test("warnings name what is wrong without blocking the plan", async () => {
  const risky = await openPosition(mock().client, { ...args, leverage: 40 });
  assert.ok(risky.warnings.some((w) => w.code === "WOULD_REVERT" || w.code === "ABOVE_SAFE_LEVERAGE"));
  const away = await openPosition(mock().client, { ...args, range: { lowerPrice: 4000, upperPrice: 5000 } });
  assert.ok(away.warnings.some((w) => w.code === "OUT_OF_RANGE"));
  const large = await openPosition(mock().client, { ...args, margin: { token: stable, amount: 5_000_000_000000n } });
  assert.ok(large.warnings.some((w) => w.code === "LOW_MARKET_CASH"));
});

test("send executes the plan for the account, and refuses any other wallet", async () => {
  const { client, sent } = mock();
  const open = await openPosition(client, args);
  assert.equal(await open.send(wallet(ACCOUNT)), "0xsent");
  await assert.rejects(open.send(wallet(POOL)), fails("ACCOUNT_MISMATCH"));
  const wrongChain = { ...wallet(ACCOUNT), chain: { id: 1 } } as unknown as TriptychWallet;
  await assert.rejects(open.send(wrongChain), fails("INVALID_INPUT"));
  await assert.rejects(open.approvals[0]!.send(wrongChain), fails("INVALID_INPUT"));
  assert.deepEqual(sent, [
    { plan: open.plan.encode().actions, options: { nativeOut: true, authorize: "positions", value: 0n } },
  ]);
});

test("execute sends the missing approvals, each waited for, then the action, and returns its receipt", async () => {
  const { client, sent } = mock();
  const order: string[] = [];
  client.waitFor = async (hash) => {
    order.push(hash);
    return { transactionHash: hash } as TransactionReceipt;
  };
  const open = await openPosition(client, args);
  assert.equal(open.approvals.length, 1);
  const receipt = await open.execute(wallet(ACCOUNT));
  assert.equal(receipt.transactionHash, "0xsent");
  assert.deepEqual(order, ["0xdirect", "0xsent"]);
  assert.equal(sent.length, 1);
  // Another wallet can't approve for the account
  await assert.rejects(open.execute(wallet(POOL)), fails("ACCOUNT_MISMATCH"));
  // A smart account's send carries the approvals in its batch
  order.length = 0;
  await open.execute({ ...wallet(ACCOUNT), account: { address: ACCOUNT, type: "smart" } } as unknown as TriptychWallet);
  assert.deepEqual(order, ["0xsent"]);
});

test("a client made with a wallet sends with it; without one, send asks for it", async () => {
  const open = await openPosition(mock().client, args);
  await assert.rejects(open.send(), fails("INVALID_INPUT"));
  await assert.rejects(open.approvals[0]!.send(), fails("INVALID_INPUT"));
  const { client } = mock();
  client.wallet = () => wallet(ACCOUNT);
  const mine = await openPosition(client, args);
  assert.equal(await mine.send(), "0xsent");
  assert.equal(await mine.approvals[0]!.send(), "0xdirect");
});

test("createTriptychClient takes the account from its wallet, and refuses an owner's intent with neither", async () => {
  const triptych = coreClient({ fees: [7n, 9n], held: false }, ACCOUNT);
  const fees = await triptych.collectLeftoverFees({ id: 42n });
  assert.equal(await fees.send(), "0xdirect");
  const bare = coreClient({ fees: [7n, 9n], held: false });
  await assert.rejects(bare.collectLeftoverFees({ id: 42n }), fails("INVALID_INPUT"));
});

test("createTriptychClient is one client for a set: Core by default, its DEXes in the order they were added", () => {
  const triptych = coreClient();
  assert.deepEqual(triptych.set, { key: "core", name: "Core", isolated: false });
  assert.deepEqual(
    triptych.deployments.map((d) => d.key),
    ["uniswap-v3", "uniswap-v4", "fables"],
  );
  assert.equal(triptych.external.weth, weth);
  assert.equal(triptych.dex("fables").deployment.key, "fables");
  assert.throws(() => triptych.dex("unknown"), fails("INVALID_INPUT"));

  const { publicClient } = mock().client;
  const solo = { ...deployment, set: "Solo", setKey: "solo", isolated: true };
  const isolated = createTriptychClient({ publicClient, deployments: [solo], set: "solo" });
  assert.deepEqual(isolated.set, { key: "solo", name: "Solo", isolated: true });
  assert.throws(() => createTriptychClient({ publicClient, deployments: [solo] }), fails("INVALID_INPUT"));
  // No chain on the public client and no deployments: nothing says where to look
  assert.throws(() => createTriptychClient({ publicClient }), fails("INVALID_INPUT"));
});

test("an open goes to the DEX its pool names, and a Fables pool opened unstaked to Uniswap v4", async () => {
  const triptych = coreClient();
  const routerOf = (key: string) => getDeployment(robinhood.id, key)!.contracts.router;
  const sentTo = async (prepared: { calls: () => Promise<readonly { to: Address }[]> }) =>
    (await prepared.calls()).at(-1)!.to;
  const { pool: _, ...open } = args;

  const v3 = await triptych.openPosition({ ...open, pool: { dex: "uniswap-v3", fee: 3000 } });
  assert.deepEqual(v3.plan.encode(), (await openPosition(mock().client, args)).plan.encode());
  assert.equal(await sentTo(v3), routerOf("uniswap-v3"));

  const v4 = await triptych.openPosition({ ...open, pool: { dex: "uniswap-v4", fee: 3000, tickSpacing: 60 } });
  assert.equal(await sentTo(v4), routerOf("uniswap-v4"));

  const fablesPool = { dex: "fables", hooks: POOL, tickSpacing: 60 } as const;
  const staked = await triptych.openPosition({ ...open, pool: fablesPool });
  assert.equal(await sentTo(staked), routerOf("fables"));
  const unstaked = await triptych.openPosition({ ...open, pool: fablesPool, stake: false });
  assert.equal(await sentTo(unstaked), routerOf("uniswap-v4"));
});

test("a call on a position goes to the DEX in its id's top byte, and positions read across DEXes keep their order", async () => {
  const triptych = coreClient();
  const onV4 = (1n << 248n) | 7n;
  assert.equal((await triptych.dexOfPosition(7n)).deployment.key, "uniswap-v3");
  assert.equal((await triptych.dexOfPosition(onV4)).deployment.key, "uniswap-v4");
  await assert.rejects(triptych.dexOfPosition((9n << 248n) | 1n), fails("INVALID_INPUT"));

  const ids = [onV4, 7n, (2n << 248n) | 2n];
  assert.deepEqual(
    (await triptych.positions(ACCOUNT, ids)).map((p) => p.id),
    ids,
  );
  const { priced, unpriced } = await triptych.positionsOrUnpriced(ACCOUNT, ids);
  assert.equal(priced.length, 3);
  assert.equal(unpriced.length, 0);
  assert.equal((await triptych.position(ACCOUNT, 7n)).id, 7n);

  const close = await triptych.closePosition({ account: ACCOUNT, id: 7n });
  assert.deepEqual(
    close.plan.encode(),
    (await closePosition(mock().client, { account: ACCOUNT, id: 7n })).plan.encode(),
  );
});

test("the account sends the native ETH of its own intent", async () => {
  const { client, sent } = mock();
  const open = await openPosition(client, { ...args, margin: { token: weth, amount: 10n ** 18n } });
  assert.ok(open.value > 0n);
  assert.equal(await open.send(wallet(ACCOUNT)), "0xsent");
  assert.deepEqual(sent[0]!.options, { nativeOut: true, authorize: "positions", value: open.value });
});

test("a direct intent is the account's own call: another wallet is refused", async () => {
  const { client, sent, direct } = mock();
  const withdrawn = await withdraw(client, { account: ACCOUNT, asset: stable, amount: 100_000000n });
  await assert.rejects(withdrawn.send(wallet(POOL)), fails("ACCOUNT_MISMATCH"));
  assert.deepEqual([direct, sent], [[], []], "nothing sent");
});

test("calls lists the Permit2 approval, the operator call, the router's allowance and the action, for a sender that batches", async () => {
  const { contracts } = deployment;
  const { permit2 } = deployment.external;
  const targets = async (over: Parameters<typeof mock>[0]) =>
    (await (await openPosition(mock(over).client, args)).calls()).map((call) => call.to);
  assert.deepEqual(await targets({}), [stable, contracts.positionManager, permit2, contracts.router]);
  assert.deepEqual(await targets({ allowance: 10n ** 30n, operator: true }), [contracts.router]);

  const open = await openPosition(mock().client, args);
  const [approve, operator, allowance, execute] = await open.calls();
  assert.deepEqual(approve, open.approvals[0]!.call);
  assert.equal(open.approvals[0]!.spender, permit2);
  // Permit2 is approved for everything, once; the router's own allowance is exactly what the plan pulls
  assert.deepEqual(decodeFunctionData({ abi: erc20Abi, data: approve!.data }).args, [permit2, maxUint256]);
  const allowed = decodeFunctionData({
    abi: parseAbi(["function approve(address token, address spender, uint160 amount, uint48 expiration)"]),
    data: allowance!.data,
  }).args;
  assert.deepEqual(allowed.slice(0, 3), [stable, contracts.router, open.approvals[0]!.amount]);
  assert.equal(operator!.data.slice(0, 10), toFunctionSelector("function setOperator(address,bool)"));
  const sent = decodeFunctionData({ abi: triptychRouterAbi, data: execute!.data });
  assert.deepEqual([sent.functionName, sent.args[0], execute!.value], ["execute", open.plan.encode().actions, 0n]);

  const eth = await supply(mock().client, { asset: weth, amount: WAD, account: ACCOUNT });
  assert.deepEqual(
    (await eth.calls()).map((call) => [call.to, call.value]),
    [[contracts.router, WAD]],
  );
  const all = await withdraw(mock().client, { account: ACCOUNT, asset: stable, amount: "all" });
  assert.deepEqual(
    (await all.calls()).map((call) => call.to),
    [contracts.marketManager],
  );
  await assert.rejects(
    (await openPosition(mock().client, { ...args, account: undefined })).calls(),
    fails("INVALID_INPUT"),
  );
});

test("a smart account's execute is one batch: Permit2 approved, the operator call, the router's exact allowance, the plan", async () => {
  const { contracts } = deployment;
  const batches: { to: Address }[][] = [];
  const smart = {
    account: { address: ACCOUNT, type: "smart" },
    chain: robinhood,
    sendTransaction: async ({ calls }: { calls: { to: Address }[] }) => {
      batches.push(calls);
      return "0xbatch";
    },
  } as unknown as TriptychWallet;
  const client = createBaseClient({ publicClient: mock().client.publicClient, deployment });
  const plan = new RouterPlan().pull(stable, 40n).pull(stable, 2n).supply(stable, ALL);
  assert.deepEqual(plan.pulls, [{ token: stable, amount: 42n }]);
  // An exact open takes its margin without a pull step: counted all the same
  assert.deepEqual(new RouterPlan().openExact("0x", [weth, stable], 0n, 7n, 1n, 1n).pulls, [
    { token: stable, amount: 7n },
  ]);
  assert.equal(await client.execute(smart, plan, { authorize: "positions" }), "0xbatch");
  assert.deepEqual(
    batches[0]!.map((call) => call.to),
    [stable, contracts.positionManager, deployment.external.permit2, contracts.router],
  );
});

test("closePosition builds the flows' close plan and previews the payout", async () => {
  const { client, sent } = mock();
  const close = await closePosition(client, { account: ACCOUNT, id: 7n });
  const direct = buildClosePlan(position as never, poolValuedMarkets(markets as never, position as never), {
    slippageBps: 50n,
    swapFeeWad: 3000n * 10n ** 12n,
    route: (a, b) => encodeV3Route([a, b], [3000]),
  });
  assert.deepEqual(close.plan.encode(), direct.encode());
  assert.deepEqual(close.preview.debts, [{ asset: stable, assets: 2000_000000n }]);
  assert.ok(
    close.preview.receive0 > 0n &&
      close.preview.receive1 > 0n &&
      close.preview.receive1 < close.preview.redeem1 + close.preview.fees1,
  );
  await close.send(wallet(ACCOUNT));
  assert.deepEqual(sent[0]!.options, { nativeOut: true, authorize: "positions", value: 0n });
  await assert.rejects(
    closePosition(mock({ held: false }).client, { account: ACCOUNT, id: 7n }),
    fails("POSITION_NOT_FOUND"),
  );
});

test("errors serialize to plain data", () => {
  const error = new TriptychError("POOL_NOT_FOUND", "no pool", { fee: 3000 });
  assert.deepEqual(JSON.parse(JSON.stringify(error)), {
    name: "TriptychError",
    code: "POOL_NOT_FOUND",
    message: "no pool",
    details: { fee: 3000 },
  });
});

test("batched turns Multicall3 on where the chain has it, and concurrent reads share one request", async () => {
  const requests: string[] = [];
  const transport = custom({
    request: async ({ method }: { method: string }) => {
      requests.push(method);
      return method === "eth_chainId" ? "0x1237" : "0x";
    },
  });
  const plain = createPublicClient({ chain: robinhood, transport }) as PublicClient;
  const client = batched(plain);
  assert.notEqual(client, plain);
  assert.equal(batched(client), client);
  assert.equal(batched(createPublicClient({ transport }) as PublicClient).batch?.multicall, undefined);
  const read = () =>
    client
      .readContract({
        address: POOL,
        abi: [{ type: "function", name: "x", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] }],
        functionName: "x",
      })
      .catch(() => undefined);
  await Promise.all([read(), read(), read()]);
  assert.equal(requests.filter((m) => m === "eth_call").length, 1);
});

const edits = { account: ACCOUNT, id: 7n };
const actions = (p: { plan: { encode(): { actions: string } } }) => p.plan.encode().actions;

test("an intent's swaps take the best quoted pool, and their minimum comes from the quote", async () => {
  const plain = await openPosition(mock().client, args);
  const quoted = await openPosition(mock({ quotes: true }).client, args);
  assert.equal(actions(quoted), actions(plain));
  const route500 = encodeV3Route([stable, weth], [500]).slice(2);
  assert.ok(quoted.plan.encode().params.some((p) => p.includes(route500)));
  assert.ok(!plain.plan.encode().params.some((p) => p.includes(route500)));
  const own = await openPosition(mock({ quotes: true }).client, { ...args, quoteSwap: async () => null });
  assert.deepEqual(own.plan.encode(), plain.plan.encode());
});

test("a balance too small is a warning, not an error", async () => {
  const open = await openPosition(mock({ balance: 5n }).client, args);
  assert.deepEqual(
    open.warnings.map((w) => w.code),
    ["INSUFFICIENT_BALANCE"],
  );
});

test("addMargin lowers leverage and pulls what it adds", async () => {
  const add = await addMargin(mock().client, { ...edits, margin: { token: stable, amount: 500_000000n } });
  assert.ok(add.preview.after.leverage < add.preview.before.leverage);
  assert.ok(add.preview.after.liquidity > add.preview.before.liquidity);
  assert.equal(add.preview.after.debt1, 2000_000000n);
  assert.deepEqual(
    add.approvals.map((a) => a.amount),
    [500_000000n],
  );
  assert.equal(actions(add), "0x000402");
  await assert.rejects(
    addMargin(mock().client, { ...edits, margin: { token: stable, amount: 0n } }),
    fails("INVALID_INPUT"),
  );
  await assert.rejects(
    addMargin(mock({ held: false }).client, { ...edits, margin: { token: stable, amount: 1n } }),
    fails("POSITION_NOT_FOUND"),
  );
});

test("removeMargin raises leverage, previews the payout and its ceiling", async () => {
  const remove = await removeMargin(mock().client, { ...edits, fraction: 0.25 });
  assert.ok(remove.preview.after.leverage > remove.preview.before.leverage);
  assert.ok(remove.preview.receive0 > 0n && remove.preview.receive1 > 0n);
  assert.ok(remove.preview.maxFraction > 0.25 && remove.preview.maxFraction < 1);
  assert.equal(actions(remove), "0x06");
  const tooMuch = await removeMargin(mock().client, { ...edits, fraction: 0.95 });
  assert.ok(tooMuch.warnings.some((w) => w.code === "WOULD_REVERT" || w.code === "ABOVE_SAFE_LEVERAGE"));
  await assert.rejects(removeMargin(mock().client, { ...edits, fraction: 1.5 }), fails("INVALID_INPUT"));
});

test("an edit counts a debt outside the pair at its own price and σ", async () => {
  const other: Address = "0x5555555555555555555555555555555555555555";
  // 0.1 of a third token at $3,000: $300 owed outside the pair
  const owing = mock({
    markets: [...markets, market(other, 18, 3000n * WAD, 10n ** 15n)],
    position: {
      debts: [...position.debts, { asset: other, assets: WAD / 10n, valueUsdWad: 300n * WAD, borrowAprWad: 0n }],
    },
  });
  const [plain, withOther] = await Promise.all([
    removeMargin(mock().client, { ...edits, fraction: 0.25 }),
    removeMargin(owing.client, { ...edits, fraction: 0.25 }),
  ]);
  assert.ok(withOther.preview.before.debtUsdWad > plain.preview.before.debtUsdWad + 299n * WAD);
  assert.ok(withOther.preview.before.healthWad < plain.preview.before.healthWad);
  assert.ok(withOther.preview.maxFraction < plain.preview.maxFraction);
});

test("repay pays a debt off with a small buffer, and never more than the debt asks", async () => {
  const all = await repay(mock().client, { ...edits, repay: "all" });
  assert.equal(all.preview.after.debt1, 0n);
  assert.equal(all.preview.pay0, 0n);
  assert.ok(all.preview.pay1 > 2000_000000n && all.preview.pay1 < 2003_000000n);
  assert.equal(actions(all), "0x0005");
  const part = await repay(mock().client, { ...edits, repay: { token: stable, amount: 500_000000n } });
  assert.equal(part.preview.pay1, 500_000000n);
  assert.equal(part.preview.after.debt1, 1500_000000n);
  await assert.rejects(repay(mock().client, { ...edits, repay: { token: weth, amount: 1n } }), fails("NOTHING_TO_DO"));
});

test("setLeverage borrows up and repays down, to the target", async () => {
  const up = await setLeverage(mock().client, { ...edits, leverage: 3 });
  assert.ok(Math.abs(up.preview.after.leverage - 3) < 0.01);
  assert.ok(up.preview.borrow0 > 0n && up.preview.borrow1 > 0n && up.preview.redeemWad === 0n);
  assert.ok(up.preview.maxLeverage > 3);
  const down = await setLeverage(mock().client, { ...edits, leverage: 1.2 });
  assert.ok(Math.abs(down.preview.after.leverage - 1.2) < 0.01);
  assert.ok(down.preview.redeemWad > 0n && down.preview.repay1 > 0n);
  const now = up.preview.before.leverage;
  await assert.rejects(setLeverage(mock().client, { ...edits, leverage: now }), fails("NOTHING_TO_DO"));
});

test("setLeverage selects the supported repayment and only adds a requested final check", async () => {
  const { client } = mock();
  const next = { ...client, deployment: { ...client.deployment, repayAtLeast: true, checkPosition: true } };
  const args = { ...edits, leverage: 1.2 };
  assert.match((await setLeverage(client, args)).plan.encode().actions, /0505$/);
  assert.match((await setLeverage(next, args)).plan.encode().actions, /16$/);
  const checked = await setLeverage(next, { ...args, checkPosition: true });
  assert.match(checked.plan.encode().actions, /1615$/);
  assert.throws(() => checked.plan.repay(7n, stable, ALL), /must be last/);
  assert.throws(() => checked.plan.pull(stable, 1n), /must be last/);
  assert.deepEqual(checked.plan.pulls, []);
  await assert.rejects(setLeverage(client, { ...args, checkPosition: true }), fails("INVALID_INPUT"));
  await assert.rejects(setLeverage(next, { ...args, leverage: 3, checkPosition: true }), fails("INVALID_INPUT"));
  await assert.rejects(setLeverage(mock({ position: { units: 1n } }).client, args), fails("NOTHING_TO_DO"));
});

test("setLeverage with swap false repays each debt with its own token only", async () => {
  // In range the position holds WETH and owes none: nothing can be repaid without a swap
  await assert.rejects(setLeverage(mock().client, { ...edits, leverage: 1, swap: false }), fails("NOTHING_TO_DO"));

  // WETH at $3,400, above the range: the position is all USDG
  const price = 3400n * WAD;
  const above = BigInt(sqrtPriceX96FromUsd(price.toString(), WAD.toString(), 18, 6));
  const pair = { price0Wad: price, oracleSqrtPriceX96: above };
  const out = { poolSqrtPriceX96: above };

  // Owing USDG only: the whole debt is repaid from the position, by a redeem and a repay
  const paid = await setLeverage(mock({ pair, position: out }).client, { ...edits, leverage: 1, swap: false });
  assert.equal(paid.preview.after.debt1, 0n);
  assert.equal(paid.preview.after.leverage, 1);
  assert.equal(paid.preview.repay1, 2000_000000n);
  assert.deepEqual(paid.warnings, []);
  const withSwap = await setLeverage(mock({ pair, position: out }).client, { ...edits, leverage: 1 });
  assert.equal(actions(paid), actions(withSwap), "a debt in the token held needs no swap either way");

  // Owing WETH too: the USDG debt is repaid, the WETH debt stays, and the plan has no swap where the default has one
  const both = {
    ...out,
    debts: [
      { asset: stable, assets: 1000_000000n, valueUsdWad: 1000n * WAD, borrowAprWad: 0n },
      { asset: weth, assets: WAD / 4n, valueUsdWad: 850n * WAD, borrowAprWad: 0n },
    ],
  };
  const kept = await setLeverage(mock({ pair, position: both }).client, { ...edits, leverage: 1, swap: false });
  assert.equal(kept.preview.after.debt1, 0n);
  assert.equal(kept.preview.after.debt0, WAD / 4n);
  assert.equal(kept.preview.repay0, 0n);
  assert.ok(kept.preview.after.leverage > 1);
  assert.deepEqual(
    kept.warnings.map((w) => w.code),
    ["TARGET_NOT_REACHED"],
  );
  assert.equal(actions(kept), actions(paid));
  const swapped = await setLeverage(mock({ pair, position: both }).client, { ...edits, leverage: 1 });
  assert.ok(actions(swapped).length > actions(kept).length, "the default buys the WETH it repays");
  assert.equal(swapped.preview.after.debt0, 0n);

  // Raising ignores it
  const up = await setLeverage(mock({ pair, position: out }).client, { ...edits, leverage: 3, swap: false });
  assert.ok(up.preview.borrow0 > 0n || up.preview.borrow1 > 0n);
});

test("switchDebt moves a debt into the pair's other token, whole or in part", async () => {
  // The whole 2,000 USDG debt: borrow WETH, buy the debt to the unit, repay it, repay what is left of the borrow
  const whole = await switchDebt(mock().client, { ...edits, from: stable });
  assert.equal(actions(whole), "0x030c0505");
  assert.deepEqual([whole.preview.from, whole.preview.to], [stable, weth]);
  assert.equal(whole.preview.repay, 2000_000000n);
  assert.equal(whole.preview.after.debt1, 0n);
  // 2,000 USDG is 2/3 WETH at $3,000; the pool's 0.3% on top
  const fair = (2n * WAD) / 3n;
  assert.ok(whole.preview.cost > fair && whole.preview.cost < (fair * 1004n) / 1000n);
  assert.ok(whole.preview.borrow > whole.preview.cost && whole.preview.borrow < (fair * 102n) / 100n);
  assert.equal(whole.preview.borrowFee, (whole.preview.borrow + 999n) / 1000n);
  assert.equal(whole.preview.after.debt0, whole.preview.cost + whole.preview.borrowFee);
  assert.equal(whole.preview.after.liquidity, whole.preview.before.liquidity);
  assert.deepEqual(whole.warnings, []);

  // Part of it: borrow what is sold, sell it all, repay
  const part = await switchDebt(mock().client, { ...edits, from: stable, amount: 500_000000n });
  assert.equal(actions(part), "0x030405");
  assert.equal(part.preview.after.debt1, 1500_000000n);
  assert.equal(part.preview.borrow, part.preview.cost);
  const over = await switchDebt(mock().client, { ...edits, from: stable, amount: 9000_000000n });
  assert.deepEqual(over.plan.encode(), whole.plan.encode());

  // A quoted swap takes its route and its minimum from the quote
  const quoted = await switchDebt(mock({ quotes: true }).client, { ...edits, from: stable, amount: 500_000000n });
  assert.equal(actions(quoted), actions(part));
  assert.notDeepEqual(quoted.plan.encode().params, part.plan.encode().params);
});

test("switchDebt refuses what it cannot do, and warns when the market cannot lend it", async () => {
  await assert.rejects(switchDebt(mock().client, { ...edits, from: weth }), fails("NOTHING_TO_DO"));
  await assert.rejects(switchDebt(mock().client, { ...edits, from: stable, amount: 0n }), fails("INVALID_INPUT"));
  const other: Address = "0x5555555555555555555555555555555555555555";
  await assert.rejects(switchDebt(mock().client, { ...edits, from: other }), fails("INVALID_INPUT"));
  // Owing a token outside the pair too, WETH would be a third debt
  const owing = mock({
    markets: [...markets, market(other, 18, 3000n * WAD, 10n ** 15n)],
    position: {
      debts: [...position.debts, { asset: other, assets: WAD / 10n, valueUsdWad: 300n * WAD, borrowAprWad: 0n }],
    },
  });
  await assert.rejects(switchDebt(owing.client, { ...edits, from: stable }), fails("INVALID_INPUT"));
});

test("collectFees and compound act on the fees owed", async () => {
  const fees = await collectFees(mock().client, edits);
  assert.deepEqual([fees.preview.fees0, fees.preview.fees1, actions(fees)], [10n ** 15n, 3_000000n, "0x07"]);
  const compounded = await compound(mock().client, edits);
  assert.ok(compounded.preview.after!.liquidity > compounded.preview.before!.liquidity);
  assert.equal(actions(compounded), "0x08");
  await assert.rejects(
    collectFees(mock({ position: { feesOwed0: 0n, feesOwed1: 0n } }).client, edits),
    fails("NOTHING_TO_DO"),
  );
});

test("liquidate repays the largest debt and warns when the position is healthy", async () => {
  const healthy = await liquidate(mock().client, { borrower: ACCOUNT, id: 7n });
  assert.deepEqual(
    healthy.warnings.map((w) => w.code),
    ["WOULD_REVERT"],
  );
  const unhealthy = await liquidate(mock({ position: { healthWad: WAD / 2n } }).client, { borrower: ACCOUNT, id: 7n });
  assert.deepEqual(unhealthy.warnings, []);
  assert.deepEqual(
    [unhealthy.preview.repayAsset, unhealthy.preview.repayAssets, actions(unhealthy)],
    [stable, 2000_000000n, "0x0b0604"],
  );
  // The seized units' share of the fees owed goes with them
  const share = seizedShareWad(position, 2000n * WAD, position.penaltyWad);
  assert.ok(share > 0n && share < WAD);
  assert.deepEqual(
    [unhealthy.preview.fees0, unhealthy.preview.fees1],
    [(10n ** 15n * share) / WAD, (3_000000n * share) / WAD],
  );
  await assert.rejects(liquidate(mock().client, { borrower: ACCOUNT, id: 7n, repay: weth }), fails("NOTHING_TO_DO"));
});

test("supply pulls a token or sends ETH; withdraw goes direct, or through the router for ETH", async () => {
  const usd = await supply(mock().client, { asset: stable, amount: 100_000000n, account: ACCOUNT });
  assert.deepEqual([usd.preview.shares, usd.value, usd.approvals.length, actions(usd)], [90_000000n, 0n, 1, "0x0009"]);
  const eth = await supply(mock().client, { asset: weth, amount: WAD, account: ACCOUNT });
  assert.deepEqual([eth.value, eth.approvals.length, actions(eth)], [WAD, 0, "0x09"]);
  await assert.rejects(supply(mock().client, { asset: POOL, amount: 1n }), fails("INVALID_INPUT"));

  const { client, direct } = mock();
  const all = await withdraw(client, { account: ACCOUNT, asset: stable, amount: "all" });
  assert.deepEqual(
    [all.preview.amount, all.preview.shares, all.preview.remaining, all.plan],
    [1000_000000n, 900_000000n, 0n, undefined],
  );
  assert.deepEqual(
    all.warnings.map((w) => w.code),
    ["LOW_MARKET_CASH"],
  );
  assert.equal(await all.send(wallet(ACCOUNT)), "0xdirect");
  assert.deepEqual(direct, ["redeem"]); // the market manager's function
  const part = await withdraw(client, { account: ACCOUNT, asset: stable, amount: 100_000000n });
  assert.deepEqual([part.preview.shares, part.warnings.length], [90_000000n, 0]);
  await assert.rejects(withdraw(client, { account: ACCOUNT, asset: weth, amount: "all" }), fails("NOTHING_TO_DO"));
});

test("every intent is a tool, and a tool call's JSON prepares the same thing as the typed call", async () => {
  assert.deepEqual(
    intentTools.map((t) => t.name),
    [
      "openPosition",
      "closePosition",
      "addMargin",
      "removeMargin",
      "repay",
      "setLeverage",
      "switchDebt",
      "collectFees",
      "compound",
      "claimRewards",
      "collectLeftoverFees",
      "liquidate",
      "supply",
      "withdraw",
    ],
  );
  for (const t of intentTools)
    assert.ok(
      t.description.length > 20 && t.inputSchema.type === "object" && t.inputSchema.additionalProperties === false,
      t.name,
    );

  const typed = await openPosition(mock().client, args);
  const json = JSON.parse(JSON.stringify(args, (_, v) => (typeof v === "bigint" ? v.toString() : v)));
  const called = await prepareIntent(coreClient(), "openPosition", {
    ...json,
    pool: { dex: "uniswap-v3", fee: 3000 },
    margin: [json.margin].flat(),
  });
  assert.deepEqual(called.plan!.encode(), typed.plan.encode());

  const out = preparedToJson(called);
  assert.deepEqual(JSON.parse(JSON.stringify(out)), out);
  assert.equal((out.preview as { liquidity: string }).liquidity, typed.preview.liquidity.toString());
  assert.equal(out.actions, typed.plan.encode().actions);

  const all = await prepareIntent(coreClient(), "repay", { account: ACCOUNT, id: "7", repay: "all" });
  assert.equal((all.preview as { after: { debt1: bigint } }).after.debt1, 0n);
  const some = await prepareIntent(coreClient(), "repay", {
    account: ACCOUNT,
    id: 7,
    repay: [{ token: stable, amount: "500000000" }],
  });
  assert.equal((some.preview as { pay1: bigint }).pay1, 500_000000n);
});

test("a tool call that is malformed says where", async () => {
  const at = (path: string) => (e: unknown) => fails("INVALID_INPUT")(e) && (e as TriptychError).details.path === path;
  const openTool = intentTools.find((t) => t.name === "openPosition")!;
  assert.equal(openTool.inputSchema.properties?.slippageBps?.maximum, 2000);

  await assert.rejects(prepareIntent(coreClient(), "mintMoney", {}), fails("INVALID_INPUT"));
  const open = { pair: { token0: stable, token1: weth }, range: { lowerPrice: 2700, upperPrice: 3300 }, margin: [] };
  await assert.rejects(
    prepareIntent(coreClient(), "openPosition", { ...open, pool: { fee: 3000 } }),
    at("openPosition.pool.dex"),
  );
  await assert.rejects(
    prepareIntent(coreClient(), "openPosition", { ...open, pool: { dex: "sushi", fee: 3000 } }),
    at("openPosition.pool.dex"),
  );
  await assert.rejects(prepareIntent(coreClient(), "closePosition", { account: ACCOUNT }), at("closePosition.id"));
  await assert.rejects(
    prepareIntent(coreClient(), "closePosition", { account: ACCOUNT, id: "7.5" }),
    at("closePosition.id"),
  );
  await assert.rejects(
    prepareIntent(coreClient(), "closePosition", { account: "not-an-address", id: "7" }),
    (e: unknown) =>
      at("closePosition.account")(e) &&
      (e as TriptychError).message.includes("0x address") &&
      (e as TriptychError).details.pattern === "^0x[0-9a-fA-F]{40}$",
  );
  await assert.rejects(
    prepareIntent(coreClient(), "closePosition", { account: ACCOUNT, id: "7", receiveNative: "false" }),
    at("closePosition.receiveNative"),
  );
  await assert.rejects(
    prepareIntent(coreClient(), "closePosition", { account: ACCOUNT, id: "7", slippageBps: 2001 }),
    at("closePosition.slippageBps"),
  );
  await assert.rejects(
    prepareIntent(coreClient(), "closePosition", { account: ACCOUNT, id: "7", extra: true }),
    at("closePosition.extra"),
  );
  await assert.rejects(
    prepareIntent(coreClient(), "removeMargin", { account: ACCOUNT, id: "7", fraction: 0 }),
    at("removeMargin.fraction"),
  );
  await assert.rejects(
    prepareIntent(coreClient(), "removeMargin", { account: ACCOUNT, id: "7", fraction: 1.5 }),
    at("removeMargin.fraction"),
  );
  await assert.rejects(
    prepareIntent(coreClient(), "setLeverage", { account: ACCOUNT, id: "7", leverage: 0.5 }),
    at("setLeverage.leverage"),
  );
  await assert.rejects(
    prepareIntent(coreClient(), "setLeverage", { account: ACCOUNT, id: "7", leverage: 2, borrow: "other" }),
    at("setLeverage.borrow"),
  );
  await assert.rejects(
    prepareIntent(coreClient(), "repay", { account: ACCOUNT, id: "7", repay: "some" }),
    at("repay.repay"),
  );
});

test("an account liquidated out of a position still collects the fees it earned before, with one adapter call", async () => {
  const { client, direct } = mock({ held: false, fees: [7n, 9n] });
  assert.deepEqual(await leftover(client, ACCOUNT, 42n), {
    id: 42n,
    token0: weth,
    token1: stable,
    fees0: 7n,
    fees1: 9n,
    rewards: 0n,
    rewardToken: undefined,
  });
  const fees = await collectLeftoverFees(client, { account: ACCOUNT, id: 42n });
  assert.deepEqual(fees.preview, { token0: weth, token1: stable, fees0: 7n, fees1: 9n });
  assert.equal(fees.plan, undefined);
  assert.equal(await fees.send(wallet(ACCOUNT)), "0xdirect");
  assert.deepEqual(direct, ["collectFees"]);
  await assert.rejects(
    collectLeftoverFees(mock({ held: false }).client, { account: ACCOUNT, id: 42n }),
    fails("NOTHING_TO_DO"),
  );
});

test("slippage is refused above 20%", async () => {
  await assert.rejects(openPosition(mock().client, { ...args, slippageBps: 2_001n }), fails("INVALID_INPUT"));
  await assert.doesNotReject(openPosition(mock().client, { ...args, slippageBps: 2_000n }));
});

test("compound previews only liquidity that fits the range without swapping", async () => {
  const oneSided = await compound(mock({ position: { feesOwed0: 10n ** 17n, feesOwed1: 0n } }).client, edits);
  assert.equal(oneSided.preview.after!.liquidity, oneSided.preview.before!.liquidity);
  assert.equal(oneSided.preview.after!.healthWad, oneSided.preview.before!.healthWad);
});

test("1x openPosition skips operator authorization, and non-finite inputs fail with TriptychError", async () => {
  const { client, sent } = mock();
  const unlevered = await openPosition(client, { ...args, leverage: 1 });
  await unlevered.send(wallet(ACCOUNT));
  assert.equal((sent[0]!.options as { authorize?: string }).authorize, undefined);

  await assert.rejects(openPosition(client, { ...args, leverage: Number.POSITIVE_INFINITY }), fails("INVALID_INPUT"));
  await assert.rejects(
    openPosition(client, { ...args, range: { lowerPrice: 1000, upperPrice: Number.POSITIVE_INFINITY } }),
    fails("INVALID_RANGE"),
  );
  await assert.rejects(setLeverage(client, { ...edits, leverage: Number.POSITIVE_INFINITY }), fails("INVALID_INPUT"));
  assert.throws(() => client.supplyPlan(stable, 100n, true), fails("INVALID_INPUT"));
});

test("RouterPlan.pulls clamps ALL + amount at maxUint256", () => {
  const plan = new RouterPlan().pull(stable, ALL).pull(stable, 1n);
  assert.deepEqual(plan.pulls, [{ token: stable, amount: maxUint256 }]);
});

test("batched preserves cacheTime and raises multicall batchSize to 16 KiB", () => {
  const transport = custom({ request: async () => "0x" });
  const plain = createPublicClient({ chain: robinhood, transport, cacheTime: 0 }) as PublicClient;
  const wrapped = batched(plain);
  assert.equal(wrapped.cacheTime, 0);
  const mc = wrapped.batch?.multicall;
  assert.ok(typeof mc === "object" && mc.batchSize === 16_384);
});

test("prepareIntent rejects null array items with INVALID_INPUT and preparedToJson includes approval spender", async () => {
  await assert.rejects(
    prepareIntent(coreClient(), "openPosition", {
      pair: { token0: stable, token1: weth },
      pool: { dex: "uniswap-v3", fee: 3000 },
      range: { lowerPrice: 2700, upperPrice: 3300 },
      margin: [null],
      account: ACCOUNT,
    }),
    (e: unknown) => fails("INVALID_INPUT")(e) && (e as TriptychError).details.path === "openPosition.margin[0]",
  );
  const open = await openPosition(mock().client, args);
  const json = preparedToJson(open);
  assert.equal(json.approvals[0]!.spender, deployment.external.permit2);
});

test("resolvePool and openPosition handle native-ETH v4 pools even when the other token sorts below WETH", async () => {
  const v4 = getDeployment(robinhood.id, "uniswap-v4")!;
  const lowToken: Address = "0x0000000000000000000000000000000000000001";
  assert.ok(BigInt(lowToken) < BigInt(v4.external.weth), "lowToken sorts below WETH");

  // 1) WETH sorts first (Robinhood)
  let calls = 0;
  const firstClient = createBaseClient({
    deployment: v4,
    publicClient: {
      readContract: async ({ functionName }: { functionName: string }) => {
        if (functionName === "getSlot0") {
          calls++;
          return calls === 1 ? [0n, 0, 0, 0] : [poolSqrtPriceX96, 0, 0, 3000];
        }
        throw new Error(`unexpected ${functionName}`);
      },
    } as unknown as PublicClient,
  });
  const resolvedFirst = await resolvePool(firstClient, v4.external.weth, v4.external.stable, {
    fee: 3000,
    tickSpacing: 60,
  });
  assert.equal(resolvedFirst.ref.v4Key?.currency0, zeroAddress);
  assert.equal(resolvedFirst.ref.v4Key?.currency1, v4.external.stable);
  assert.equal(resolvedFirst.sqrtPriceX96, poolSqrtPriceX96);

  // 2) Other token sorts below WETH (e.g. mainnet USDC < WETH): findV4Pool tries (0x0, lowToken) and openPosition
  //    adopts the adapter's (WETH, lowToken) order for getPair, margin, and preview
  let getPairArgs: readonly Address[] | undefined;
  let slotCalls = 0;
  const lowClient = createBaseClient({
    deployment: v4,
    publicClient: {
      getBalance: async () => 10n ** 20n,
      readContract: async ({ functionName, args: callArgs }: { functionName: string; args?: readonly unknown[] }) => {
        if (functionName === "getSlot0") {
          slotCalls++;
          return slotCalls === 1 ? [0n, 0, 0, 0] : [poolSqrtPriceX96, 0, 0, 3000];
        }
        if (functionName === "getPair") {
          getPairArgs = callArgs as readonly Address[];
          return { ...pairView, token0: v4.external.weth, token1: lowToken };
        }
        if (functionName === "getMarkets") {
          return [market(v4.external.weth, 18, price0Wad, 10n ** 15n), market(lowToken, 6, WAD, 10n ** 6n)];
        }
        if (functionName === "borrowFeeWad") return 0n;
        if (functionName === "balanceOf") return 1_000_000_000_000n;
        if (functionName === "allowance") return maxUint256;
        if (functionName === "isOperator") return true;
        if (functionName === "quoteExactInputSingle") throw new Error("no quote");
        throw new Error(`unexpected ${functionName}`);
      },
    } as unknown as PublicClient,
  });

  const open = await openPosition(lowClient, {
    pair: { token0: lowToken, token1: v4.external.weth },
    pool: { fee: 3000, tickSpacing: 60 },
    range: { lowerPrice: 2700, upperPrice: 3300, quote: lowToken },
    margin: { token: lowToken, amount: 1_000_000_000n },
    leverage: 2,
    account: ACCOUNT,
  });
  assert.equal(slotCalls, 2, "probed both ERC-20 and native ETH pool keys");
  assert.deepEqual(getPairArgs, [v4.external.weth, lowToken], "getPair called in adapter (WETH, lowToken) order");
  assert.equal(open.preview.token0, v4.external.weth);
  assert.equal(open.preview.token1, lowToken);
  assert.equal(open.preview.decimals0, 18);
  assert.equal(open.preview.decimals1, 6);
});

test("withdraw throws NOTHING_TO_DO on an unlisted asset, but propagates convertToShares errors on a listed deposit", async () => {
  const { client } = mock();
  const baseRead = client.publicClient.readContract;
  client.publicClient.readContract = (async (params: Parameters<typeof baseRead>[0]) => {
    if (params.functionName === "convertToShares") throw new Error("rpc failure");
    return baseRead(params);
  }) as typeof baseRead;
  await assert.rejects(withdraw(client, { account: ACCOUNT, asset: POOL, amount: 1n }), fails("NOTHING_TO_DO"));
  await assert.rejects(withdraw(client, { account: ACCOUNT, asset: stable, amount: 100_000000n }), /rpc failure/);
});

test("approvals lists dormant standing Permit2 allowances as live for lockdown", async () => {
  const future = Math.floor(Date.now() / 1000) + 3600;
  const publicClient = {
    readContract: async ({ functionName, args: callArgs }: { functionName: string; args?: readonly unknown[] }) => {
      if (functionName === "isOperator") return false;
      // ERC-20 allowance(owner, spender) = 0, but Permit2 allowance(owner, token, spender) still has a live standing cap
      if (functionName === "allowance") return callArgs?.length === 3 ? [100n, future, 0] : 0n;
      throw new Error(`unexpected ${functionName}`);
    },
  } as unknown as PublicClient;
  const client = createBaseClient({ publicClient, deployment });
  const state = await client.approvals(ACCOUNT, [stable]);
  assert.equal(state.tokens.length, 1);
  assert.equal(state.tokens[0]!.amount, 100n);
  assert.equal(state.tokens[0]!.expiration, future);
});
