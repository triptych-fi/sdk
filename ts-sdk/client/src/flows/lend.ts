import * as core from "@triptych-fi/sdk-core";

/** What withdrawing a whole deposit can take now */
export interface WithdrawAll {
  /** Shares to burn */
  shares: bigint;
  /** What comes out, at most the market's cash */
  out: bigint;
  /** What stays supplied because the market's cash is lent out */
  left: bigint;
}

/**
 * Withdrawing a whole deposit (`shares` worth `assets`) when the market can pay out `maxRedeemAssets`: all of it when its
 * cash covers it, else a little (0.1%) under the cash, as interest accrues while the wallet signs
 */
export function withdrawAll(deposit: { assets: bigint; shares: bigint; maxRedeemAssets: bigint }): WithdrawAll {
  const w = core.withdrawAll(deposit.assets.toString(), deposit.shares.toString(), deposit.maxRedeemAssets.toString());
  return { shares: BigInt(w.shares), out: BigInt(w.out), left: BigInt(w.left) };
}
