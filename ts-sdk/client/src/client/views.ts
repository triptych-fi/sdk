import type { BaseClient } from "./base";

/** A pair as the lens reads it: oracle prices, each token's σ, the liquidation penalty */
export type PairView = Awaited<ReturnType<BaseClient["pair"]>>;
/** A lending market as the lens reads it */
export type MarketView = Awaited<ReturnType<BaseClient["markets"]>>[number];
/** A position as the lens reads it: range, liquidity, owed fees, debts */
export type PositionView = Awaited<ReturnType<BaseClient["position"]>>;
