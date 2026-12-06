import type { Address } from "viem";
import type { BaseClient } from "../../client";
import { TriptychError, type Warning } from "../../errors";
import { currentState, repayPlan, repayPull, repayState } from "../../flows";
import { minBigInt, sameToken } from "../../router";
import { type EditIntentPreview, editPreview, loadPosition } from "../position";
import { type Payment, type Prepared, prepared } from "../prepared";
import type { Native, PositionArgs } from "./args";
import { nativeOf, split } from "./shared";

/** What `repay` takes */
export interface RepayArgs extends PositionArgs, Native {
  /** What to repay from the wallet: `{ token, amount }` (one or several), or "all" for every debt in the position's tokens */
  repay: Payment | readonly Payment[] | "all";
  /**
   * ETH left in the wallet for gas when repaying in ETH: a payoff never takes it. Default
   * {@link DEFAULT_GAS_RESERVE}, enough for an L2 transaction; raise it on Ethereum mainnet
   */
  gasReserve?: bigint;
}

/** ETH a repayment in ETH leaves for gas by default: 0.00005 ETH */
const DEFAULT_GAS_RESERVE = 50_000_000_000_000n;

/** A repayment's preview: the edit, and what the wallet pays */
export interface RepayPreview extends EditIntentPreview {
  /**
   * What is taken from the wallet, in token units. Paying a debt off takes 0.1% more than the debt, since it grows
   * every second; whatever is not needed comes back in the same transaction
   */
  pay0: bigint;
  pay1: bigint;
}

/**
 * Prepares repaying a position's debt from the wallet: the same liquidity, less debt, so lower leverage.
 *
 * @example
 * const repaid = await repay(triptych, { account, id: 42n, repay: "all" });
 * for (const approval of repaid.approvals) await triptych.waitFor(await approval.send(wallet));
 * await repaid.send(wallet);
 *
 * @throws TriptychError `POSITION_NOT_FOUND`, `UNPRICED`, `INVALID_INPUT`, `NOTHING_TO_DO` when there is no such debt
 */
export async function repay(client: BaseClient, args: RepayArgs): Promise<Prepared<RepayPreview>> {
  const { position, context } = await loadPosition(client, args.account, args.id, { withPool: false });
  const debts = currentState(context);
  const [want0, want1] =
    args.repay === "all"
      ? [debts.debt0, debts.debt1]
      : split(args.repay, position.token0, position.token1, "repayment");
  const [repay0, repay1] = [minBigInt(want0, debts.debt0), minBigInt(want1, debts.debt1)];
  if (repay0 === 0n && repay1 === 0n)
    throw new TriptychError("NOTHING_TO_DO", "The position has no such debt to repay");
  const native = nativeOf(client, args.payNative);
  const reserve = args.gasReserve ?? DEFAULT_GAS_RESERVE;
  const readSide = async (token: Address, want: bigint, debt: bigint) => {
    if (want === 0n)
      return { token, isNative: false, pay: 0n, balance: 0n, allowance: undefined as bigint | undefined };
    const isNative = sameToken(token, native);
    const [balance, allowance] = await Promise.all([
      isNative ? client.publicClient.getBalance({ address: args.account }) : client.balanceOf(token, args.account),
      isNative ? undefined : client.approvedAllowance(token, args.account),
    ]);
    const available = isNative ? (balance > reserve ? balance - reserve : 0n) : balance;
    return { token, isNative, pay: repayPull(want, debt, available), balance, allowance };
  };
  const [side0, side1] = await Promise.all([
    readSide(position.token0, repay0, debts.debt0),
    readSide(position.token1, repay1, debts.debt1),
  ]);
  const [pay0, pay1] = [side0.pay, side1.pay];
  const { plan, value } = repayPlan(position, pay0, pay1, native);
  const active = [side0, side1].filter((s) => s.pay > 0n);
  const pulls = active
    .filter((s) => !s.isNative)
    .map(({ token, pay, allowance }) => ({ token, amount: pay, allowance }));
  const balanceWarnings: Warning[] = active
    .filter((s) => s.balance < s.pay)
    .map((s) => ({
      code: "INSUFFICIENT_BALANCE",
      message: `The account holds less ${s.isNative ? "ETH" : s.token} than this pays (${s.balance} of ${s.pay})`,
    }));
  const { preview, warnings } = editPreview(context, repayState(context, repay0, repay1));
  return prepared(client, {
    preview: { ...preview, pay0, pay1 },
    warnings: [...warnings, ...balanceWarnings],
    plan,
    value,
    pulls,
    account: args.account,
    options: { nativeOut: true },
  });
}
