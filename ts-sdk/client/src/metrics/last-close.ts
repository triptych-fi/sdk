import * as core from "@triptych-fi/sdk-core";
import { type Address, erc20Abi } from "viem";
import { type BaseClient, type LastClose, loadCore, once, type PositionView, type UnpricedPosition } from "../client";

/** The prices a position is valued at while a stock's feed is only stale: its last close, and the other token's live price */
export interface AtLastClose extends LastClose {
  price0Wad: bigint;
  price1Wad: bigint;
  /** The pool price these USD prices imply */
  sqrtPriceX96: bigint;
}

/** A position valued at a stale feed's last answer */
export type PositionAtLastClose = PositionView & { atLastClose: AtLastClose };

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const decimalsOf = (client: BaseClient, token: Address): Promise<number> =>
  once(client.publicClient, `decimals:${token.toLowerCase()}`, () =>
    client.publicClient.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }),
  );

/**
 * A position the oracle can't price right now (`positionsOrUnpriced().unpriced`: a stock between sessions), valued as
 * the lens would with the stock at its feed's last answer: amounts, value, debt, health and liquidation prices, for
 * display. Null while the feed has no last answer, a price is zero, or a debt outside the pair has no market. Nothing
 * on chain uses this price: borrowing and liquidations wait for a fresh round
 */
export async function positionAtLastClose(
  client: BaseClient,
  p: UnpricedPosition,
): Promise<PositionAtLastClose | null> {
  const outside = p.debts.filter((d) => !same(d.asset, p.token0) && !same(d.asset, p.token1));
  const [{ view, lastClose }, decimals0, decimals1, markets, outsideSigmas] = await Promise.all([
    client.pairOrUnpriced(p.token0, p.token1),
    decimalsOf(client, p.token0),
    decimalsOf(client, p.token1),
    outside.length > 0 ? client.markets() : [],
    Promise.all(outside.map((d) => client.tokenSigmaWad(d.asset))),
    loadCore(),
  ]);
  if (!lastClose) return null;
  const price0Wad = same(p.unpricedToken, p.token0) ? lastClose.priceWad : view.price0Wad;
  const price1Wad = same(p.unpricedToken, p.token1) ? lastClose.priceWad : view.price1Wad;
  if (price0Wad === 0n || price1Wad === 0n) return null;

  const collateral: core.CollateralInput = {
    sqrtPaX96: p.sqrtPaX96.toString(),
    sqrtPbX96: p.sqrtPbX96.toString(),
    liquidity: p.liquidity.toString(),
    token0: { priceWad: price0Wad.toString(), decimals: decimals0, sigmaWad: view.sigma0Wad.toString() },
    token1: { priceWad: price1Wad.toString(), decimals: decimals1, sigmaWad: view.sigma1Wad.toString() },
  };
  /** The debt's token as the core takes it: a side of the pair, or a token outside it at its market's price */
  const assetOf = (asset: Address): core.Asset | null => {
    if (same(asset, p.token0)) return "token0";
    if (same(asset, p.token1)) return "token1";
    const market = markets.find((m) => same(m.asset, asset));
    const sigmaWad = outsideSigmas[outside.findIndex((d) => same(d.asset, asset))];
    if (!market || market.priceWad === 0n || sigmaWad === undefined) return null;
    return {
      other: { priceWad: market.priceWad.toString(), decimals: market.decimals, sigmaWad: sigmaWad.toString() },
    };
  };
  const assets = p.debts.map((d) => assetOf(d.asset));
  if (assets.some((asset) => asset === null)) return null;
  const debts = p.debts.map((d, i) =>
    core.debtInput({ collateral, asset: assets[i] as core.Asset, amount: d.assets.toString() }),
  );
  const penaltyWad = p.penaltyWad.toString();
  const health = core.evaluateHealth({ collateral, debts, penaltyWad });
  const liquidation = core.liquidationPrices({ collateral, debts, penaltyWad });
  const sqrtPriceX96 = BigInt(
    core.sqrtPriceX96FromUsd(price0Wad.toString(), price1Wad.toString(), decimals0, decimals1),
  );
  const amounts = core.amountsForLiquidity(collateral, sqrtPriceX96.toString());
  const collateralUsdWad = BigInt(health.collateralUsdWad);
  const debtUsdWad = BigInt(health.debtUsdWad);

  return {
    account: p.account,
    id: p.id,
    adapter: p.adapter,
    pairKey: p.pairKey,
    token0: p.token0,
    token1: p.token1,
    sqrtPaX96: p.sqrtPaX96,
    sqrtPbX96: p.sqrtPbX96,
    poolSqrtPriceX96: p.poolSqrtPriceX96,
    inRange: p.inRange,
    units: p.units,
    totalUnits: p.totalUnits,
    liquidity: p.liquidity,
    amount0: BigInt(amounts.amount0),
    amount1: BigInt(amounts.amount1),
    collateralUsdWad,
    debtUsdWad,
    marginUsdWad: collateralUsdWad - debtUsdWad,
    healthWad: BigInt(health.healthWad),
    penaltyWad: p.penaltyWad,
    feesOwed0: p.feesOwed0,
    feesOwed1: p.feesOwed1,
    liquidation: {
      token: liquidation.moving === "token0" ? p.token0 : p.token1,
      lowerWad: liquidation.lowerWad === undefined ? 0n : BigInt(liquidation.lowerWad),
      upperWad: liquidation.upperWad === undefined ? 0n : BigInt(liquidation.upperWad),
    },
    debts: p.debts.map((d, i) => ({
      asset: d.asset,
      assets: d.assets,
      valueUsdWad: BigInt(debts[i]?.valueUsdWad ?? 0),
      borrowAprWad: d.borrowAprWad,
    })),
    stale: true,
    atLastClose: { ...lastClose, price0Wad, price1Wad, sqrtPriceX96 },
  };
}
