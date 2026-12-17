# @triptych-fi/sdk

TypeScript client for Triptych on [viem](https://viem.sh): one call per thing a user does, typed contract ABIs,
deployment addresses, lens reads, router plans and the approvals the router needs. Previews and searches (health,
liquidation prices, max leverage) come from `@triptych-fi/sdk-core`, the WebAssembly build of the Rust core.

```ts
import { createPublicClient, http } from "viem";
import { robinhood } from "viem/chains";
import { createTriptychClient } from "@triptych-fi/sdk";

const publicClient = createPublicClient({ chain: robinhood, transport: http() });
const triptych = createTriptychClient({ publicClient, wallet });

const markets = await triptych.markets();

// Supply 2 USDG: the approval it still needs, then the supply
const supply = await triptych.supply({ asset: triptych.external.stable, amount: 2_000000n });
await supply.execute();
```

There is no address to look up first. The client is for one set on `publicClient`'s chain: Core by default, the
lending pool Uniswap v3, Uniswap v4 and Fables share. Each call finds its DEX's contracts itself:

| Call | Its DEX comes from |
|---|---|
| `openPosition` | `pool.dex` |
| Anything on a position (`closePosition`, `repay`, `position`, …) | The position's id, which carries its DEX |
| `supply`, `withdraw`, `swap`, `markets`, `lender` | None: they belong to the set |

An isolated set is a client of its own, named by its key: `createTriptychClient({ publicClient, wallet, set })`.

`triptych.dex("uniswap-v4")` is one DEX's own client (`createBaseClient`): its pairs, allowances, fee settings, and
`execute` with a plan of your own. Every function that takes a client first (`resolvePool`, `poolRangeApr`, an intent
as a standalone function) takes this one; `await triptych.dexOfPosition(id)` is the one a position is on.

```ts
const v4 = triptych.dex("uniswap-v4");
const usdg = triptych.external.stable;
await v4.approvePermit2(wallet, usdg); // let Permit2 move it, once per token
const { plan } = v4.supplyPlan(usdg, 2_000000n);
await v4.execute(wallet, plan);
```

A plan is a list of router actions run in order in one transaction, health checked once at the end:
`new RouterPlan().pull(...).open(...).borrow(...).swap(...).increase(...)`. See `TriptychRouter.sol` for every action.

## Intents

One call per thing a user does. Preparing reads the chain and signs nothing; it returns a preview, warnings, the
approvals still missing, and the plan. `execute` runs it all; `send` simulates, then sends the action alone.

Tokens go through Permit2. A token is approved to Permit2 once, for everything (`approvals`, a transaction); each
`send` then signs the router's own allowance, free and in the same transaction. `permit: "exact"` (default) signs
what the action takes, ending at its deadline, so nothing is left after it; `"standing"` signs no limit for 30 days,
so later sends ask for nothing. Set it per send (`ExecuteOptions.permit`) or for the client (`permitMode`); `standingSeconds` sets how long a standing one lasts (0: no expiry).
`approvals(owner, tokens)` reads everything a wallet lets the router do; `permit2LockdownCall` and `revokeCalls`
take it back.

```ts
import { createPublicClient, http } from "viem";
import { robinhood } from "viem/chains";
import { createTriptychClient } from "@triptych-fi/sdk";

const publicClient = createPublicClient({ chain: robinhood, transport: http() });
// `wallet` is optional: a viem wallet client. With it the client sends, and its address is every intent's `account`
const triptych = createTriptychClient({ publicClient, wallet });
const { weth, stable } = triptych.external;

const open = await triptych.openPosition({
  pair: { token0: weth, token1: stable }, // any order
  pool: { dex: "uniswap-v4", fee: 500, tickSpacing: 10 }, // the pool names its DEX: the forms are below
  range: { lowerPrice: 2700, upperPrice: 3300 }, // or { tickLower, tickUpper }
  margin: { token: stable, amount: 1_000_000000n },
  leverage: 3,
});

open.preview; // size, debt, health, liquidation prices, the exact range used
open.warnings; // [{ code: "ABOVE_SAFE_LEVERAGE", message }], empty when all is well
const receipt = await open.execute(); // the missing approvals, then the open

const close = await triptych.closePosition({ id: 42n });
close.preview; // what the wallet receives after the debts
await close.execute();
```

`execute()` is the whole action: it sends each missing approval and waits for it, sends the intent, and returns its
receipt. A smart account sends it all as one batch. Nothing pauses between the approvals and the action, so read
`preview` and `warnings` first.

The steps are also there one by one, for an app that shows them: `approvals` (each with `send()`), then `send()`,
which returns the hash. A client made without a wallet reads and prepares; pass the wallet and the account yourself
(`triptych.supply({ ..., account })`, `supply.send(wallet)`). `wallet` can be a function, read at each call, for a wallet
that changes. Only `account` itself can send what was prepared for it.

A sender that batches (a smart account, a wallet's `sendCalls`) takes the whole action as one list of plain calls:
the missing approvals, the router as operator where it must be one, its Permit2 allowances, then the action. No
signature, one confirmation. A smart account's `send` gives a standing allowance unless told `permit: "exact"`: each
one is a call it pays for, so later sends are the action alone:

```ts
const calls = await open.calls(); // [{ to, data, value? }, ...] in order
await smartAccount.sendTransaction({ calls });
```

Every intent has that shape:

| Intent | What it does |
|---|---|
| `openPosition` | Opens a leveraged liquidity position |
| `closePosition` | Closes it entirely and repays its debts |
| `addMargin` / `removeMargin` | Adds margin from the wallet, or takes it out |
| `repay` | Repays debt from the wallet (`"all"` pays it off; paying in ETH leaves some for gas) |
| `setLeverage` | Moves to a target leverage without touching the wallet; `swap: false` lowers it with no swap |
| `switchDebt` | Moves a debt into the position's other token (borrow, swap, repay): the liquidity stays |
| `collectFees` / `compound` | Pays out earned fees, or adds them to the position |
| `claimRewards` | Claims an account's Fables rewards, held or not (after a liquidation), first what Fables settled to the position |
| `collectLeftoverFees` | Collects the fees an account is still owed from a position a liquidation took (`leftover` reads them; the indexer's `liquidatedPositions` lists them) |
| `liquidate` | Liquidates an unhealthy position with no capital; its redeem and swap carry minimums (`slippageBps`, default 0.5%) |
| `supply` / `withdraw` | Lends a token, or takes the deposit back |
| `swap` | Swaps through the best aggregator route, simulated first |

- **`setLeverage`** requires minimum repayments on decreases. The SDK sweeps surplus into the debt
  with swaps enabled. A full payoff can still leave change. With `swap: false`, look for
  `TARGET_NOT_REACHED` when the position cannot supply the token needed to repay. On a deployment
  advertising `checkPosition`, pass `checkPosition: true` to also bound the ending leverage, debt,
  units and health. This extra read of the position costs gas and defaults to off.
- **`simulateEdit(client, account, id, edit)`** runs a prepared edit and its prerequisite calls between
  lens and balance reads in one simulated block. It requires an RPC supporting `eth_simulateV1`.
  Inspect `before`, `after`, `wallet0` and `wallet1` against your intent. Native ETH is included in
  the WETH delta. The helper signs nothing and charges no onchain gas. An ordinary successful
  `eth_call` alone cannot tell you the resulting leverage. Neither simulation fixes the execution
  price or verifies wallet signatures and bundler fees.
- **`pool`** names its DEX and what identifies the pool there: `{ dex: "uniswap-v3", fee }`,
  `{ dex: "uniswap-v4", fee, tickSpacing }` (plus `hooks` for a hooked pool), `{ dex: "fables", hooks, tickSpacing }`.
- **`stake`** is for a Fables pool: FABLES instead of the pool's swap fees, default true. `stake: false` opens the
  same pool through the Uniswap v4 adapter for its swap fees, and that position can't be staked later.
- **`swap`** goes straight to the aggregator's own contract; `via: "router"` goes through Triptych's router instead
  (what a session key uses). It is simulated against the wallet with its approval first (`approve: "unlimited"`
  approves the aggregator once per token). `minAmountOut` is enforced on chain on both paths: a route that can't
  reach it (`PRICE_MOVED`) or takes more than it sells (`UNSAFE_ROUTE`) is refused.
- **Swaps** take the best pool the DEX's quoter finds (every Uniswap v3 fee tier), and their minimum output comes
  from that quote. Pass `aggregators` (below) to quote them too, each swap taking whichever pays more, or
  `quoteSwap` to route every swap yourself.

### Aggregators

No aggregator is on until you name it, and with none every swap uses the DEX's pools: no keys, no setup. Each one is
pinned to its contract on the chain (`AGGREGATOR_CHAINS`): a reply naming another spender or target is dropped, so a
hacked or spoofed API can't have users approve or pay an attacker.

```ts
import { bestQuotes, createAggregators, NATIVE_ETH } from "@triptych-fi/sdk";

const aggregators = createAggregators({
  chainId: 4663,
  publicClient,
  kyber: { clientId: "my-app" }, // keyless
  velora: true, // keyless
  openOcean: true, // keyless; from a browser, { proxyUrl } (it refuses browsers)
  zeroEx: { apiKey: process.env.ZERO_EX_API_KEY }, // a key on servers; { proxyUrl } in browsers
  oneInch: { apiKey: process.env.ONEINCH_API_KEY },
});

// In an intent: its swaps take the better of the DEX's pools and the aggregators the router lists, after gas.
// `usd` (optional) prices tokens, to drop a quote paying out over 1% more than it takes in and to weigh gas
await triptych.openPosition({ ...args, aggregators, usd });

// Or a plain swap: quoted, built and simulated, ready to send
const s = await triptych.swap({ tokenIn: NATIVE_ETH, tokenOut: usdg, amountIn, aggregators });
await s.execute(wallet);

// Or by hand: the best sound quote, then its transaction (approve best.spender first for an ERC-20 input)
const [best] = await bestQuotes(aggregators, { tokenIn, tokenOut, amountIn, origin: account }, usdValue);
const tx = await best.build(account, 50, deadline);
```

- **Keys stay on a server.** 0x and 1inch need one, OpenOcean refuses browsers: in a browser, mount the matching
  proxy from `@triptych-fi/sdk/proxy` (`zeroExProxy`, `oneInchProxy`, `openOceanProxy`: web `Request` handlers that check
  every parameter and forward only swap calls on one chain, never with a fee) and pass its URL as `{ proxyUrl }`.
- **Sound quotes.** Give `bestQuotes`/`soundQuote` a `usdValue` (token, amount → USD) and a quote paying out over 1%
  more than it takes in is asked again without its sources (`MAX_GAIN`, `RETRIES`): an aggregator misreading a pool.
- **After gas.** Pass `bestQuotes` a `GasCost` too (`gasCostOf(triptych.dex("uniswap-v4"), usdValue)`) and quotes rank by output less gas
  (`rankAfterGas`): a small swap split over many pools can cost more gas than it gains. A quote with no gas estimate
  is charged the highest of the others'. Intents and `swap` do this whenever they have `usd`. To show each quote's
  figures (its output and gas in USD, and the two net), use `weighAfterGas`: the same order with the numbers.
- **ETH** is `NATIVE_ETH` (`0xEeee…`); WETH is the token. `simulateSwap` runs a built swap against the wallet's
  balances (`eth_simulateV1`) before it is signed.
- **The router** swaps only through the aggregators its `aggregators()` lists (`routerAggregators`), exact inputs
  only; `aggregatorQuoter` is that route as a `quoteSwap`.
- **Checks**: with an `account`, preparing also reads its balances and allowances (`INSUFFICIENT_BALANCE`,
  `approvals`).
- **Errors** are `TriptychError`s with a stable `code` (`POOL_NOT_FOUND`, `UNPRICED`, `REVERTED`, …) and JSON-safe
  `details`. Warnings never throw.
- **RPC use**: reads are batched through Multicall3 automatically, also on a client not set up to batch. An open
  prepares in two requests, so a public RPC is enough.
- **Node and browsers**: the WebAssembly core loads itself on the first intent (`loadCore`).
- Each intent is also a function taking a DEX's client first (`openPosition(triptych.dex("fables"), args)`), for
  bundles that want only what they use.

`ROBINHOOD_RPC_URL=… tsx test/live-smoke.ts` prepares an open on Uniswap v3 and Uniswap v4 against the live chain; it
sends nothing.

## Indexer

The chain answers what is true now; the indexer answers what happened: which positions an account holds (the chain
cannot list them), what it paid in, trades, candles, lending history. It is optional: nothing that signs needs it.

```ts
import { createIndexerClient, positionIds } from "@triptych-fi/sdk";

const indexer = createIndexerClient({ url: "https://indexer.example.com" });

const ids = await positionIds(indexer, triptych, account); // every DEX's; waits for the indexer to reach the chain's head
const { priced } = await triptych.positionsOrUnpriced(account, ids); // live state, from the chain
const flows = await indexer.flows(account); // PnL = value now + withdrawnUsd - depositedUsd
```

Methods: `status`, `waitUntilIndexed`, `pools`, `candles`, `feeGrowth` (what a pool paid each unit of liquidity in range per hour, day or week: a range's fee APR through time), `swaps`, `liquidity`, `poolLps`, `fablesPools` (every Fables pool as the indexer read it from the chain), `fablesStaked`,
`fablesPoolStaked`, `trades`, `flows`, `heldPositions`, `tradingAccounts` (the smart accounts a wallet owns), `lenders`, `lendEvents`, `accountValues` (net value through time, read from the chain at each point's block, with each position's value, size, debt, token prices and token ledger, and each lending market's value), `marketHistory`, `badDebt`, `protocolDays`, and `get(path, query)` for any
other endpoint. Large amounts come as decimal strings (`BigInt(x)` them). Every method throws `TriptychError`
`INDEXER_UNAVAILABLE` when the indexer cannot be reached, so a caller can fall back.

A row's `deployment` is a deployment's `key` ("uniswap-v3") for a position's rows (trades, flows, held positions) and
its `setKey` for a market's rows (lenders, lend events, market history, bad debt): "core" for the DEXes that share
Core, the DEX's own key when its set is isolated.

## Realtime

Events as they happen, over a WebSocket to the chain: nothing of Triptych's servers is involved, so an app built on it
keeps working when they are down. Only `publicClient` is required; Triptych's contracts, the oracle and Uniswap v4's
pool manager are found from its chain.

```ts
import { startRealtimeFeed } from "@triptych-fi/sdk";

const stop = startRealtimeFeed({
  publicClient,
  wsUrl: "wss://…", // default: the chain's own public socket
  pools: [v3Pool, v4PoolId], // a pool's address (Uniswap v3) or its id (Uniswap v4, Fables)
  tokens: [weth, stable], // the oracle's price updates of these
  onSwap: (swap) => setPrice(swap.pool, swap.sqrtPriceX96), // the pool's price after the swap: never poll it
  onOraclePrice: (token) => refreshPrice(token),
  onPositionManagerLogs: (logs) => {
    for (const log of logs) if (log.eventName === "Liquidate") refreshPosition(log.args.id);
  },
  onStatus: (status) => show(status), // "connecting" | "live" | "polling" | "off"
  onPoll: refreshAll, // every 30 s while polling
  onResync: refreshAll, // the socket is back: read once what was missed
});
```

| Callback | Called with |
|---|---|
| `onSwap` | Every swap in `pools`, one shape for every DEX: the price, tick and liquidity after it, what was paid in and out |
| `onLiquidity` | Every liquidity added or removed in `pools` |
| `onOraclePrice` | A token of `tokens` whose Chainlink feed answered. Not called for a `PythFeed` token: read those on a timer |
| `onPositionManagerLogs` | `Open`, `IncreaseLiquidity`, `Redeem`, `Liquidate`, `Transfer`, …: `eventName` narrows `args` |
| `onMarketManagerLogs` | `Supply`, `Borrow`, `Repay`, `AccrueInterest`, `BadDebt`, …: the same |
| `onBlock`, `onStatus` | Each new block number, each change of status |
| `onPoll`, `onResync` | When to read again: on a timer while polling, and once when the socket returns |
| `onConnect` | Each new socket (a viem client), to watch more with; return what stops it |

The feed keeps itself alive. Public RPCs drop subscriptions without closing the socket, so it replaces a socket that
goes quiet (no block for 15 s, or four blocks' time on a slower chain) and one whose swaps stopped arriving while the
chain has some. While no socket works it polls and tries again every minute. The times are options (`pollMs`,
`silentMs`, `quietSwapsMs`, `retryMs`, `socketLagMs`); the defaults suit any chain.

A swap event doesn't say what Uniswap's fee switch took: `readPoolProtocolFee(publicClient, pool)` reads it, for
`lpFee`.

## Metrics

The numbers an app shows: a position's value, profit, impermanent loss and APR, a market's rates, a pool's fee and
rewards APR. The math is the Rust core's (`@triptych-fi/sdk-core`), so every app shows the same figure; these functions take
plain values and return plain values. Call `await loadCore()` once before the first one.

A range's fee APR. A pool of concentrated liquidity has no single APR: its fees over its TVL depend on how wide its
other liquidity providers are, so two pools don't compare by it. What compares is what the pool paid each unit of
liquidity in range (its fee growth). That is the APR of a full-range position, and a range earns it times its
concentration: how many times more liquidity a dollar buys in the range than at full range.

```ts
import { concentrationOf, dilution, fullRangeApr, poolFeeGrowth, poolRangeApr, rangeApr } from "@triptych-fi/sdk";

const stats = (await indexer.pools()).find((p) => p.key === pool.toLowerCase());

// One call: the pool's last day from the indexer, and the protocol's cut read from the chain (never a constant)
const dex = triptych.dex("uniswap-v4"); // the pool's DEX: the cut is set per DEX
const apr = stats && (await poolRangeApr(dex, { pool: stats, range: { below: 0.05, above: 0.05 } })); // 0.25 = 25%

// The same in steps, to quote several ranges from one read
const growth = stats && poolFeeGrowth(stats);
const full = growth && fullRangeApr(growth, BigInt(stats.sqrtPriceX96 ?? 0)); // 0.07: full range earned 7%
const cutWad = await dex.feeCutWad();
const wide = full && rangeApr(full, concentrationOf(0.2, 0.2) ?? 0, 1, cutWad); // 20% either side: about 10x

// The range that holds a typical day's whole swing of the pair, either side of the price
const swing = stats?.dailySwing;
const typical = full && swing && rangeApr(full, concentrationOf(swing, swing) ?? 0, 1, cutWad);

// A large position in a small pool dilutes its own APR: the pool's liquidity in range over that plus its own
const mine = wide && wide * dilution(poolLiquidity, addedLiquidity);
```

`concentration(sqrtPriceX96, sqrtPaX96, sqrtPbX96)` takes a position's own bounds, and is 0 out of range: a position
earns the APR only while the price is in its range. `keep` (the `1` above) is the DEX's share for liquidity providers:
1 on Uniswap. Without the indexer, give `fullRangeApr` the change in the pool's own `feeGrowthGlobal0X128` and
`feeGrowthGlobal1X128` between two reads and the seconds between them. `indexer.feeGrowth(pool, { interval: 86_400 })`
is the same per bucket of time, for a chart: `poolFeeGrowth` reads each point as it reads the stats.

A Fables pool's rewards APR for staked LPs has the same definition: what staked liquidity earns at full range, times
a range's concentration. So a range's rewards APR and its fee APR compare.

```ts
import {
  concentrationOf,
  fablesFullRangeApr,
  fablesPoolApr,
  fablesPoolState,
  fablesStream,
  fetchFablesBudget,
  rangeApr,
} from "@triptych-fi/sdk";

// Fables: the week's budget, paid by staked depth and held to a fee credit, as Fables' app quotes it
const [state, budget, staked, pools] = await Promise.all([
  fablesPoolState(triptych.dex("fables"), poolKey),
  fetchFablesBudget(), // in a browser: { url: "/your-proxy" }, the file sends no CORS headers
  indexer.fablesStaked(),
  indexer.pools(),
]);
const id = state.id.toLowerCase();
const pool = pools.find((pool) => pool.key === id);
const stream = fablesStream(state, {
  budget: budget.pools.get(id),
  budgetPriceUsd: budget.priceUsd,
  ranges: staked.get(id),
  fees24hUsd: pool?.fees24hUsd,
});
// What values the pool's liquidity in USD: its price, and its token1's USD price and decimals
const liquidityPrice = { sqrtPriceX96: state.sqrtPriceX96, token1Usd: pool?.token1Usd ?? 0, decimals1: 6 };
// fablesUsd: `fetchTokenPrices`. At full range: 0.08 = 8%
const full = fablesFullRangeApr(stream, fablesUsd, liquidityPrice);
const apr = full && rangeApr(full, concentrationOf(0.05, 0.05) ?? 0, 1, cutWad); // 5% either side: about 40x
// Over the pool's in-range TVL, the figure Fables' own app quotes
const theirs = fablesPoolApr(stream, fablesUsd, pool?.activeTvlUsd);
```

Like fees over TVL, `fablesPoolApr` depends on how wide the pool's other liquidity providers are, so it compares no
two pools.

`fablesPoolState` reads the chain three times in a row for each pool. An app that shows every Fables pool takes them
all from the indexer in one answer, at most half a minute old, and reads the chain only for a pool it lacks:

```ts
import { fablesPoolStateOf } from "@triptych-fi/sdk";

const read = (await indexer.fablesPools().catch(() => undefined))?.get(id);
const state = read ? fablesPoolStateOf(poolId, read) : await fablesPoolState(triptych.dex("fables"), poolKey);
```

An account's positions as one line, a position on a closed market, and how long a range held the price:

```ts
import { positionAtLastClose, positionsSummary, timeInRange } from "@triptych-fi/sdk";

// A stock between sessions has no oracle price: value its positions at the feed's last answer, for display
const { priced, unpriced } = await triptych.positionsOrUnpriced(account, ids);
// null: nothing to value it at
const closed = await Promise.all(
  unpriced.map(async (p) => positionAtLastClose(await triptych.dexOfPosition(p.id), p)),
);

// Margin, size, debt, uncollected fees, the leverage of the whole and the weakest health
const total = positionsSummary(marked); // each: its mark's size, equity and fees, the lens's debt and health

// 0.66 = the price closed inside the range 66% of the time; points are [time, price], oldest first
const share = timeInRange(candles.map((c) => [c.time, c.close]), lower, upper);
```

The protocol across every account (a stats page): a window's volume, a leaderboard, what is open per direction:

```ts
import { activityTotals, leaderboard, openByMarket } from "@triptych-fi/sdk";

const since = Math.floor(Date.now() / 1000) - 7 * 86_400;
const trades = await indexer.tradesSince(since); // every account's, read a page at a time

// Trades that changed a size, their volume, the fees they earned, liquidations and accounts
const week = activityTotals(trades, since);

// Best first by fees earned (or "pnl"): fees, realized profit, positions closed and the share in profit
const leaders = leaderboard(trades, since, "feesEarned");

// Each market asked for, its open positions valued at its pool price and added up: balanced, long, short.
// `market` is a position's `pool` as the indexer names it (a v4 id, or a v3 address padded to 32 bytes)
const open = openByMarket(await indexer.openPositions(), [{ market: poolId, pricing }]);
```

Totals for a page's header: markets, a lender, an account:

```ts
import { accountNetValue, lenderTotals, marketTotals } from "@triptych-fi/sdk";

const markets = await triptych.markets();
const lenders = await triptych.lender(account);

// Supplied, borrowed, available, utilization, the market that pays lenders most, the highest borrow APR
const lending = marketTotals(markets);

// What the account has supplied, what that earns in a year and its average APR
const mine = lenderTotals(lenders, markets);

// Margin, uncollected fees and rewards, debt and lending, and the net of it all.
// `lending` takes one entry per set: deployments that share one (Core) share its markets, so pass it once
const net = accountNetValue({ positions: marked, lending: [{ lenders, markets }] });
```

An open position's PnL from its mark and its indexer ledger (`openPositionPnl`) leaves out the fee each borrow
charged and counts the rewards already claimed (`claimedRewardsWad`); a closed position's (`closedPnl`) counts both.

## Running a bot

A bot or AI agent trades for a user with this SDK like any wallet. Two ways to give it access:

- **Its own wallet.** Fund a fresh wallet with what the bot may trade and give the bot its key. The most it can lose
  is what that wallet holds.
- **A session key on the user's smart account.** The user creates it in the Triptych app (Settings > Agents) and
  copies one line of text to the bot: a secret, shown once. The smart account itself enforces the key's limits
  (ZeroDev permissions): Triptych's contracts only, an expiry, an action cap, and no way to send funds out. The user
  can revoke it at any time.

```ts
import { createSessionWallet } from "@triptych-fi/sdk/session"; // needs @zerodev/sdk, @zerodev/permissions and tslib

// A wallet every intent and agent tool takes
const wallet = await createSessionWallet({
  publicClient,
  session: process.env.TRIPTYCH_SESSION!, // the line the user copied from the app
});
const triptych = createTriptychClient({ publicClient, wallet });
```

- **Gas**: the key pays its own. Its address (`wallet.gasAddress`, shown in the app too) sends each action and needs
  a little ETH; the smart account pays nothing, and there is no bundler or paymaster to set up. `INSUFFICIENT_GAS`
  says how much is missing, before anything is sent. `returnGas({ publicClient, session })` sends what is left back
  to the smart account when the bot is done or its key has ended.
- **Swaps** go through the router: `swap({ via: "router" })`. The key may not call an aggregator's contract.
- **Errors**: `SESSION_EXPIRED` and `SESSION_REVOKED` mean the user must create a new key; `SESSION_REFUSED` means the
  account's limits don't allow the action (nothing was sent); `REVERTED_ON_CHAIN` means an action was included and
  reverted (nothing changed, its gas was paid). `sessionKeyStatus` reads whether a key is approved, active or revoked.
- **A key of the bot's own**: a bot that would rather not be handed a secret makes the key (`createSessionKey`),
  shows the user its address ("My agent has its own key" in the app) and passes its `privateKey` beside the `session`
  the user copies back, which then holds no secret. `examples/session-key.ts` runs both ways.

Either way, whoever holds the key can lose what the account holds through bad trades: a router trades along any route
its caller picks (an aggregator's calldata, or a pool priced by whoever made it). Keep in the account only what the bot
trades with.

## Agent tools

Every intent is also a tool definition (name, description, JSON Schema), for any model or agent framework:

```ts
import { intentTools, prepareIntent, preparedToJson } from "@triptych-fi/sdk";

const prepared = await prepareIntent(triptych, toolCall.name, toolCall.input); // JSON in: amounts as decimal strings
const result = preparedToJson(prepared); // JSON out: preview, warnings, approvals, value, actions
// Sending stays with the code that holds the wallet: prepared.send(wallet)
```

[`llms.txt`](./llms.txt) is the whole SDK on one page for a model: the mental model, units, error codes and the
rules to follow before sending. It ships in the npm package.

## Examples

[`examples/`](./examples) has one runnable script per thing a user does (open, manage, lend, liquidate, history,
agent tools, a bot's session key). Each prints what would happen and sends nothing without `--send`. Settings come from the shell or
`examples/.env` (copy [`examples/.env.example`](./examples/.env.example)).

## Flows

One function per thing a user does, each returning a `RouterPlan` ready for `execute`. They are pure: no network, no
hidden settings. Every tolerance is an argument, so the same inputs always build the same plan.

| Flow | Functions |
|---|---|
| Open | `buildOpenPlan`, previews `previewSummary`, `previewLiquidation`, `maxLeverage`, `borrowAmounts` |
| Close | `buildClosePlan`, `estimateReceive`, `collectPlan`, `compoundPlan` |
| Edit | `addMarginPlan`, `repayPlan`, `removeMarginPlan`, `leverageChange` + `leveragePlan`, `debtSwitch` + `debtSwitchPlan`, preview `previewState` |
| Liquidate | `liquidatePlan`, `largestDebt`, `seizedShareWad` |
| Ranges | `priceToTick`, `alignTick`, `sqrtAt`, `amountsForLiquidity`, `depositMinimums`, `withdrawMinimums` |
| Routes | `encodeV3Route` and the other DEX encoders, `encodeAggregatorRoute` |

`encodeAggregatorRoute(tx)` turns an aggregator quote, built with the router as sender and recipient, into a route.
Only the router's aggregators (`ROUTER_AGGREGATORS`, `isRouterAggregator`: 0x, KyberSwap, 1inch, Velora, OpenOcean),
and only exact-in swaps with a minimum.

```ts
import init from "@triptych-fi/sdk-core";
import { alignTick, buildOpenPlan, encodeV3Route, priceToTick, type OpenInputs, type PlanContext } from "@triptych-fi/sdk";

await init(); // once: the previews and swap sizing run in the WebAssembly core

const v3 = triptych.dex("uniswap-v3"); // a plan of your own goes through one DEX's client
const { weth, stable } = triptych.external;
const [pairView, markets] = await Promise.all([v3.pair(weth, stable), triptych.markets()]);

// 3x on ETH/USDG, 1,000 USDG of margin, a range from 2,700 to 3,300 USDG per ETH
const inputs: OpenInputs = {
  pair: { token0: weth, token1: stable },
  pool: { fee: 3000, tickSpacing: 60 },
  pairView,
  decimals0: 18,
  decimals1: 6,
  tickLower: alignTick(priceToTick(2700, 18, 6), 60, "down"),
  tickUpper: alignTick(priceToTick(3300, 18, 6), 60, "up"),
  margin0: 0n,
  margin1: 1_000_000000n,
  leverageWad: 3n * 10n ** 18n,
  borrow: "pair",
  swap: true,
  borrowFeeWad,
  markets,
  poolSqrtPriceX96,
};
const context: PlanContext & { poolSqrtPriceX96: bigint } = {
  slippageBps: 50n, // 0.5%; at most 2_000n (20%, `MAX_SLIPPAGE_BPS`)
  native: weth, // pay WETH amounts as ETH; leave out to pull WETH like any token
  swapFeeWad: 3000n * 10n ** 12n,
  route: (tokenIn, tokenOut) => encodeV3Route([tokenIn, tokenOut], [3000]),
  poolSqrtPriceX96,
};

const { plan, value } = buildOpenPlan(inputs, context);
await v3.execute(wallet, plan, { value });
```

`pnpm test` replays every flow on fixed inputs against a snapshot (`test/flows.golden.json`, one hash per scenario).
After an intended change: `UPDATE_GOLDEN=1 pnpm test`, then review the diff.

`pnpm generate` refreshes `src/generated` from the contracts (the `contracts/` submodule, or `CONTRACTS_DIR`): their
`forge build` output and `deployments/`. It writes each contract's ABI, and `triptychErrorsAbi`, every error of every
contract once (the router and lens are read with it, so a revert from the core, an adapter, Permit2 or a token
transfer is named).

## Layout

One folder per concern, mirroring the contracts. Each folder's `index.ts` is its API: code outside a folder imports
the folder (`from "../dexes"`), never a file inside it; files inside import their siblings directly. A `shared.ts` holds
a folder's internal helpers and is not re-exported. `src/index.ts` names the package's public API one by one.

| Folder | What it holds | In the contracts |
|---|---|---|
| `abis/` | Every ABI: Triptych's (from `generated/`), and the outside protocols' in `external/` | `interfaces/`, `interfaces/external/` |
| `client/` | `createBaseClient`: lens reads, allowances, `execute`, deployments, batching | `core/`, `periphery/TriptychLens` |
| `router/` | `RouterPlan` and swap routing for plans | `periphery/TriptychBaseRouter` |
| `dexes/` | One folder per DEX behind the `Dex` interface: pools, quotes, mint data, routes, and its rewards reads | `adapters/`, `periphery/routers/` |
| `aggregators/` | One file per aggregator, sound and best quotes, the router's routes, `simulateSwap`, the key-holding proxies | `TriptychBaseRouter.aggregators()` |
| `prices/` | USD prices for display (DefiLlama): `fetchTokenPrices`. Risk never reads them | |
| `metrics/` | What an app shows, computed by the Rust core: values, PnL, APRs, rewards, totals, payoff, the order book | |
| `flows/` | Pure plan builders and previews, one folder or file per action | |
| `intents/` | One call per thing a user does: preview, warnings, approvals, `send` | |
| `indexer/` | The indexer's typed REST client | |
| `realtime/` | `startRealtimeFeed`: the chain's events over a WebSocket, kept alive | The contracts' events |
| `agent/` | Intents as tool definitions for models | |
| `session/` | A bot's session key on a user's smart account. Its own entry, the only one that needs ZeroDev's packages | Kernel v3.1 (ZeroDev) |
| `generated/` | `pnpm generate` output (ABIs, addresses): never edit | |

`triptych.ts` is `createTriptychClient`: one client for a set, which hands each call to its DEX's base client
(`client/`) and holds no logic of its own.

Intents and flows never name a DEX: what differs per DEX goes through `dexOf(client)` or `dexOfPool(pool)`. Adding a
DEX is a folder in `dexes/` implementing `Dex`, its ABIs in `abis/external/`, and one line in `DEXES`. The realtime
feed is the one place outside `dexes/` that knows a DEX's pool events (Uniswap v3's, and v4's, which Fables shares):
a DEX with events of its own also needs them in `realtime/`, and `test/realtime.test.ts` fails the typecheck until
the new DEX is listed there.

## Style

[Biome](https://biomejs.dev) formats and lints the TypeScript SDK with the repo's rules (the root `biome.json`: 120
columns, sorted imports, the recommended rules; `../biome.json` extends it). `pnpm lint` checks, `pnpm lint:fix` fixes.
CI fails on anything it would change.

## License

MIT
