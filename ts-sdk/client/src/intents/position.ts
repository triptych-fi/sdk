import * as core from "@triptych-fi/sdk-core";
import { type Address, erc20Abi, zeroAddress } from "viem";
import { type BaseClient, loadCore, type MarketView, once, type PairView, type PositionView } from "../client";
import { positionPool, type ResolvedPool } from "../dexes";
import { TriptychError, type Warning } from "../errors";
import {
  currentState,
  type EditContext,
  type EditPreview,
  type EditState,
  NO_DEBT_HEALTH_WAD,
  previewState,
} from "../flows";
import { sameToken } from "../router";

/** Reads `token`'s decimals from `markets` when listed, else from the token contract once per client */
export function tokenDecimals(
  client: BaseClient,
  token: Address,
  markets: readonly MarketView[],
): Promise<number> | number {
  return (
    markets.find((m) => sameToken(m.asset, token))?.decimals ??
    once(client.publicClient, `decimals:${token.toLowerCase()}`, () =>
      client.publicClient.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }),
    )
  );
}

/** Everything an intent on an open position works from, read in two or three batched requests */
export interface LoadedPosition {
  position: PositionView;
  pairView: PairView;
  markets: readonly MarketView[];
  decimals0: number;
  decimals1: number;
  pool: ResolvedPool;
  context: EditContext;
}

/**
 * Reads a position with its pair, markets and pool.
 *
 * @throws TriptychError `POSITION_NOT_FOUND` when `account` holds none of it, `UNPRICED` when the oracle has no fresh
 * price for one of its tokens (it can still be closed: `closePosition`)
 */
export async function loadPosition(client: BaseClient, account: Address, id: bigint): Promise<LoadedPosition>;
export async function loadPosition(
  client: BaseClient,
  account: Address,
  id: bigint,
  options: { withPool: false },
): Promise<Omit<LoadedPosition, "pool">>;
export async function loadPosition(
  client: BaseClient,
  account: Address,
  id: bigint,
  options: { withPool?: boolean } = {},
): Promise<LoadedPosition | Omit<LoadedPosition, "pool">> {
  const withPool = options.withPool !== false;
  // Start pool resolution in RT 1 alongside getPosition + getMarkets; keep errors deferred until units > 0 is checked
  const poolPromise = withPool
    ? positionPool(client, id, zeroAddress, zeroAddress).then(
        (pool) => ({ ok: true as const, pool }),
        (error: unknown) => ({ ok: false as const, error }),
      )
    : undefined;
  const [, position, markets] = await Promise.all([loadCore(), client.position(account, id), client.markets()]);
  if (position.units === 0n)
    throw new TriptychError("POSITION_NOT_FOUND", "The account holds no such position in this deployment", {
      account,
      id: String(id),
    });
  const [pairView, poolResult, decimals0, decimals1] = await Promise.all([
    client.pair(position.token0, position.token1),
    poolPromise,
    tokenDecimals(client, position.token0, markets),
    tokenDecimals(client, position.token1, markets),
  ]);
  if (position.stale) {
    const refused = (token: Address) => !!markets.find((m) => sameToken(m.asset, token))?.stale;
    const token = pairView.stale0
      ? position.token0
      : pairView.stale1
        ? position.token1
        : (position.debts.find((d) => refused(d.asset))?.asset ?? position.token0);
    throw new TriptychError(
      "UNPRICED",
      "The oracle has no fresh price for a token of this position; it can only be closed for now",
      { token },
    );
  }
  if (poolResult && !poolResult.ok) throw poolResult.error;
  const outsideDebts = await Promise.all(
    position.debts
      .filter((d) => d.assets > 0n && !sameToken(d.asset, position.token0) && !sameToken(d.asset, position.token1))
      .map(async (d) => {
        const market = markets.find((m) => sameToken(m.asset, d.asset));
        if (!market)
          throw new TriptychError("UNPRICED", "A debt of this position has no market to price it", { token: d.asset });
        return {
          assets: d.assets,
          priceWad: market.priceWad,
          decimals: market.decimals,
          sigmaWad: await client.tokenSigmaWad(d.asset),
        };
      }),
  );
  const base = {
    position,
    pairView,
    markets,
    decimals0,
    decimals1,
    context: { position, pairView, decimals0, decimals1, outsideDebts },
  };
  return poolResult ? { ...base, pool: poolResult.pool } : base;
}

/** A position's numbers at one moment. `…Wad` values are 1e18 fixed point; USD is at oracle prices */
export interface PositionState {
  liquidity: bigint;
  /** Position size */
  collateralUsdWad: bigint;
  debtUsdWad: bigint;
  /** Size less debt */
  marginUsdWad: bigint;
  /** Size over margin (0 without margin) */
  leverage: number;
  /** Health at the liquidation check: above 1e18 is safe; {@link NO_DEBT_HEALTH_WAD} without debt */
  healthWad: bigint;
  /** Each debt in the pair's tokens, in token units */
  debt0: bigint;
  debt1: bigint;
  /** Passes the contract's health check */
  allowed: boolean;
  /** Also keeps a 2% buffer above the liquidation line */
  withinMargin: boolean;
  /**
   * Where it gets liquidated, as pool prices in token1 per token0 (the other token's USD price held fixed); an end
   * is undefined when it survives any move that way. Absent without debt
   */
  liquidation?: { lowerPrice?: number; upperPrice?: number };
}

/** What an edit does to a position */
export interface EditIntentPreview {
  token0: Address;
  token1: Address;
  before: PositionState;
  after: PositionState;
}

/**
 * The moving token's USD liquidation prices as pool prices, lower first. `inQuote` turns token1-per-token0 into the
 * quote wanted
 */
export function liquidationPoolPrices(
  moving: "token0" | "token1",
  lowerWad: bigint | undefined,
  upperWad: bigint | undefined,
  pair: { price0Wad: bigint; price1Wad: bigint },
  inQuote: (token1PerToken0: number) => number = (p) => p,
): { lowerPrice?: number; upperPrice?: number } {
  const prices = core.liquidationPoolPrices({
    moving,
    lowerWad: lowerWad?.toString(),
    upperWad: upperWad?.toString(),
    price0Wad: pair.price0Wad.toString(),
    price1Wad: pair.price1Wad.toString(),
  });
  const known = [prices.atLower, prices.atUpper].filter((p) => p !== undefined).map(inQuote);
  if (known.length === 2) return { lowerPrice: Math.min(...known), upperPrice: Math.max(...known) };
  const now = inQuote(prices.now);
  return known[0] === undefined ? {} : known[0] < now ? { lowerPrice: known[0] } : { upperPrice: known[0] };
}

/** The numbers of the position in `state`, with its liquidation prices as pool prices */
export function stateOf(c: EditContext, state: EditState): PositionState {
  const p: EditPreview = previewState(c, state);
  return {
    liquidity: p.liquidity,
    collateralUsdWad: p.collateralUsdWad,
    debtUsdWad: p.debtUsdWad,
    marginUsdWad: p.marginUsdWad,
    leverage: p.leverage,
    healthWad: p.healthWad,
    debt0: state.debt0,
    debt1: state.debt1,
    allowed: p.allowed,
    withinMargin: p.withinMargin,
    liquidation: p.moving && liquidationPoolPrices(p.moving, p.lowerWad, p.upperWad, c.pairView),
  };
}

/** The before and after of an edit, and the warnings its outcome earns */
export function editPreview(c: EditContext, after: EditState): { preview: EditIntentPreview; warnings: Warning[] } {
  const preview = {
    token0: c.position.token0,
    token1: c.position.token1,
    before: stateOf(c, currentState(c)),
    after: stateOf(c, after),
  };
  const warnings: Warning[] = [];
  if (!preview.after.allowed)
    warnings.push({ code: "WOULD_REVERT", message: "The position would fail the health check after this" });
  else if (!preview.after.withinMargin)
    warnings.push({
      code: "ABOVE_SAFE_LEVERAGE",
      message: "This leaves less than a 2% buffer above the liquidation line",
    });
  return { preview, warnings };
}
