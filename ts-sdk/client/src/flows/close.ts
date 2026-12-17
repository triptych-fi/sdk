import * as core from "@triptych-fi/sdk-core";
import type { Address } from "viem";
import { isAggregatorRoute } from "../aggregators";
import type { MarketView, PositionView } from "../client";
import { ALL, type PlanContext, quotedOut, RouterPlan, routeFor, sameToken } from "../router";
import { amountsForLiquidity } from "./range";
import { marketOf, priced, sideOf, tokenOf } from "./shared";

/** What a close needs of a position: `PositionView` has it all */
export type ClosablePosition = Pick<
  PositionView,
  "id" | "token0" | "token1" | "sqrtPaX96" | "sqrtPbX96" | "poolSqrtPriceX96" | "liquidity" | "feesOwed0" | "feesOwed1"
> & { debts: readonly { asset: Address; assets: bigint }[] };

const closing = (p: ClosablePosition): core.ClosingPosition => ({
  sqrtPaX96: p.sqrtPaX96.toString(),
  sqrtPbX96: p.sqrtPbX96.toString(),
  liquidity: p.liquidity.toString(),
  poolSqrtPriceX96: p.poolSqrtPriceX96.toString(),
  feesOwed0: p.feesOwed0.toString(),
  feesOwed1: p.feesOwed1.toString(),
});

/** The core's view of a close: the position, its debts and the pair's prices from `markets` */
function closeRequest(
  position: ClosablePosition,
  markets: readonly MarketView[],
  slippageBps: bigint,
  swapFeeWad: bigint,
): core.CloseRequest {
  return {
    position: closing(position),
    debts: position.debts.map((d) => ({
      side: sideOf(position, d.asset),
      assets: d.assets.toString(),
      price: priced(marketOf(markets, d.asset)),
    })),
    prices: { token0: priced(marketOf(markets, position.token0)), token1: priced(marketOf(markets, position.token1)) },
    slippageBps: slippageBps.toString(),
    swapFeeWad: swapFeeWad.toString(),
  };
}

/** `markets` with unpriced tokens valued at the pool price: for sizing a close's swap cap only, never for health */
export function poolValuedMarkets(markets: readonly MarketView[], position: ClosablePosition): MarketView[] {
  const m0 = marketOf(markets, position.token0);
  const m1 = marketOf(markets, position.token1);
  if (!m0 || !m1 || position.poolSqrtPriceX96 === 0n) return [...markets];
  const market = (m: MarketView) => ({
    priceWad: m.priceWad.toString(),
    decimals: m.decimals,
    lastClose: !!m.lastClose,
  });
  const prices = core.poolValuedPrices({
    token0: market(m0),
    token1: market(m1),
    poolSqrtPriceX96: position.poolSqrtPriceX96.toString(),
  });
  const valued = (m: MarketView, price: string) =>
    BigInt(price) === m.priceWad ? m : { ...m, priceWad: BigInt(price) };
  return markets.map((m) => (m === m0 ? valued(m, prices.token0) : m === m1 ? valued(m, prices.token1) : m));
}

/** What redeeming pays out, at the pool price (the lens's amount0 / amount1 are at the oracle price) */
export function poolAmounts(position: ClosablePosition): { amount0: bigint; amount1: bigint } {
  return amountsForLiquidity(position, position.poolSqrtPriceX96, position.liquidity);
}

/** Sizes the swaps that turn `held` into each of `repays` (the pair's tokens), selling the other token for any shortfall */
export function debtSwaps(
  held: ReadonlyMap<Address, bigint>,
  repays: readonly { asset: Address; assets: bigint }[],
  pair: { token0: Address; token1: Address },
  markets: readonly MarketView[],
  context: Pick<PlanContext, "slippageBps" | "swapFeeWad">,
): { tokenIn: Address; tokenOut: Address; amountIn: bigint; minOut: bigint }[] {
  const repay = (side: core.Side) => repays.find((r) => sideOf(pair, r.asset) === side)?.assets.toString() ?? "0";
  // A missing market only matters when a swap needs its price, where the core then fails
  const price = (token: Address) => priced(marketOf(markets, token)) ?? { priceWad: "0", decimals: 0 };
  const heldOf = (token: Address): bigint => {
    const direct = held.get(token);
    if (direct !== undefined) return direct;
    for (const [k, v] of held) if (sameToken(k, token)) return v;
    return 0n;
  };
  const { swaps } = core.swapIntoDebts({
    held: { token0: heldOf(pair.token0).toString(), token1: heldOf(pair.token1).toString() },
    repays: { token0: repay("token0"), token1: repay("token1") },
    prices: { token0: price(pair.token0), token1: price(pair.token1) },
    slippageBps: context.slippageBps.toString(),
    swapFeeWad: context.swapFeeWad.toString(),
  });
  return swaps.map((s) => ({
    tokenIn: tokenOf(pair, s.sell),
    tokenOut: tokenOf(pair, s.sell === "token0" ? "token1" : "token0"),
    amountIn: BigInt(s.amountIn),
    minOut: BigInt(s.minOut),
  }));
}

/**
 * Adds the swaps that turn what a redeem surely paid (`held`) into each of `repays` (the pair's tokens), the other
 * pair token sold for the shortfall
 */
export function swapIntoDebts(
  plan: RouterPlan,
  held: ReadonlyMap<Address, bigint>,
  repays: readonly { asset: Address; assets: bigint }[],
  pair: { token0: Address; token1: Address },
  markets: readonly MarketView[],
  context: PlanContext,
): void {
  for (const { tokenIn, tokenOut, amountIn, minOut } of debtSwaps(held, repays, pair, markets, context)) {
    plan.swap(
      tokenIn,
      tokenOut,
      amountIn,
      minOut,
      routeFor(context, { tokenIn, tokenOut, amountIn, exact: minOut > 0n }),
    );
  }
}

/**
 * The plan that closes a position: fees, the whole redeem, a swap into each debt it cannot pay, the repays. `before`:
 * optional DEX-specific steps run before fees and redeem (e.g. `settleFablesRewards` on Fables)
 */
export function buildClosePlan(
  position: ClosablePosition,
  markets: readonly MarketView[],
  context: PlanContext,
  before?: (plan: RouterPlan) => void,
): RouterPlan {
  const amounts = core.closeAmounts(closeRequest(position, markets, context.slippageBps, context.swapFeeWad));
  const plan = new RouterPlan();
  before?.(plan);
  plan.collectFees(position.id).redeem(position.id, ALL, BigInt(amounts.min0), BigInt(amounts.min1));

  for (const s of amounts.swaps) {
    const debt = position.debts[s.debt];
    if (!debt) continue;
    const other = tokenOf(position, s.sell);
    const [maxIn, exactIn, topUp] = [BigInt(s.maxIn), BigInt(s.exactIn), BigInt(s.topUp)];
    // An aggregator sells a fixed amount: what is short at the pool's price now, nothing when the redeem covers the debt
    const swap = { tokenIn: other, tokenOut: debt.asset, amountIn: exactIn, exact: true };
    const route = routeFor(context, swap);
    const quoted = exactIn > 0n ? quotedOut(context, swap) : undefined;
    const minOut = quoted && quoted > 0n ? BigInt(core.minOut(quoted.toString(), context.slippageBps.toString())) : 0n;
    if (exactIn > 0n && isAggregatorRoute(route) && minOut > 0n) {
      // SwapForDebt then buys on the DEX only what the aggregator's fill left short, often nothing
      plan.swap(other, debt.asset, exactIn, minOut, route);
      plan.swapForDebt(position.id, debt.asset, other, topUp, context.route(other, debt.asset));
    } else {
      plan.swapForDebt(
        position.id,
        debt.asset,
        other,
        maxIn,
        isAggregatorRoute(route) ? context.route(other, debt.asset) : route,
      );
    }
  }

  for (const debt of position.debts) if (debt.assets > 0n) plan.repay(position.id, debt.asset, ALL);
  return plan;
}

/** The plan that pays a position's owed fees to its owner */
export const collectPlan = (position: ClosablePosition): RouterPlan => new RouterPlan().collectFees(position.id);

/** The plan that adds a position's owed fees to its liquidity */
export function compoundPlan(position: PositionView, slippageBps: bigint): RouterPlan {
  const min = core.compoundMinimums({ position: closing(position), slippageBps: slippageBps.toString() });
  return new RouterPlan().compound(position.id, BigInt(min.amount0), BigInt(min.amount1));
}

/** What closing sends back, per token; slippage and the plan's headroom are not counted */
export function estimateReceive(
  position: ClosablePosition,
  markets: readonly MarketView[],
  swapFeeWad: bigint,
): { amount0: bigint; amount1: bigint } {
  const receive = core.estimateReceive(closeRequest(position, markets, 0n, swapFeeWad));
  return { amount0: BigInt(receive.amount0), amount1: BigInt(receive.amount1) };
}
