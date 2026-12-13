import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { initSync, sqrtPriceX96FromUsd } from "@triptych-fi/sdk-core";
import type { Address, Hex } from "viem";
import type * as sdk from "../src/index";
import { encodeV3Route, RouterPlan } from "../src/index";

/** The flows under test: the SDK's own exports, or an adapter over another implementation of the same signatures */
export type Flows = Pick<
  typeof sdk,
  | "acceptedTokens"
  | "addMarginPlan"
  | "addMarginState"
  | "alignTick"
  | "amountsForLiquidity"
  | "borrowAmounts"
  | "buildClosePlan"
  | "buildOpenPlan"
  | "collectPlan"
  | "compoundPlan"
  | "currentState"
  | "depositMaximums"
  | "depositMinimums"
  | "estimateReceive"
  | "fullRange"
  | "largestDebt"
  | "leverageCap"
  | "leverageChange"
  | "leveragePlan"
  | "liquidatePlan"
  | "liquidityForAmounts"
  | "marginUsd"
  | "maxLeverage"
  | "maxLeverageFor"
  | "maxRemovableWad"
  | "minimumsAfterSwap"
  | "nearestUsableTick"
  | "pairedAmount"
  | "pairToken0Bps"
  | "poolAmounts"
  | "poolValuedMarkets"
  | "previewLiquidation"
  | "previewState"
  | "previewSummary"
  | "priceToTick"
  | "rangeSwap"
  | "redeemedAmounts"
  | "removeMarginPlan"
  | "removeMarginState"
  | "repayPlan"
  | "repayPull"
  | "repayState"
  | "sqrtAt"
  | "tickAtSqrtPrice"
  | "withdrawEnds"
  | "withdrawMinimums"
>;

export function loadCore(): void {
  initSync({
    module: readFileSync(
      fileURLToPath(new URL("triptych_sdk_core_bg.wasm", import.meta.resolve("@triptych-fi/sdk-core"))),
    ),
  });
}

const WAD = 10n ** 18n;
const WETH: Address = "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73";
const USDG: Address = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const ACCOUNT: Address = "0x1111111111111111111111111111111111111111";
/** KyberSwap's router and some calldata: what an aggregator quote's route looks like */
export const AGGREGATOR_ROUTE: Hex = "0x6131B5fae19EA4f9D964eAc0408E4408b66337b5abcdef";
const SLIPPAGES = [100n, 50n, 500n];

function plain(value: unknown): unknown {
  if (value instanceof RouterPlan) return value.encode();
  if (typeof value === "bigint") return `${value}n`;
  if (value instanceof Map) return [...value.entries()].map((entry) => plain(entry));
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, plain(v)]));
  return value;
}

/**
 * Every flow run on fixed inputs, by name. Names starting `sdk:` cover what only the SDK's signatures can express
 * (ERC-20 WETH instead of native ETH)
 */
export function scenarios(f: Flows): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const rec = (name: string, run: () => unknown) => {
    try {
      out[name] = plain(run());
    } catch (error) {
      out[name] = { threw: error instanceof Error ? error.message : String(error) };
    }
  };

  const price0Wad = 3000n * WAD;
  const oracleSqrtPriceX96 = BigInt(sqrtPriceX96FromUsd(price0Wad.toString(), WAD.toString(), 18, 6));
  const poolSqrtPriceX96 = (oracleSqrtPriceX96 * 1001n) / 1000n;
  const pairView = {
    price0Wad,
    price1Wad: WAD,
    sigma0Wad: (WAD * 110n) / 100n,
    sigma1Wad: (WAD * 101n) / 100n,
    penaltyWad: (WAD * 108n) / 100n,
    oracleSqrtPriceX96,
  } as sdk.PairView;
  const market = (asset: Address, decimals: number, priceWad: bigint, units: bigint) =>
    ({
      asset,
      decimals,
      priceWad,
      supplyAssets: 2_000_000n * units,
      borrowAssets: 900_000n * units,
      borrowPrincipal: 880_000n * units,
      borrowIndex: (900n * 10n ** 27n) / 880n,
      reserveFactorWad: WAD / 10n,
    }) as sdk.MarketView;
  const markets = [market(WETH, 18, price0Wad, 10n ** 15n), market(USDG, 6, WAD, 10n ** 6n)];

  const tickLower = f.alignTick(f.priceToTick(2700, 18, 6), 60, "down");
  const tickUpper = f.alignTick(f.priceToTick(3300, 18, 6), 60, "up");
  const range = { sqrtPaX96: f.sqrtAt(tickLower), sqrtPbX96: f.sqrtAt(tickUpper) };
  const poolTick = f.tickAtSqrtPrice(poolSqrtPriceX96);
  rec("ticks", () => ({
    tickLower,
    tickUpper,
    poolTick,
    range,
    nearest: f.nearestUsableTick(poolTick, 60),
    full: f.fullRange(60),
    accepted: [
      f.acceptedTokens({ tickLower, tickUpper }, poolTick),
      f.acceptedTokens({ tickLower, tickUpper }, tickLower - 1),
      f.acceptedTokens({ tickLower, tickUpper }, tickUpper),
    ],
    paired0: f.pairedAmount({ tickLower, tickUpper }, poolSqrtPriceX96, 0, WAD),
    paired1: f.pairedAmount({ tickLower, tickUpper }, poolSqrtPriceX96, 1, 3000_000000n),
    pairedOut: f.pairedAmount({ tickLower: tickUpper, tickUpper: tickUpper + 600 }, poolSqrtPriceX96, 1, 3000_000000n),
  }));

  const liquidity = f.liquidityForAmounts(range, poolSqrtPriceX96, WAD, 3000_000000n);
  const prices = { in: poolSqrtPriceX96, below: f.sqrtAt(tickLower - 600), above: f.sqrtAt(tickUpper + 600) };
  for (const [where, sqrt] of Object.entries(prices)) {
    rec(`range/${where}`, () => ({
      liquidity: f.liquidityForAmounts(range, sqrt, WAD, 3000_000000n),
      amounts: f.amountsForLiquidity(range, sqrt, liquidity),
    }));
    for (const slippageBps of SLIPPAGES) {
      rec(`range/${where}/${slippageBps}`, () => ({
        depositMinimums: f.depositMinimums(range, sqrt, WAD, 3000_000000n, slippageBps),
        depositMaximums: f.depositMaximums(range, sqrt, liquidity, slippageBps),
        withdrawEnds: f.withdrawEnds(range, sqrt, liquidity, slippageBps),
        withdrawMinimums: f.withdrawMinimums(range, sqrt, liquidity, slippageBps),
      }));
    }
  }

  const route =
    (fee: number) =>
    (tokenIn: Address, tokenOut: Address): Hex =>
      encodeV3Route([tokenIn, tokenOut], [fee]);
  const context = (slippageBps: bigint, sqrt = poolSqrtPriceX96, payEth = true) => ({
    slippageBps,
    native: payEth ? WETH : undefined,
    swapFeeWad: 3000n * 10n ** 12n,
    route: route(3000),
    poolSqrtPriceX96: sqrt,
  });
  /** The plan once more with every swap it asked for quoted through another pool, as a best-route search does */
  const quoted = <T>(
    base: ReturnType<typeof context>,
    build: (c: sdk.PlanContext & { poolSqrtPriceX96: bigint }) => T,
    via?: Hex,
  ): T => {
    const wanted: sdk.SwapRequest[] = [];
    build({ ...base, wanted });
    const quotes = new Map(
      wanted.map((s) => {
        const fair = s.tokenIn === WETH ? (s.amountIn * 3000n) / 10n ** 12n : (s.amountIn * 10n ** 12n) / 3000n;
        return [
          `${s.tokenIn}:${s.tokenOut}:${s.amountIn}`.toLowerCase(),
          { route: via ?? route(500)(s.tokenIn, s.tokenOut), amountOut: (fair * 999n) / 1000n },
        ];
      }),
    );
    return build({ ...base, quotes });
  };

  const open: sdk.OpenInputs = {
    pair: { token0: WETH, token1: USDG },
    pool: { fee: 3000, tickSpacing: 60 },
    pairView,
    decimals0: 18,
    decimals1: 6,
    tickLower,
    tickUpper,
    margin0: 0n,
    margin1: 1000_000000n,
    leverageWad: 3n * WAD,
    borrow: "pair",
    swap: true,
    borrowFeeWad: WAD / 1000n,
    markets,
    poolSqrtPriceX96,
  };
  const opens: Record<string, sdk.OpenInputs> = {
    pair: open,
    unlevered: { ...open, leverageWad: WAD },
    token0: { ...open, borrow: "token0" },
    token1: { ...open, borrow: "token1" },
    mix: { ...open, borrow: { token0Bps: 3000 } },
    ethMargin: { ...open, margin0: WAD / 2n, margin1: 0n, borrow: "token1" },
    bothMargins: { ...open, margin0: WAD / 4n, margin1: 500_000000n, borrow: "token0", leverageWad: (WAD * 25n) / 10n },
    noSwap: { ...open, swap: false, margin0: WAD / 3n },
    noSwapUnlevered: { ...open, swap: false, margin0: WAD / 3n, leverageWad: WAD },
    above: { ...open, tickLower: tickLower - 3000, tickUpper: tickLower - 1200 },
    below: { ...open, tickLower: tickUpper + 1200, tickUpper: tickUpper + 3000, borrow: "token0" },
    noPoolPrice: { ...open, poolSqrtPriceX96: undefined },
    v4: {
      ...open,
      pool: {
        fee: 500,
        tickSpacing: 60,
        v4Key: {
          currency0: WETH,
          currency1: USDG,
          fee: 500,
          tickSpacing: 60,
          hooks: "0x0000000000000000000000000000000000000000",
        },
      },
    },
  };
  for (const [name, i] of Object.entries(opens)) {
    rec(`open/${name}/preview`, () => ({
      marginUsd: f.marginUsd(i),
      borrowAmounts: f.borrowAmounts(i),
      pairToken0Bps: f.pairToken0Bps(i),
      summary: f.previewSummary(i),
      liquidation: f.previewLiquidation(i),
      maxLeverage: f.maxLeverage(i),
      leverageCap: f.leverageCap(f.maxLeverage(i)),
    }));
    for (const slippageBps of SLIPPAGES) {
      rec(`open/${name}/plan/${slippageBps}`, () => f.buildOpenPlan(i, context(slippageBps)));
      rec(`open/${name}/quoted/${slippageBps}`, () => quoted(context(slippageBps), (c) => f.buildOpenPlan(i, c)));
      rec(`sdk:open/${name}/erc20/${slippageBps}`, () =>
        f.buildOpenPlan(i, context(slippageBps, poolSqrtPriceX96, false)),
      );
    }
  }
  for (const slippageBps of SLIPPAGES) {
    const r = { ...range, token0: WETH, token1: USDG };
    rec(`rangeSwap/${slippageBps}`, () => {
      const swaps = [
        f.rangeSwap(r, WAD, 0n, poolSqrtPriceX96, 3000n * 10n ** 12n, slippageBps),
        f.rangeSwap(r, 0n, 3000_000000n, poolSqrtPriceX96, 3000n * 10n ** 12n, slippageBps),
      ];
      return {
        swaps,
        minimums: swaps.map((s) =>
          f.minimumsAfterSwap(range, poolSqrtPriceX96, WETH, WAD, 3000_000000n, s, slippageBps),
        ),
      };
    });
  }

  const usdOf = (asset: Address, assets: bigint) => (asset === WETH ? (assets * price0Wad) / WAD : assets * 10n ** 12n);
  const debt = (asset: Address, assets: bigint) => ({ asset, assets, valueUsdWad: usdOf(asset, assets) });
  const position = (debts: ReturnType<typeof debt>[], sqrt = poolSqrtPriceX96) => {
    const held = f.amountsForLiquidity(range, sqrt, liquidity);
    return {
      id: 7n,
      account: ACCOUNT,
      token0: WETH,
      token1: USDG,
      ...range,
      poolSqrtPriceX96: sqrt,
      liquidity,
      units: liquidity,
      feesOwed0: 10n ** 15n,
      feesOwed1: 3_000000n,
      penaltyWad: (WAD * 108n) / 100n,
      collateralUsdWad: usdOf(WETH, held.amount0) + usdOf(USDG, held.amount1),
      debtUsdWad: debts.reduce((total, d) => total + d.valueUsdWad, 0n),
      debts,
    } as unknown as sdk.PositionView;
  };
  const positions: Record<string, sdk.PositionView> = {
    noDebt: position([]),
    debt0: position([debt(WETH, WAD / 2n)]),
    debt1: position([debt(USDG, 2000_000000n)]),
    both: position([debt(WETH, (WAD * 3n) / 10n), debt(USDG, 1500_000000n)]),
    heavy0: position([debt(WETH, (WAD * 15n) / 10n)]),
    heavy1: position([debt(USDG, 4500_000000n)]),
    aboveRange: position([debt(WETH, WAD / 2n)], prices.above),
    belowRange: position([debt(USDG, 2000_000000n)], prices.below),
  };
  const unpriced = [{ ...markets[0]!, priceWad: 0n }, markets[1]!];
  const stale = [markets[0]!, { ...markets[1]!, lastClose: { priceWad: WAD, updatedAt: 1 } } as sdk.MarketView];

  for (const [name, p] of Object.entries(positions)) {
    const c: sdk.EditContext = { position: p, pairView, decimals0: 18, decimals1: 6 };
    rec(`position/${name}/views`, () => ({
      poolAmounts: f.poolAmounts(p),
      estimateReceive: f.estimateReceive(p, markets, 3000n * 10n ** 12n),
      estimateReceiveUnpriced: f.estimateReceive(p, [], 3000n * 10n ** 12n),
      poolValued: [f.poolValuedMarkets(unpriced, p), f.poolValuedMarkets(stale, p), f.poolValuedMarkets(markets, p)],
      largestDebt: f.largestDebt(p),
      collect: f.collectPlan(p),
      current: f.currentState(c),
      preview: f.previewState(c, f.currentState(c)),
      previewNoPrices: f.previewState(c, f.currentState(c), false),
      addMargin: f.previewState(c, f.addMarginState(c, WAD / 10n, 200_000000n)),
      repay: f.previewState(c, f.repayState(c, WAD / 4n, 5000_000000n)),
      removeMargin: f.previewState(c, f.removeMarginState(c, WAD / 4n)),
      maxRemovableWad: f.maxRemovableWad(c),
      redeemed: f.redeemedAmounts(c, WAD / 3n),
      maxLeverageFor: (["pair", "token0", "token1"] as const).map((mode) => f.maxLeverageFor(c, mode, WAD / 1000n)),
      repayPull: [
        f.repayPull(5n, 10n, 100n),
        f.repayPull(10n, 10n, 100n),
        f.repayPull(10_000n, 10_000n, 10_005n),
        f.repayPull(20_000n, 10_000n, 10_005n),
      ],
      leverage: [1.5, 2, 3, 4].flatMap((target) =>
        (["pair", "token0", "token1"] as const).map((mode) => f.leverageChange(c, target, mode)),
      ),
    }));
    rec(`position/${name}/edit-precision`, () => {
      const penalized: sdk.EditContext = { ...c, position: { ...p, penaltyWad: (WAD * 112n) / 100n } };
      return {
        repayPull: [
          f.repayPull(WAD * 7n, WAD * 7n, WAD * 9n),
          f.repayPull(WAD * 7n, WAD * 7n, WAD * 7n + 3n),
          f.repayPull(123_456_789n, 123_456_789n, 10n ** 12n),
        ],
        down: [1.1, 1.3].map((target) => f.leverageChange(c, target, "pair")),
        penalized: [f.previewState(penalized, f.currentState(penalized), false), f.maxRemovableWad(penalized)],
      };
    });
    for (const slippageBps of SLIPPAGES) {
      const ctx = context(slippageBps, p.poolSqrtPriceX96);
      rec(`position/${name}/plans/${slippageBps}`, () => ({
        close: f.buildClosePlan(p, markets, ctx),
        closeQuoted: quoted(ctx, (q) => f.buildClosePlan(p, markets, q)),
        closeAggregator: quoted(ctx, (q) => f.buildClosePlan(p, markets, q), AGGREGATOR_ROUTE),
        closePoolValued: f.buildClosePlan(p, f.poolValuedMarkets(unpriced, p), ctx),
        compound: f.compoundPlan(p, slippageBps),
        addMargin: f.addMarginPlan(p, WAD / 10n, 200_000000n, true, ctx),
        addMarginQuoted: quoted(ctx, (q) => f.addMarginPlan(p, WAD / 10n, 0n, true, q)),
        addMarginNoSwap: f.addMarginPlan(p, 0n, 200_000000n, false, ctx),
        repay: f.repayPlan(p, WAD / 4n, 500_000000n, WETH),
        repayOne: f.repayPlan(p, 0n, 500_000000n, WETH),
        removePart: f.removeMarginPlan(p, WAD / 4n, slippageBps),
        removeAll: f.removeMarginPlan(p, WAD, slippageBps),
        leverage: [1.5, 2, 3, 4].flatMap((target) =>
          (["pair", "token0", "token1"] as const).map((mode) => {
            const c: sdk.EditContext = { position: p, pairView, decimals0: 18, decimals1: 6 };
            const change = f.leverageChange(c, target, mode);
            return [f.leveragePlan(p, change, markets, ctx), quoted(ctx, (q) => f.leveragePlan(p, change, markets, q))];
          }),
        ),
        liquidate: p.debts.map((d) => f.liquidatePlan(p, d, ctx)),
      }));
      rec(`sdk:position/${name}/erc20/${slippageBps}`, () => ({
        addMargin: f.addMarginPlan(p, WAD / 10n, 200_000000n, true, context(slippageBps, p.poolSqrtPriceX96, false)),
        repay: f.repayPlan(p, WAD / 4n, 500_000000n),
      }));
    }
  }
  return out;
}
