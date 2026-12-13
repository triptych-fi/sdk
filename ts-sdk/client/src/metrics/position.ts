import * as core from "@triptych-fi/sdk-core";

/** How a pair is priced at its pool: the quote token at its market's USD price, the other as the pool implies */
export interface PoolPricing {
  poolSqrtPriceX96: bigint;
  /** The token priced by its market (the pair's quote) */
  quote: "token0" | "token1";
  /** Its USD price (WAD) */
  quotePriceWad: bigint;
  decimals0: number;
  decimals1: number;
}

/** What a mark values: a position's range, liquidity, debts and fees owed (token units) */
export interface MarkInput {
  sqrtPaX96: bigint;
  sqrtPbX96: bigint;
  liquidity: bigint;
  /** Debt in each pair token */
  debt0: bigint;
  debt1: bigint;
  feesOwed0: bigint;
  feesOwed1: bigint;
  /** Debts outside the pair (a liquid token, as WETH on NVDA/USDG), each at its market's USD price */
  outsideDebts?: readonly OutsideDebt[];
}

/** A debt in a token outside the pair, with its market's price */
export interface OutsideDebt {
  assets: bigint;
  priceWad: bigint;
  decimals: number;
}

/** A position valued at its pool's price (USD in WAD) */
export interface PositionMark {
  price0Wad: bigint;
  price1Wad: bigint;
  /** The liquidity's token amounts at the pool price */
  amount0: bigint;
  amount1: bigint;
  sizeUsdWad: bigint;
  debtUsdWad: bigint;
  /** Size less debt; negative once the debt is worth more */
  equityUsdWad: bigint;
  feesUsdWad: bigint;
}

const corePricing = (p: PoolPricing): core.PoolPricing => ({
  poolSqrtPriceX96: p.poolSqrtPriceX96.toString(),
  quote: p.quote,
  quotePriceWad: p.quotePriceWad.toString(),
  decimals0: p.decimals0,
  decimals1: p.decimals1,
});

const corePosition = (p: MarkInput): core.MarkedPosition => ({
  sqrtPaX96: p.sqrtPaX96.toString(),
  sqrtPbX96: p.sqrtPbX96.toString(),
  liquidity: p.liquidity.toString(),
  debt: { token0: p.debt0.toString(), token1: p.debt1.toString() },
  feesOwed: { token0: p.feesOwed0.toString(), token1: p.feesOwed1.toString() },
  outsideDebts: (p.outsideDebts ?? []).map((d) => ({
    assets: d.assets.toString(),
    price: { priceWad: d.priceWad.toString(), decimals: d.decimals },
  })),
});

/** The position valued at its pool's price: what the app shows as size and equity (risk stays at the oracle) */
export function markPosition(pricing: PoolPricing, position: MarkInput): PositionMark {
  const m = core.markPosition({ pricing: corePricing(pricing), position: corePosition(position) });
  return {
    price0Wad: BigInt(m.price0Wad),
    price1Wad: BigInt(m.price1Wad),
    amount0: BigInt(m.amount0),
    amount1: BigInt(m.amount1),
    sizeUsdWad: BigInt(m.sizeUsdWad),
    debtUsdWad: BigInt(m.debtUsdWad),
    equityUsdWad: BigInt(m.equityUsdWad),
    feesUsdWad: BigInt(m.feesUsdWad),
  };
}

/** `amount0` and `amount1` in USD (WAD) at the pool's price, e.g. an entry's margin at its block's price */
export function valueAtPool(pricing: PoolPricing, amount0: bigint, amount1: bigint): bigint {
  return BigInt(
    core.valueAtPool({
      pricing: corePricing(pricing),
      amounts: { token0: amount0.toString(), token1: amount1.toString() },
    }),
  );
}

/** What closing the position now sends back at the pool's price (the close's own estimate); slippage not counted */
export function markReceive(
  pricing: PoolPricing,
  position: MarkInput,
  swapFeeWad: bigint,
): { amount0: bigint; amount1: bigint; usd: bigint } {
  const r = core.markReceive({
    pricing: corePricing(pricing),
    position: corePosition(position),
    swapFeeWad: swapFeeWad.toString(),
  });
  return { amount0: BigInt(r.amount0), amount1: BigInt(r.amount1), usd: BigInt(r.usdWad) };
}
