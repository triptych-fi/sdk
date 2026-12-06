import type { Address } from "viem";
import type { BaseClient } from "../../client";
import { TriptychError, type Warning } from "../../errors";
import { sameToken } from "../../router";
import type { Payment } from "../prepared";

export const WAD = 10n ** 18n;

/** Token amounts as `{ token, amount }`, one or several, split into the pair's two tokens */
export function split(
  amounts: Payment | readonly Payment[],
  token0: Address,
  token1: Address,
  what: string,
): [bigint, bigint] {
  let amount0 = 0n;
  let amount1 = 0n;
  for (const a of Array.isArray(amounts) ? (amounts as readonly Payment[]) : [amounts as Payment]) {
    if (a.amount < 0n)
      throw new TriptychError("INVALID_INPUT", `A ${what} amount cannot be negative`, { token: a.token });
    if (sameToken(a.token, token0)) amount0 += a.amount;
    else if (sameToken(a.token, token1)) amount1 += a.amount;
    else throw new TriptychError("INVALID_INPUT", `A ${what} is paid in the position's tokens`, { token: a.token });
  }
  return [amount0, amount1];
}

export const nativeOf = (client: BaseClient, payNative: boolean | undefined) =>
  payNative === false ? undefined : client.deployment.external.weth;
export const lowCash = (token: Address): Warning => ({
  code: "LOW_MARKET_CASH",
  message: `The ${token} market cannot lend this much right now`,
});
