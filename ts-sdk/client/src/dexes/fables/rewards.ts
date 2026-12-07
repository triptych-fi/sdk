import type { Hex } from "viem";
import { uniswapV4StateViewAbi } from "../../abis";
import type { BaseClient } from "../../client";
import type { V4PoolKey } from "../types";
import { v4PoolId } from "../uniswap-v4";
import { type FablesPoolRewards, fablesPerWeek, fablesPoolRewards } from "./emissions";

/**
 * Where Fables publishes each week's budget (`{week}.json`). It sends no CORS headers: an app in a browser passes its
 * own proxy of this folder instead
 */
export const FABLES_BUDGET_URL = "https://www.fables.fi/api/budget";

const WEEK_SECONDS = 7 * 86_400;

/** A pool's line of Fables' weekly budget */
export interface FablesPoolBudget {
  /** FABLES (base units) this week to the pool's stakers, after Fables' caps; undefined for a pool without a budget */
  perWeek?: bigint;
  /** The staked depth (token1, raw units) at which the pool earns its whole budget */
  refDepth1?: number;
  /** USD of incentives voters put on the pool this week */
  incentivesUsd?: number;
}

/** Fables' budget for a week: what each pool's stakers are paid, and the FABLES price it was set at */
export interface FablesBudget {
  /** The week (unix time / 7 days) the file is for; undefined when no file could be read */
  week?: number;
  /** FABLES' USD price the budget was set at; null when the file doesn't say */
  priceUsd: number | null;
  /** By pool id, lowercase */
  pools: ReadonlyMap<string, FablesPoolBudget>;
}

interface BudgetFile {
  refDepth?: Record<string, string>;
  lpBudgets?: Record<string, string>;
  meta?: { fablesUsd1e18?: string; pools?: { poolId: string; bribesUsd1e18?: string }[] };
}

/** A whole number of base units from the file's text; undefined when it isn't one */
function baseUnits(text: string): bigint | undefined {
  try {
    return BigInt(text);
  } catch {
    const value = Number(text);
    return Number.isFinite(value) && value >= 0 ? BigInt(Math.round(value)) : undefined;
  }
}

function parseBudget(week: number, file: BudgetFile): FablesBudget {
  const pools = new Map<string, FablesPoolBudget>();
  const line = (id: string) => {
    const key = id.toLowerCase();
    const found = pools.get(key) ?? {};
    pools.set(key, found);
    return found;
  };
  for (const [id, depth] of Object.entries(file.refDepth ?? {})) line(id).refDepth1 = Number(depth);
  for (const [id, budget] of Object.entries(file.lpBudgets ?? {})) line(id).perWeek = baseUnits(budget);
  for (const pool of file.meta?.pools ?? []) line(pool.poolId).incentivesUsd = Number(pool.bribesUsd1e18 ?? 0) / 1e18;
  const price = Number(file.meta?.fablesUsd1e18 ?? Number.NaN) / 1e18;
  return { week, priceUsd: price > 0 ? price : null, pools };
}

/**
 * This week's budget file, or last week's while this one isn't out. Empty (no pools) while neither can be read: the
 * pools then fall back to their on-chain vote share, with no reference depth
 */
export async function fetchFablesBudget(
  options: { url?: string; now?: number; signal?: AbortSignal } = {},
): Promise<FablesBudget> {
  const week = Math.floor((options.now ?? Date.now() / 1000) / WEEK_SECONDS);
  for (const w of [week, week - 1]) {
    const file = await fetch(`${options.url ?? FABLES_BUDGET_URL}/${w}.json`, { signal: options.signal })
      .then((response) => (response.ok ? (response.json() as Promise<BudgetFile>) : undefined))
      .catch(() => undefined);
    if (file?.refDepth) return parseBudget(w, file);
  }
  return { priceUsd: null, pools: new Map() };
}

/** A Fables pool as the chain has it: its price, its liquidity in range, and what it pays its stakers */
export interface FablesPoolState extends FablesPoolRewards {
  id: Hex;
  sqrtPriceX96: bigint;
  tick: number;
  /** All the pool's liquidity in range */
  liquidity: bigint;
}

/** A Fables pool's price, liquidity and rewards now. Undefined on a chain without Fables' emission stream */
export async function fablesPoolState(client: BaseClient, key: V4PoolKey): Promise<FablesPoolState | undefined> {
  const id = v4PoolId(key);
  const stateView = { address: client.deployment.external.uniswapV4StateView, abi: uniswapV4StateViewAbi } as const;
  const [rewards, [sqrtPriceX96, tick], liquidity] = await Promise.all([
    fablesPoolRewards(client, key),
    client.publicClient.readContract({ ...stateView, functionName: "getSlot0", args: [id] }),
    client.publicClient.readContract({ ...stateView, functionName: "getLiquidity", args: [id] }),
  ]);
  return rewards && { ...rewards, id, sqrtPriceX96, tick, liquidity };
}

/** What `fablesPoolStateOf` takes of the indexer's `FablesPoolNow`: large numbers as decimal strings */
export interface FablesPoolRead {
  sqrtPriceX96: string;
  tick: number;
  liquidity: string;
  claimFeeBps: number;
  shareWad: string;
  epoch: string;
  budget: string;
}

/**
 * The same state from the indexer's reading of the pool (`indexer.fablesPools()`), with no request to the chain: at
 * most half a minute old, which a rate that moves once a week and an in-range depth read every few minutes allow
 */
export function fablesPoolStateOf(id: Hex, pool: FablesPoolRead): FablesPoolState {
  const shareWad = BigInt(pool.shareWad);
  return {
    id,
    sqrtPriceX96: BigInt(pool.sqrtPriceX96),
    tick: pool.tick,
    liquidity: BigInt(pool.liquidity),
    perWeek: fablesPerWeek(BigInt(pool.budget), shareWad),
    shareWad,
    epoch: BigInt(pool.epoch),
    claimFeeBps: pool.claimFeeBps,
  };
}
