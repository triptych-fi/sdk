import * as core from "@triptych-fi/sdk-core";
import type { Address } from "viem";
import { encodeMintData, type MintRange } from "../../dexes";
import { ALL, LAST_OPENED, type PlanContext, RouterPlan, sameToken } from "../../router";
import { fromCoreSwap, toCoreSwap } from "../shared";
import type { OpenInputs } from "./inputs";
import { fromPerToken, openSizing } from "./shared";
import { addSwap, withQuote } from "./swap";

/** The adapter's `open` data for this open's pool */
const mintData = (i: OpenInputs, mint: MintRange) => encodeMintData(i.pair, i.pool, mint);

/**
 * Funds the margin: `native` (the wrapped native token) is sent as ETH with the call, any other token pulled (approve
 * the router first). Returns the native value to send
 */
export function fundMargin(
  plan: RouterPlan,
  token0: Address,
  token1: Address,
  margin0: bigint,
  margin1: bigint,
  native?: Address,
): bigint {
  let value = 0n;
  for (const [token, amount] of [
    [token0, margin0],
    [token1, margin1],
  ] as const) {
    if (amount === 0n) continue;
    if (sameToken(token, native)) value += amount;
    else plan.pull(token, amount);
  }
  return value;
}

/** The plan that opens a position (margin, borrows, the swap into the range, the mint), and the ETH to send with it */
export function buildOpenPlan(
  i: OpenInputs,
  context: PlanContext & { poolSqrtPriceX96: bigint },
): { plan: RouterPlan; value: bigint } {
  const sizing = openSizing(i, context);
  const amounts = core.openAmounts(sizing);
  const { debt0, debt1 } = fromPerToken(amounts.debt);
  if (!i.swap && (debt0 > 0n || debt1 > 0n)) return exactOpenPlan(i, sizing, amounts.debt, context);

  const plan = new RouterPlan();
  const value = fundMargin(plan, i.pair.token0, i.pair.token1, i.margin0, i.margin1, context.native);
  const s = withQuote(fromCoreSwap(amounts.swap, i.pair), context);
  const min = core.openMinimums({ sizing, debt: amounts.debt, swap: s ? toCoreSwap(s, i.pair) : undefined });
  const adapterData = mintData(i, { tickLower: i.tickLower, tickUpper: i.tickUpper });
  const tokens = [i.pair.token0, i.pair.token1];
  const minimums = [BigInt(min.amount0), BigInt(min.amount1)];

  if (debt0 === 0n && debt1 === 0n) {
    if (s) addSwap(plan, s, context);
    plan.open(adapterData, tokens, minimums);
    return { plan, value };
  }

  if (debt0 > 0n) plan.borrow(LAST_OPENED, i.pair.token0, debt0);
  if (debt1 > 0n) plan.borrow(LAST_OPENED, i.pair.token1, debt1);
  if (s) addSwap(plan, s, context);
  plan.open(adapterData, tokens, minimums);
  plan.repay(LAST_OPENED, i.pair.token0, ALL).repay(LAST_OPENED, i.pair.token1, ALL);
  return { plan, value };
}

/**
 * OPEN_EXACT: mints the liquidity margin plus debt make at the pool price, paying exactly what it takes: the margin
 * first (ETH sent with the call, other tokens from the wallet), then a borrow of the rest: at most what the mint takes
 * anywhere in the slippage band (a price move shifts a narrow range's split between the tokens far more than the price)
 */
function exactOpenPlan(
  i: OpenInputs,
  sizing: core.OpenSizing,
  debt: core.PerToken<string>,
  context: PlanContext,
): { plan: RouterPlan; value: bigint } {
  const exact = core.exactOpen({ sizing, debt });
  const adapterData = mintData(i, {
    tickLower: i.tickLower,
    tickUpper: i.tickUpper,
    liquidity: BigInt(exact.liquidity),
  });
  const native0 = sameToken(i.pair.token0, context.native);
  const native1 = sameToken(i.pair.token1, context.native);
  const plan = new RouterPlan().openExact(
    adapterData,
    [i.pair.token0, i.pair.token1],
    native0 ? 0n : i.margin0,
    native1 ? 0n : i.margin1,
    BigInt(exact.maxBorrow.token0),
    BigInt(exact.maxBorrow.token1),
  );
  return { plan, value: (native0 ? i.margin0 : 0n) + (native1 ? i.margin1 : 0n) };
}
