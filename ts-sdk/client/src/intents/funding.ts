import { type Address, erc20Abi } from "viem";
import type { BaseClient } from "../client";
import type { Warning } from "../errors";
import { sameToken } from "../router";
import type { Payment } from "./prepared";

interface Funding {
  /** Tokens the router pulls and, when there is an account, what the token lets Permit2 or the router move */
  pulls: { token: Address; amount: bigint; allowance?: bigint }[];
  warnings: Warning[];
}

/**
 * The approvals and balance warnings of what an intent pays: one batched read of each token's allowances and balance
 * for `account` (ETH's balance for the `native` token). Without an account, every pull is listed and nothing is checked
 */
export async function funding(
  client: BaseClient,
  account: Address | undefined,
  payments: readonly Payment[],
  native: Address | undefined,
): Promise<Funding> {
  const paid = payments.filter((p) => p.amount > 0n);
  if (!account) return { pulls: paid.filter((p) => !sameToken(p.token, native)), warnings: [] };
  const { publicClient } = client;
  const read = await Promise.all(
    paid.map(async (p) => {
      const isNative = sameToken(p.token, native);
      const [balance, allowance] = await Promise.all([
        isNative
          ? publicClient.getBalance({ address: account })
          : publicClient.readContract({ address: p.token, abi: erc20Abi, functionName: "balanceOf", args: [account] }),
        // The larger of what Permit2 and the router itself may move: either lets the router pull
        isNative ? undefined : client.approvedAllowance(p.token, account),
      ]);
      return { ...p, isNative, balance, allowance };
    }),
  );
  return {
    pulls: read.filter((p) => !p.isNative).map(({ token, amount, allowance }) => ({ token, amount, allowance })),
    warnings: read
      .filter((p) => p.balance < p.amount)
      .map((p) => ({
        code: "INSUFFICIENT_BALANCE" as const,
        message: `The account holds less ${p.isNative ? "ETH" : p.token} than this pays (${p.balance} of ${p.amount})`,
      })),
  };
}
