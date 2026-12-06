import { type Address, zeroAddress } from "viem";
import { fablesAdapterAbi } from "../abis";
import type { BaseClient } from "../client";
import { loadCore } from "../client";
import {
  type FablesSettlement,
  fablesRouterSettles,
  fablesSettlement,
  type ProofsUrl,
  positionPool,
  rewardsState,
  settleFablesRewards,
  venueOf,
} from "../dexes";
import { TriptychError, type Warning } from "../errors";
import { buildClosePlan, estimateReceive, poolAmounts, poolValuedMarkets } from "../flows";
import { type RouterPlan, sameToken } from "../router";
import { type Prepared, prepared } from "./prepared";
import { quoterFor, type Routing, withBestRoutes } from "./routes";
import { DEFAULT_SLIPPAGE_BPS, slippageOf } from "./slippage";

/** What `closePosition` takes */
export interface ClosePositionArgs extends Routing {
  /** The position's owner: the wallet that will send */
  account: Address;
  /** The position id */
  id: bigint;
  /** Slippage tolerance in basis points. Default 50 (0.5%) */
  slippageBps?: bigint;
  /** Receive wrapped-native proceeds (WETH) as ETH (default). False sends WETH */
  receiveNative?: boolean;
  /** Fables: where to read Fables' proofs, as `claimRewards` takes it (a browser passes a proxy) */
  proofsUrl?: ProofsUrl;
}

/** What closing pays out. Token amounts are in token units, at the pool's price now */
export interface ClosePreview {
  token0: Address;
  token1: Address;
  /** What the position's liquidity redeems for */
  redeem0: bigint;
  redeem1: bigint;
  /** Fees owed, paid out with the close */
  fees0: bigint;
  fees1: bigint;
  /** The debts repaid */
  debts: { asset: Address; assets: bigint }[];
  /** What reaches the wallet after the debts, before slippage: an estimate, since a swap may pay a debt */
  receive0: bigint;
  receive1: bigint;
  /** Whether a token of the pair has no fresh oracle price (the close still works; USD values are unknown) */
  unpriced: boolean;
  /**
   * Fables: rewards the position has earned, paid to its owner with the close. `settling`: FABLES Fables settled to the
   * position, claimed into it first and paid too (before the protocol's cut, as `ClaimRewardsPreview.settling`); FABLES
   * Fables settles to the position later is claimed with `claimRewards`
   */
  rewards?: { token: Address; amount: bigint; settling: bigint };
}

/**
 * Prepares closing a position entirely: collects its fees, redeems all its liquidity, swaps into any debt the payout
 * cannot cover, repays every debt, and sends the rest to the owner. Nothing is signed until `send`.
 *
 * @example
 * const close = await closePosition(triptych, { account, id: 42n });
 * console.log(close.preview.receive0, close.preview.receive1);
 * const hash = await close.send(wallet);
 *
 * @throws TriptychError `POSITION_NOT_FOUND` when `account` holds none of position `id`, `INVALID_INPUT`
 */
export async function closePosition(client: BaseClient, args: ClosePositionArgs): Promise<Prepared<ClosePreview>> {
  const slippageBps = slippageOf(args.slippageBps, DEFAULT_SLIPPAGE_BPS);
  // Start pool & rewards lookups in RT 1 alongside getPositions + getMarkets; defer errors until units > 0 is checked
  const poolPromise = positionPool(client, args.id, zeroAddress, zeroAddress).then(
    (pool) => ({ ok: true as const, pool }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  const rewardsPromise = rewardsState(client, args.account, args.id).then(
    (rewards) => ({ ok: true as const, rewards }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  const settlePromise = closeSettlement(client, args);

  const [, read, markets] = await Promise.all([
    loadCore(),
    client.positionsOrUnpriced(args.account, [args.id]),
    client.markets(),
  ]);
  const position = read.priced[0] ?? read.unpriced[0];
  if (!position || position.units === 0n) {
    throw new TriptychError("POSITION_NOT_FOUND", "The account holds no such position in this deployment", {
      account: args.account,
      id: String(args.id),
    });
  }
  const [poolResult, rewardsResult, settle] = await Promise.all([poolPromise, rewardsPromise, settlePromise]);
  if (!poolResult.ok) throw poolResult.error;
  if (!rewardsResult.ok) throw rewardsResult.error;
  const pool = poolResult.pool;
  const staking = rewardsResult.rewards;
  const priced = poolValuedMarkets(markets, position);
  const base = { slippageBps, swapFeeWad: pool.swapFeeWad, route: pool.route };
  const settlement = settle.settlement;
  const before = settlement
    ? (plan: RouterPlan) => settleFablesRewards(plan, position.id, settlement.args[2], settlement.args[3])
    : undefined;
  const plan = await withBestRoutes(
    base,
    (c) => buildClosePlan(position, priced, c, before),
    quoterFor(client, pool, args, slippageBps),
  );
  const warnings = settle.warnings;

  const redeem = poolAmounts(position);
  const receive = estimateReceive(position, priced, pool.swapFeeWad);
  const preview: ClosePreview = {
    token0: position.token0,
    token1: position.token1,
    redeem0: redeem.amount0,
    redeem1: redeem.amount1,
    fees0: position.feesOwed0,
    fees1: position.feesOwed1,
    debts: position.debts.filter((d) => d.assets > 0n).map((d) => ({ asset: d.asset, assets: d.assets })),
    receive0: receive.amount0,
    receive1: receive.amount1,
    unpriced: read.priced.length === 0,
    rewards:
      staking && (staking.rewards > 0n || settlement)
        ? {
            token: staking.rewardToken,
            amount: staking.rewards,
            settling: settlement?.unclaimed ?? 0n,
          }
        : undefined,
  };
  // WETH among the pair or the debts comes back as ETH, unless the caller asks for WETH
  const weth = client.deployment.external.weth;
  const tokens = [position.token0, position.token1, ...position.debts.map((d) => d.asset)];
  const nativeOut = args.receiveNative !== false && tokens.some((token) => sameToken(token, weth));
  return prepared(client, {
    preview,
    warnings,
    plan,
    value: 0n,
    account: args.account,
    options: { nativeOut, authorize: "positions" },
  });
}

/** Fables, on a router that settles: the position's leaf to claim first, or a warning when the proofs can't be read */
async function closeSettlement(
  client: BaseClient,
  args: ClosePositionArgs,
): Promise<{ settlement?: FablesSettlement; warnings: Warning[] }> {
  if (venueOf(client) !== "fables" || !(await fablesRouterSettles(client))) return { warnings: [] };
  try {
    const account = await client.publicClient.readContract({
      address: client.deployment.contracts.adapter,
      abi: fablesAdapterAbi,
      functionName: "accountOf",
      args: [args.id],
    });
    return { settlement: await fablesSettlement(client, account, args.proofsUrl), warnings: [] };
  } catch {
    const message =
      "Fables' proofs can't be read: this close pays only the FABLES that already reached the position, the rest stays claimable";
    return { warnings: [{ code: "PROOFS_UNAVAILABLE", message }] };
  }
}
