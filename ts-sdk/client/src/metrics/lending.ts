import * as core from "@triptych-fi/sdk-core";
import type { Address } from "viem";
import { usdValue } from "./prices";

/** What `marketTotals` reads of a lending market; a market from `client.markets()` has all of it */
export interface LendingMarket {
  /** What lenders have supplied, in the token's units */
  supplyAssets: bigint;
  borrowAssets: bigint;
  /** What is left to borrow or withdraw */
  cash: bigint;
  decimals: number;
  /** The token's USD price (WAD) */
  priceWad: bigint;
  supplyAprWad: bigint;
  borrowAprWad: bigint;
}

/** Lending markets added up (USD, WAD) */
export interface MarketTotals<M> {
  suppliedUsdWad: bigint;
  borrowedUsdWad: bigint;
  /** Left to borrow or withdraw */
  availableUsdWad: bigint;
  /** Borrowed over supplied (WAD, 1e18 = all) */
  utilizationWad: bigint;
  /** The market that pays lenders the most (the first on a tie); undefined when none pays */
  best: M | undefined;
  /** That market's supply APR; 0 when none pays */
  bestSupplyAprWad: bigint;
  /** The highest APR borrowers pay */
  maxBorrowAprWad: bigint;
}

/**
 * Lending markets as one line, at their prices: a DEX's markets for its card, one token's markets across DEXes, or all
 * of them for a page's header
 */
export function marketTotals<M extends LendingMarket>(markets: readonly M[]): MarketTotals<M> {
  const total = core.marketTotals({
    markets: markets.map((m) => ({
      supplyAssets: m.supplyAssets.toString(),
      borrowAssets: m.borrowAssets.toString(),
      cash: m.cash.toString(),
      decimals: m.decimals,
      priceWad: m.priceWad.toString(),
      supplyAprWad: m.supplyAprWad.toString(),
      borrowAprWad: m.borrowAprWad.toString(),
    })),
  });
  return {
    suppliedUsdWad: BigInt(total.suppliedUsdWad),
    borrowedUsdWad: BigInt(total.borrowedUsdWad),
    availableUsdWad: BigInt(total.availableUsdWad),
    utilizationWad: BigInt(total.utilizationWad),
    best: total.bestSupply === undefined || total.bestSupply === null ? undefined : markets[total.bestSupply],
    bestSupplyAprWad: BigInt(total.bestSupplyAprWad),
    maxBorrowAprWad: BigInt(total.maxBorrowAprWad),
  };
}

/** What valuing a deposit reads of its market */
export interface LenderMarket {
  asset: Address;
  decimals: number;
  priceWad: bigint;
  supplyAprWad: bigint;
  /** Set when the price is a stale feed's last answer (a closed stock market) */
  lastClose?: unknown;
}

/**
 * A deposit's USD value (WAD): as the lens values it, or at the market's price when that is a stale feed's last answer
 * (the lens cannot value a deposit while its feed is stale)
 */
export function lenderValueUsdWad(
  lender: { assets: bigint; valueUsdWad: bigint },
  market: Pick<LenderMarket, "decimals" | "priceWad" | "lastClose"> | undefined,
): bigint {
  return market?.lastClose ? usdValue(lender.assets, market.decimals, market.priceWad) : lender.valueUsdWad;
}

/** A lender's deposits added up (USD, WAD) */
export interface LenderTotals {
  /** Supplied, interest included */
  suppliedUsdWad: bigint;
  /** What it earns in a year at today's rates */
  yearlyUsdWad: bigint;
  /** The value-weighted average of its markets' supply APRs (WAD) */
  aprWad: bigint;
}

/**
 * A lender's deposits in one lending deployment as one line: `lenders` from `client.lender(account)`, `markets` from
 * `client.markets()`. A deposit whose market is not in `markets` counts at the lens's value and earns nothing
 */
export function lenderTotals(
  lenders: readonly { asset: Address; assets: bigint; valueUsdWad: bigint }[],
  markets: readonly LenderMarket[],
): LenderTotals {
  const total = core.lenderTotals({
    supplies: lenders.map((lender) => {
      const market = markets.find((m) => m.asset.toLowerCase() === lender.asset.toLowerCase());
      return {
        valueUsdWad: lenderValueUsdWad(lender, market).toString(),
        aprWad: (market?.supplyAprWad ?? 0n).toString(),
      };
    }),
  });
  return {
    suppliedUsdWad: BigInt(total.suppliedUsdWad),
    yearlyUsdWad: BigInt(total.yearlyUsdWad),
    aprWad: BigInt(total.aprWad),
  };
}
