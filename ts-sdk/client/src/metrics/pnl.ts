import * as core from "@triptych-fi/sdk-core";
import type { Address } from "viem";
import type { PositionFlow } from "../indexer";
import { sameToken } from "../router";

/** What a position's profit is made of (USD amounts in WAD) */
export interface PnlInput {
  /** Its equity now: size less debt, at the pool price */
  equityUsdWad: bigint;
  /** Fees owed */
  feesUsdWad: bigint;
  /** Rewards earned, claimed and to claim */
  rewardsUsdWad: bigint;
  /** The margin put in at the open, at its block's price */
  openingUsdWad: bigint;
  /** Everything deposited, the open included; undefined when the indexer doesn't have it */
  depositedUsdWad?: bigint;
  /** Everything taken out */
  withdrawnUsdWad: bigint;
}

/** A position's profit or loss */
export interface PositionPnl {
  /** Equity, fees, rewards and what was taken out, less what was put in */
  usdWad: bigint;
  /** Of what was put in, in percent (two decimals, toward zero) */
  pct: number;
  /** What was put in: the deposits, or without them the opening margin */
  entryUsdWad: bigint;
  /** Deposited after the open: 0 unless over a cent and 1% of what was put in */
  addedUsdWad: bigint;
}

/** A position's profit or loss against what was put in */
export function positionPnl(input: PnlInput): PositionPnl {
  const p = core.pnl({
    equityUsdWad: input.equityUsdWad.toString(),
    feesUsdWad: input.feesUsdWad.toString(),
    rewardsUsdWad: input.rewardsUsdWad.toString(),
    openingUsdWad: input.openingUsdWad.toString(),
    depositedUsdWad: input.depositedUsdWad?.toString(),
    withdrawnUsdWad: input.withdrawnUsdWad.toString(),
  });
  return {
    usdWad: BigInt(p.usdWad),
    pct: Number(BigInt(p.pctBps)) / 100,
    entryUsdWad: BigInt(p.entryUsdWad),
    addedUsdWad: BigInt(p.addedUsdWad),
  };
}

/** A reward token's decimals and USD price (WAD); a null price while it can't be read */
export interface RewardPrice {
  decimals: number;
  priceWad: bigint | null;
}

/**
 * The rewards a position's owner has claimed, in USD at today's price (WAD); null while the price can't be read
 * (nothing claimed is always 0)
 */
export function claimedRewardsWad(
  flow: Pick<PositionFlow, "rewardsClaimed"> | undefined,
  reward: RewardPrice,
): bigint | null {
  const claimed = BigInt(flow?.rewardsClaimed ?? "0");
  if (claimed === 0n) return 0n;
  if (reward.priceWad === null) return null;
  return BigInt(core.usdValue(claimed.toString(), reward.decimals, reward.priceWad.toString()));
}

/** The indexer's USD figures (dollars, six decimals kept) in WAD */
const usdToWad = (usd: number): bigint => BigInt(Math.round(usd * 1e6)) * 10n ** 12n;

/** What an open position's PnL reads: its mark, its pair and its ledger from the indexer */
export interface OpenPnlInput {
  /** The position at today's prices; `rewardsUsdWad` is what it can claim, null while unpriced */
  mark: {
    equityUsdWad: bigint;
    feesUsdWad: bigint;
    rewardsUsdWad: bigint | null;
    price0Wad: bigint;
    price1Wad: bigint;
  };
  pair: PairTokens;
  /** The margin put in at the open, at its block's price */
  openingUsdWad: bigint;
  /** Its ledger (`indexer.flows`); without it the PnL is against the opening margin */
  flow?: PositionFlow;
  /** What the rewards it has claimed are worth now (`claimedRewardsWad`); leave out when it earns none */
  claimedRewardsUsdWad?: bigint;
  /** Lending markets, to price the fee of a borrow in a token outside the pair */
  markets?: readonly { asset: Address; decimals: number; priceWad: bigint }[];
}

/**
 * An open position's profit or loss. The fee each borrow charged sits in its debt and stays out of the PnL, as an
 * exchange leaves its opening fee out of an open position's (a closed position's counts it: `closedPnl`). Null while
 * its pending rewards can't be priced
 */
export function openPositionPnl(input: OpenPnlInput): PositionPnl | null {
  const { mark, pair, flow } = input;
  if (mark.rewardsUsdWad === null) return null;
  const priced = (asset: string) => {
    if (sameToken(asset as Address, pair.token0)) return { decimals: pair.decimals0, priceWad: mark.price0Wad };
    if (sameToken(asset as Address, pair.token1)) return { decimals: pair.decimals1, priceWad: mark.price1Wad };
    return input.markets?.find((m) => sameToken(m.asset, asset as Address));
  };
  const p = core.openPnl({
    equityUsdWad: mark.equityUsdWad.toString(),
    feesUsdWad: mark.feesUsdWad.toString(),
    rewardsPendingUsdWad: mark.rewardsUsdWad.toString(),
    rewardsClaimedUsdWad: (input.claimedRewardsUsdWad ?? 0n).toString(),
    borrowFees: (flow?.borrowFees ?? []).flatMap(([asset, amount]) => {
      const token = priced(asset);
      return token ? [{ amount, decimals: token.decimals, priceWad: token.priceWad.toString() }] : [];
    }),
    openingUsdWad: input.openingUsdWad.toString(),
    depositedUsdWad: flow ? usdToWad(flow.depositedUsd).toString() : undefined,
    withdrawnUsdWad: (flow ? usdToWad(flow.withdrawnUsd) : 0n).toString(),
  });
  return {
    usdWad: BigInt(p.usdWad),
    pct: Number(BigInt(p.pctBps)) / 100,
    entryUsdWad: BigInt(p.entryUsdWad),
    addedUsdWad: BigInt(p.addedUsdWad),
  };
}

/** A pair's tokens and decimals */
export interface PairTokens {
  token0: Address;
  token1: Address;
  decimals0: number;
  decimals1: number;
}

/** What a position opened with: the tokens deposited and the pool price right after */
export interface PositionOpening {
  /** Each token deposited and its amount, in the order the indexer lists them */
  deposits: readonly (readonly [Address, bigint])[];
  entrySqrtPriceX96: bigint;
  /** The opening margin's value (WAD) */
  openingUsdWad: bigint;
}

function deposits(pair: PairTokens, opening: PositionOpening): core.Deposit[] {
  return opening.deposits.map(([token, amount]) => ({
    side: sameToken(token, pair.token0) ? "token0" : sameToken(token, pair.token1) ? "token1" : undefined,
    amount: amount.toString(),
  }));
}

/** Both tokens' USD prices at the open: the pool's price then, scaled so the deposits are worth the opening margin */
export function entryUsdPrices(pair: PairTokens, opening: PositionOpening): { usd0: number; usd1: number } | null {
  return (
    core.entryUsdPrices({
      deposits: deposits(pair, opening),
      decimals0: pair.decimals0,
      decimals1: pair.decimals1,
      entrySqrtPriceX96: opening.entrySqrtPriceX96.toString(),
      openingUsdWad: opening.openingUsdWad.toString(),
    }) ?? null
  );
}

/**
 * A holder's token ledger in a position over its life, per pair token (token units): liquidity added and taken out
 * (fees paid out included), and debt taken on less repaid. Net, that is what the holder put in; holding exactly that
 * is what providing liquidity is measured against (LP PnL). Swaps on the way in or out are trades, not liquidity
 * provision, so they stay out (they are in the profit)
 */
export interface TokenFlows {
  added0: bigint;
  added1: bigint;
  removed0: bigint;
  removed1: bigint;
  /** Negative once more was repaid than borrowed (the interest, and each borrow's fee unless left out) */
  borrowedNet0: bigint;
  borrowedNet1: bigint;
}

/**
 * The ledger from the indexer's flow row; null when the row has none (an indexer from before it) or a debt outside the
 * pair, which holding the pair's tokens can't stand in for.
 *
 * `excludeBorrowFees` is for a position still open: its LP PnL then leaves out the fee each borrow charged, as an
 * exchange leaves its opening fee out of an open position's PnL (the fee counts as borrowed, so it costs nothing).
 * Without it the fee is a cost, which is what a closed position's result must show
 */
export function tokenFlows(
  flow: Pick<PositionFlow, "added0" | "added1" | "removed0" | "removed1" | "borrowedNet" | "borrowFees">,
  pair: { token0: Address; token1: Address },
  options: { excludeBorrowFees?: boolean } = {},
): TokenFlows | null {
  if (flow.added0 === undefined || flow.added1 === undefined) return null;
  let borrowedNet0 = 0n;
  let borrowedNet1 = 0n;
  for (const [asset, net] of flow.borrowedNet ?? []) {
    const amount = BigInt(net);
    if (sameToken(asset as Address, pair.token0)) borrowedNet0 += amount;
    else if (sameToken(asset as Address, pair.token1)) borrowedNet1 += amount;
    else if (amount !== 0n) return null;
  }
  // The fee joins the debt without reaching the borrower: counted as borrowed, it costs LP PnL nothing
  for (const [asset, fee] of (options.excludeBorrowFees && flow.borrowFees) || []) {
    if (sameToken(asset as Address, pair.token0)) borrowedNet0 += BigInt(fee);
    else if (sameToken(asset as Address, pair.token1)) borrowedNet1 += BigInt(fee);
  }
  return {
    added0: BigInt(flow.added0),
    added1: BigInt(flow.added1),
    removed0: BigInt(flow.removed0 ?? 0),
    removed1: BigInt(flow.removed1 ?? 0),
    borrowedNet0,
    borrowedNet1,
  };
}

const coreFlows = (f: TokenFlows): core.TokenFlows => ({
  added0: f.added0.toString(),
  added1: f.added1.toString(),
  removed0: f.removed0.toString(),
  removed1: f.removed1.toString(),
  borrowedNet0: f.borrowedNet0.toString(),
  borrowedNet1: f.borrowedNet1.toString(),
});

/**
 * What providing liquidity made against holding the tokens put in (USD), at today's prices: the position's value now
 * (equity, fees owed, rewards claimed and to claim) less what holding its net tokens is worth. That is its fees and
 * rewards, less impermanent loss and interest. Null before any liquidity was added
 */
export function positionVsHold(
  pair: PairTokens,
  flows: TokenFlows,
  now: { valueUsdWad: bigint; price0Wad: bigint; price1Wad: bigint },
): number | null {
  return (
    core.positionVsHold({
      valueUsdWad: now.valueUsdWad.toString(),
      flows: coreFlows(flows),
      decimals0: pair.decimals0,
      decimals1: pair.decimals1,
      price0Wad: now.price0Wad.toString(),
      price1Wad: now.price1Wad.toString(),
    }) ?? null
  );
}

/**
 * Impermanent loss (USD, a loss is positive), at today's prices: what the tokens that went into the liquidity would be
 * worth held, less what the liquidity holds now (`amount0`, `amount1`, fees owed aside). The tokens that went in are
 * those added less those taken out, with `feesPaid` put back: fees collected or compounded, which the ledger counts as
 * taken out and were never principal. Fees, rewards and debt stay out of it, so LP PnL (`positionVsHold`) is fees and
 * rewards, less this and interest. Null before any liquidity was added
 */
export function impermanentLoss(
  pair: PairTokens,
  flows: TokenFlows,
  now: { feesPaid0: bigint; feesPaid1: bigint; amount0: bigint; amount1: bigint; price0Wad: bigint; price1Wad: bigint },
): number | null {
  return (
    core.impermanentLoss({
      flows: coreFlows(flows),
      feesPaid0: now.feesPaid0.toString(),
      feesPaid1: now.feesPaid1.toString(),
      amount0: now.amount0.toString(),
      amount1: now.amount1.toString(),
      decimals0: pair.decimals0,
      decimals1: pair.decimals1,
      price0Wad: now.price0Wad.toString(),
      price1Wad: now.price1Wad.toString(),
    }) ?? null
  );
}

/**
 * What an ended position made against holding the tokens put in to its end (USD): its rewards less what holding its
 * net tokens is worth at the end, its tokens priced through `quote` (a dollar stablecoin) at `quoteUsd`; `exitPrice`
 * is token1 per token0. Null without either price, or before any liquidity was added
 */
export function closedVsHold(
  pair: PairTokens,
  flows: TokenFlows,
  end: { quote: "token0" | "token1"; quoteUsd: number; exitPrice: number; rewardsUsd?: number },
): number | null {
  return (
    core.closedVsHold({
      flows: coreFlows(flows),
      decimals0: pair.decimals0,
      decimals1: pair.decimals1,
      quote: end.quote,
      quoteUsd: end.quoteUsd,
      exitPrice: end.exitPrice,
      rewardsUsd: end.rewardsUsd ?? 0,
    }) ?? null
  );
}

/**
 * What an ended position made (USD): what it paid out, the fees it collected and the rewards it claimed, less what was
 * put in. Rewards count: a staked position earns no swap fees, only rewards. Leave `feesUsd` out when `withdrawnUsd`
 * already holds the fees (a Triptych position's does; a Uniswap position's are collected apart)
 */
export function closedPnl(position: {
  depositedUsd: number;
  withdrawnUsd: number;
  feesUsd?: number;
  rewardsUsd?: number;
}): number {
  return core.closedPnl(position.depositedUsd, position.withdrawnUsd, position.feesUsd ?? 0, position.rewardsUsd ?? 0);
}

/** One debt asset over a position's life */
export interface DebtFlow {
  asset: Address;
  /** Owed now; 0 for a debt since repaid */
  owed: bigint;
  /** Borrowed less repaid */
  netBorrowed: bigint;
  /** What is owed now in USD (WAD) */
  valueUsdWad: bigint;
}

/**
 * The interest a position's debts have cost: per debt, what is owed beyond what was borrowed net (only those that
 * cost something), and all of it in USD at each debt's value now (a debt since repaid counts nothing)
 */
export function interestPaid(debts: readonly DebtFlow[]): {
  usdWad: bigint;
  paid: { asset: Address; amount: bigint }[];
} {
  const r = core.interestPaid({
    debts: debts.map((d) => ({
      owed: d.owed.toString(),
      netBorrowed: d.netBorrowed.toString(),
      valueUsdWad: d.valueUsdWad.toString(),
    })),
  });
  const paid = debts.map((d, i) => ({ asset: d.asset, amount: BigInt(r.paid[i] ?? 0) })).filter((p) => p.amount > 0n);
  return { usdWad: BigInt(r.usdWad), paid };
}

/** A plain liquidity position (no debt): amounts in raw token units, values in USD */
export interface LpInput {
  /** What its liquidity holds now */
  held0: number;
  held1: number;
  /** Fees owed */
  owed0: number;
  owed1: number;
  /** Deposited less withdrawn: what holding would have kept */
  kept0: number;
  kept1: number;
  decimals0: number;
  decimals1: number;
  /** The tokens' USD prices now */
  usd0: number;
  usd1: number;
  /** Rewards earned, claimed and to claim */
  rewardsUsd: number;
  /** Fees already collected, in token units: valued at today's prices against holding */
  collected0: number;
  collected1: number;
  /** Fees already collected, in USD when each was collected: what `pnl` and the fee APR count */
  feesCollectedUsd: number;
  withdrawnUsd: number;
  depositedUsd: number;
  /** Seconds since the open */
  ageSeconds: number;
}

/** A plain liquidity position's value and returns (USD; percentages in percent) */
export interface LpMetrics {
  valueUsd: number;
  owedUsd: number;
  /** Fees collected and owed, and rewards */
  feesEarnedUsd: number;
  /** Value, fees, rewards and withdrawals less deposits */
  pnl: number;
  pnlPct: number;
  /** Against holding what was deposited less withdrawn, every token at today's prices (collected fees included) */
  vsHold: number;
  /** What was earned over what was deposited, a year at this pace */
  feeApr: number;
}

/** A plain liquidity position's value, profit, comparison with holding, and fee APR */
export const lpMetrics = (input: LpInput): LpMetrics => core.lpMetrics(input);
