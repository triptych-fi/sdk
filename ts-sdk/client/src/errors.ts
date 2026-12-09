import { BaseError, ContractFunctionRevertedError } from "viem";

/**
 * Why an intent could not be prepared or sent. Stable strings: match on them, not on messages.
 *
 * - `INVALID_INPUT`: an argument is malformed (same token twice, no margin, leverage under 1, …)
 * - `INVALID_RANGE`: the range is empty or outside what the pool allows
 * - `POOL_NOT_FOUND`: the DEX has no such pool for the pair
 * - `PAIR_NOT_LISTED`: the pair is not enabled as collateral in this deployment
 * - `UNPRICED`: the oracle has no fresh price for a token (`details.token`), so nothing can be borrowed against it now
 * - `POSITION_NOT_FOUND`: the account holds no units of the position
 * - `ACCOUNT_MISMATCH`: the wallet sending is not the account the intent was prepared for
 * - `NOTHING_TO_DO`: the intent would change nothing (no fees to collect, no debt to repay, …)
 * - `REVERTED`: the transaction would revert; `details.errorName` is the contract's error
 * - `INDEXER_UNAVAILABLE`: the indexer, or Fables' proofs file, could not be reached or answered with an error
 *   (`details.status`), or the proofs file is older than the chain's last two roots; nothing on chain is affected,
 *   and every intent works without it
 * - `NO_ROUTE`: no aggregator quoted the swap, or every route it built would revert
 * - `PRICE_MOVED`: the swap, quoted or simulated now, pays less than the minimum asked for (`details.received`)
 * - `UNSAFE_ROUTE`: a built swap would take more than the amount sold or send the wrong ETH: refused, never sent
 * - `INSUFFICIENT_BALANCE`: the wallet holds less than a swap straight to an aggregator sells (`details.balance`), so
 *   it can't be simulated and is refused: fund the wallet, or swap through the router
 * - `REVERTED_ON_CHAIN`: a session key's action was included and reverted (`details.transactionHash`): nothing changed,
 *   and its gas was paid (`details.gasCost`, wei)
 * - `INSUFFICIENT_GAS`: a session key's own address (`details.address`) holds less ETH (`details.balance`, wei) than
 *   an action's gas needs (`details.needed`): send it ETH. Nothing was sent
 * - `SESSION_REFUSED`: the smart account's limits on the session key refuse the action (`details.reason`): it calls
 *   something the key may not, or the key's action cap is used up. Nothing was sent; sending it again changes nothing
 * - `SESSION_EXPIRED`: the session key is past its `details.validUntil`: its owner must approve it again
 * - `SESSION_REVOKED`: the smart account's owner revoked the session key
 */
export type TriptychErrorCode =
  | "INVALID_INPUT"
  | "INVALID_RANGE"
  | "POOL_NOT_FOUND"
  | "PAIR_NOT_LISTED"
  | "UNPRICED"
  | "POSITION_NOT_FOUND"
  | "ACCOUNT_MISMATCH"
  | "NOTHING_TO_DO"
  | "REVERTED"
  | "INDEXER_UNAVAILABLE"
  | "NO_ROUTE"
  | "PRICE_MOVED"
  | "UNSAFE_ROUTE"
  | "INSUFFICIENT_BALANCE"
  | "REVERTED_ON_CHAIN"
  | "INSUFFICIENT_GAS"
  | "SESSION_REFUSED"
  | "SESSION_EXPIRED"
  | "SESSION_REVOKED";

/** The one error type intents throw: a stable `code`, a sentence for people, and JSON-safe `details` */
export class TriptychError extends Error {
  override readonly name = "TriptychError";
  readonly code: TriptychErrorCode;
  readonly details: Record<string, string | number | boolean | undefined>;
  constructor(
    code: TriptychErrorCode,
    message: string,
    details: Record<string, string | number | boolean | undefined> = {},
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.code = code;
    this.details = details;
  }

  /** Plain data, for logs and tools */
  toJSON() {
    return { name: this.name, code: this.code, message: this.message, details: this.details };
  }
}

/** A contract revert as a `TriptychError` (`REVERTED`, with the contract's error name); any other error unchanged */
export function asTriptychError(error: unknown): unknown {
  if (error instanceof TriptychError || !(error instanceof BaseError)) return error;
  const reverted = error.walk((e) => e instanceof ContractFunctionRevertedError);
  if (!(reverted instanceof ContractFunctionRevertedError)) return error;
  const errorName = reverted.data?.errorName ?? reverted.reason ?? "unknown";
  return new TriptychError(
    "REVERTED",
    `The transaction would revert: ${errorName}`,
    { errorName, args: reverted.data?.args?.map(String).join(", ") },
    { cause: error },
  );
}

/**
 * Something the caller should know before sending; the intent is still prepared. Codes:
 *
 * - `WOULD_REVERT`: the position would fail the contract's health check
 * - `ABOVE_SAFE_LEVERAGE`: over the leverage that keeps a 2% buffer above the liquidation line
 * - `OUT_OF_RANGE`: the pool price is outside the range, so the position starts in one token and earns no fees
 * - `LOW_MARKET_CASH`: a borrow or a withdrawal is larger than its market's cash
 * - `INSUFFICIENT_BALANCE`: the account holds less of a token than the intent pays
 * - `PROOFS_UNAVAILABLE`: Fables' proofs file can't be read, so a FABLES claim pays only what already reached the
 *   position, not what Fables settled to it since
 * - `TARGET_NOT_REACHED`: a leverage decrease without a swap stops above its target, the rest of the debt being in a
 *   token the position does not hold
 */
export interface Warning {
  code:
    | "WOULD_REVERT"
    | "ABOVE_SAFE_LEVERAGE"
    | "OUT_OF_RANGE"
    | "LOW_MARKET_CASH"
    | "INSUFFICIENT_BALANCE"
    | "PROOFS_UNAVAILABLE"
    | "TARGET_NOT_REACHED";
  message: string;
}
