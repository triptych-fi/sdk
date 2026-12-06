import { zeroAddress } from "viem";
import type { BaseClient } from "../../client";
import { loadCore } from "../../client";
import { fablesStakeable, resolvePool } from "../../dexes";
import { TriptychError, type Warning } from "../../errors";
import {
  borrowAmounts,
  buildOpenPlan,
  maxLeverage,
  type OpenInputs,
  previewLiquidation,
  previewSummary,
  sqrtPriceToPrice,
  tickAtSqrtPrice,
  tickToPrice,
} from "../../flows";
import { sameToken } from "../../router";
import { funding } from "../funding";
import { liquidationPoolPrices, tokenDecimals } from "../position";
import { type Prepared, prepared } from "../prepared";
import { quoterFor, withBestRoutes } from "../routes";
import { DEFAULT_SLIPPAGE_BPS, slippageOf } from "../slippage";
import { big, sorted, ticksOf } from "./range";
import type { OpenPositionArgs, OpenPreview } from "./types";

/**
 * Prepares opening a leveraged liquidity position: reads the pair, markets and pool, previews the result with the
 * contracts' math, and builds the router plan. Nothing is signed until `send`.
 *
 * @example
 * const open = await openPosition(triptych, {
 *   pair: { token0: weth, token1: usdg },
 *   pool: { fee: 3000 },
 *   range: { lowerPrice: 2700, upperPrice: 3300 },
 *   margin: { token: usdg, amount: 1_000_000000n },
 *   leverage: 3,
 *   account,
 * });
 * if (open.warnings.length === 0) {
 *   for (const approval of open.approvals) await triptych.waitFor(await approval.send(wallet));
 *   const hash = await open.send(wallet);
 * }
 *
 * @throws TriptychError `INVALID_INPUT`, `INVALID_RANGE`, `POOL_NOT_FOUND`, `PAIR_NOT_LISTED`, `UNPRICED`
 */
export async function openPosition(client: BaseClient, args: OpenPositionArgs): Promise<Prepared<OpenPreview>> {
  const [sorted0, sorted1] = sorted(args.pair.token0, args.pair.token1);
  if (sameToken(sorted0, sorted1)) throw new TriptychError("INVALID_INPUT", "A pair is two different tokens");
  const leverage = args.leverage ?? 1;
  if (!Number.isFinite(leverage) || leverage < 1)
    throw new TriptychError("INVALID_INPUT", "Leverage starts at 1 (no borrow)", { leverage });
  const slippageBps = slippageOf(args.slippageBps, DEFAULT_SLIPPAGE_BPS);

  const margins = Array.isArray(args.margin) ? args.margin : [args.margin];
  let sortedMargin0 = 0n;
  let sortedMargin1 = 0n;
  for (const m of margins) {
    if (m.amount < 0n)
      throw new TriptychError("INVALID_INPUT", "A margin amount cannot be negative", { token: m.token });
    if (sameToken(m.token, sorted0)) sortedMargin0 += m.amount;
    else if (sameToken(m.token, sorted1)) sortedMargin1 += m.amount;
    else throw new TriptychError("INVALID_INPUT", "Margin is paid in the pair's tokens", { token: m.token });
  }
  if (sortedMargin0 === 0n && sortedMargin1 === 0n) throw new TriptychError("INVALID_INPUT", "An open needs margin");

  const { deployment } = client;
  const weth = deployment.external.weth;
  // On v4-style adapters, a native-ETH pool always reports (WETH, other) because native ETH is currency0 = address(0).
  // When WETH sorts above the other token, wait for resolvePool before calling client.pair so the pair key and pricing
  // use the adapter's order instead of the sorted one.
  const mightFlip = (deployment.key === "uniswap-v4" || deployment.key === "fables") && sameToken(sorted1, weth);

  const [, prefetchedPair, markets, borrowFeeWad, pool] = await Promise.all([
    loadCore(),
    mightFlip ? Promise.resolve(undefined) : client.pair(sorted0, sorted1),
    client.markets(),
    client.borrowFeeWad(),
    resolvePool(client, sorted0, sorted1, args.pool),
  ]);
  const nativePool = Boolean(pool.ref.v4Key && sameToken(pool.ref.v4Key.currency0, zeroAddress));
  const flipped = nativePool && sameToken(sorted1, weth);
  const token0 = flipped ? weth : sorted0;
  const token1 = flipped ? sorted0 : sorted1;
  const margin0 = flipped ? sortedMargin1 : sortedMargin0;
  const margin1 = flipped ? sortedMargin0 : sortedMargin1;
  const [pairView, decimals0, decimals1] = await Promise.all([
    prefetchedPair ? Promise.resolve(prefetchedPair) : client.pair(token0, token1),
    tokenDecimals(client, token0, markets),
    tokenDecimals(client, token1, markets),
  ]);
  const unpriced = pairView.stale0 ? token0 : pairView.stale1 ? token1 : undefined;
  if (unpriced)
    throw new TriptychError("UNPRICED", "The oracle has no fresh price for a token of this pair", { token: unpriced });
  if (!pairView.enabled)
    throw new TriptychError("PAIR_NOT_LISTED", "This pair is not listed as collateral in this deployment", {
      token0,
      token1,
      deployment: deployment.key,
    });

  const { tickLower, tickUpper, quote } = ticksOf(
    args.range,
    token0,
    token1,
    decimals0,
    decimals1,
    pool.ref.tickSpacing,
  );
  if (tickLower >= tickUpper)
    throw new TriptychError("INVALID_RANGE", "The range is empty at this pool's tick spacing: widen it", {
      tickLower,
      tickUpper,
    });

  const fables = client.deployment.key === "fables";
  const inputs: OpenInputs = {
    pair: { token0, token1 },
    pool: pool.ref,
    pairView,
    decimals0,
    decimals1,
    tickLower,
    tickUpper,
    margin0,
    margin1,
    leverageWad: BigInt(Math.round(leverage * 1e6)) * 10n ** 12n,
    borrow: args.borrow ?? "pair",
    swap: args.swap ?? true,
    borrowFeeWad,
    markets,
    poolSqrtPriceX96: pool.sqrtPriceX96,
  };
  const native = args.payNative === false ? undefined : weth;
  const base = {
    slippageBps,
    native,
    swapFeeWad: pool.swapFeeWad,
    route: pool.route,
    poolSqrtPriceX96: pool.sqrtPriceX96,
  };
  const [{ plan, value }, funds] = await Promise.all([
    withBestRoutes(base, (c) => buildOpenPlan(inputs, c), quoterFor(client, pool, args, slippageBps)),
    funding(
      client,
      args.account,
      [
        { token: token0, amount: margin0 },
        { token: token1, amount: margin1 },
      ],
      native,
    ),
  ]);

  const debts = borrowAmounts(inputs);
  const summary = previewSummary(inputs, debts);
  const hasDebt = debts.debt0 > 0n || debts.debt1 > 0n;
  const liquidation = hasDebt ? previewLiquidation(inputs, debts) : undefined;
  const maxLeverageWad = maxLeverage(inputs);
  const price = (tick: number) => tickToPrice(tick, decimals0, decimals1);
  const inQuote = (p: number) => (sameToken(quote, token1) ? p : 1 / p);
  const ends = [inQuote(price(tickLower)), inQuote(price(tickUpper))];
  const poolTick = tickAtSqrtPrice(pool.sqrtPriceX96);
  const preview: OpenPreview = {
    token0,
    token1,
    decimals0,
    decimals1,
    range: { tickLower, tickUpper, lowerPrice: Math.min(...ends), upperPrice: Math.max(...ends), quote },
    poolPrice: inQuote(sqrtPriceToPrice(pool.sqrtPriceX96, decimals0, decimals1)),
    inRange: poolTick >= tickLower && poolTick < tickUpper,
    liquidity: BigInt(summary.liquidity),
    amount0: BigInt(summary.amount0),
    amount1: BigInt(summary.amount1),
    collateralUsdWad: BigInt(summary.collateralUsdWad),
    marginUsdWad: BigInt(summary.marginUsdWad),
    debtUsdWad: BigInt(summary.debtUsdWad),
    debt0: debts.debt0,
    debt1: debts.debt1,
    leverageWad: BigInt(summary.leverageWad),
    healthWad: BigInt(summary.healthWad),
    allowed: summary.allowed,
    maxLeverageWad,
    liquidation: liquidation && {
      ...liquidationPoolPrices(
        liquidation.moving,
        big(liquidation.lowerWad),
        big(liquidation.upperWad),
        pairView,
        inQuote,
      ),
      token: liquidation.moving === "token0" ? token0 : token1,
      lowerWad: big(liquidation.lowerWad),
      upperWad: big(liquidation.upperWad),
    },
  };

  const warnings: Warning[] = [];
  if (!preview.allowed)
    warnings.push({
      code: "WOULD_REVERT",
      message: "The position would fail the health check: lower the leverage or widen the range",
    });
  else if (hasDebt && inputs.leverageWad > maxLeverageWad) {
    warnings.push({
      code: "ABOVE_SAFE_LEVERAGE",
      message: `Above the leverage that keeps a 2% buffer over liquidation (${(Number(maxLeverageWad) / 1e18).toFixed(2)}x)`,
    });
  }
  if (fables && pool.ref.v4Key && !(await fablesStakeable(client, pool.ref.v4Key).catch(() => true)))
    warnings.push({
      code: "WOULD_REVERT",
      message:
        "This pool takes no staked position now (its gauge is not earning, or Fables paused it): open it through the Uniswap v4 deployment to earn its swap fees",
    });
  if (!preview.inRange)
    warnings.push({
      code: "OUT_OF_RANGE",
      message:
        "The pool price is outside the range: the position starts in one token and earns no fees until the price returns",
    });
  for (const [token, debt] of [
    [token0, debts.debt0],
    [token1, debts.debt1],
  ] as const) {
    const market = markets.find((m) => sameToken(m.asset, token));
    if (debt > 0n && (!market || market.cash < debt))
      warnings.push({ code: "LOW_MARKET_CASH", message: `The ${token} market cannot lend this much right now` });
  }

  warnings.push(...funds.warnings);
  const nativeOut = native !== undefined && (sameToken(token0, native) || sameToken(token1, native));
  return prepared(client, {
    preview,
    warnings,
    plan,
    value,
    pulls: funds.pulls,
    account: args.account,
    options: { nativeOut, authorize: hasDebt ? "positions" : undefined },
  });
}
