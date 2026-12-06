import type { Account, Address, Chain, ContractFunctionReturnType, Hex, Transport, WalletClient } from "viem";
import type { triptychLensAbi } from "../abis";

/**
 * What a wallet signs for the router when it sends for itself: "exact" is what the action takes, ending at its
 * deadline, so nothing is left after it; "standing" is no limit for 30 days (or the client's `standingSeconds`), so
 * later actions ask for nothing
 */
export type PermitMode = "exact" | "standing";

/** A wallet client with an account and a chain, as a connected wallet provides */
export type TriptychWallet = WalletClient<Transport, Chain, Account>;

/**
 * One contract call as plain data: what any sender carries, whether a wallet's transaction, one entry of a smart
 * account's batch, or a wallet's `sendCalls`
 */
export interface Call {
  to: Address;
  data: Hex;
  /** Native ETH sent with it */
  value?: bigint;
}

/** Options controlling how a `RouterPlan` is executed (deadline, native ETH wrapping/unwrapping, authorization, Permit2) */
export interface ExecuteOptions {
  /** Seconds from now the transaction may still execute (default 20 minutes) */
  deadlineSeconds?: number;
  /** Send swept WETH back as native ETH */
  nativeOut?: boolean;
  /** Native ETH sent with the call; the router wraps it to WETH */
  value?: bigint;
  /**
   * Makes the router the account's operator in the same transaction when it isn't one yet: the wallet signs
   * `SetOperator` (free) and AUTHORIZE runs first. "lending": the market manager (withdrawals); "positions": the
   * position manager (borrows, redeems, fees)
   */
  authorize?: "lending" | "positions";
  /**
   * What the wallet signs so the router can take the tokens the plan pulls, through Permit2 (free, in the same
   * transaction): "exact" (default) is what the plan takes, ending at its deadline; "standing" is no limit for 30
   * days, so later sends ask for nothing. Nothing is signed for a token the router may already pull enough of. A
   * smart account signs nothing: its allowance is a call in its batch, and "standing" unless this says "exact"
   */
  permit?: PermitMode;
}

/**
 * A feed's last answer while the oracle refuses it (stale between a stock's sessions, or paused): for display. Never a
 * price for borrowing, health or liquidations, which wait for a fresh round.
 */
export interface LastClose {
  priceWad: bigint;
  /** Unix seconds of the round */
  updatedAt: number;
}

/** A position valued at a price the oracle refuses right now (`PositionView.stale`): what doesn't depend on it */
export interface UnpricedPosition {
  account: Address;
  id: bigint;
  adapter: Address;
  pairKey: Hex;
  token0: Address;
  token1: Address;
  sqrtPaX96: bigint;
  sqrtPbX96: bigint;
  poolSqrtPriceX96: bigint;
  inRange: boolean;
  /** The account's balance of the id */
  units: bigint;
  totalUnits: bigint;
  /** The account's share of the position's liquidity */
  liquidity: bigint;
  feesOwed0: bigint;
  feesOwed1: bigint;
  debts: { asset: Address; assets: bigint; borrowAprWad: bigint }[];
  /** The position's liquidation penalty: the highest of its pair's tokens and its debts outside the pair */
  penaltyWad: bigint;
  /** The token the oracle refuses a price for */
  unpricedToken: Address;
}

/** An account's deposit in one lending market, as the lens reports it */
export interface LenderView {
  asset: Address;
  shares: bigint;
  assets: bigint;
  valueUsdWad: bigint;
  /** Shares it can redeem now: all of them, or what the market's cash covers */
  maxRedeem: bigint;
  /** What `maxRedeem` pays out */
  maxRedeemAssets: bigint;
}

/** A lending market as the lens reads it; `lastClose` is set when its price is a stale feed's last answer */
export type MarketRead = ContractFunctionReturnType<typeof triptychLensAbi, "view", "getMarket"> & {
  lastClose?: LastClose;
};
