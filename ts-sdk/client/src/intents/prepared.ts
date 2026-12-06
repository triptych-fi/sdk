import { type Address, encodeFunctionData, erc20Abi, type Hash, maxUint256, type TransactionReceipt } from "viem";
import { assertWalletChain, type BaseClient, type Call, type ExecuteOptions, type TriptychWallet } from "../client";
import { asTriptychError, TriptychError, type Warning } from "../errors";
import type { RouterPlan } from "../router";
import { sameToken } from "../router";

/**
 * A token approval the intent needs before it can be sent. The router takes tokens through Permit2: a token is
 * approved to Permit2 once, for everything, and `send` then signs the router's own allowance (free) with each action
 */
export interface Approval {
  token: Address;
  /** Who is approved: Permit2, or for a swap straight to an aggregator, its contract */
  spender: Address;
  /** What the intent pulls */
  amount: bigint;
  /** What the token lets the spender move now; undefined when the intent was prepared without an `account` */
  allowance?: bigint;
  /**
   * Approves and resolves with the transaction hash; wait for it before sending the intent. Permit2 is approved
   * without limit (once per token), an aggregator for exactly `amount` unless the swap asked for no limit
   * (`approve: "unlimited"`). `wallet` defaults to the client's
   */
  send: (wallet?: TriptychWallet) => Promise<Hash>;
  /** The same approval as a plain call, for a sender that batches */
  call: Call;
}

/** The plain call approving `spender` for exactly `amount` of `token` */
export const approveCall = (token: Address, spender: Address, amount: bigint): Call => ({
  to: token,
  data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [spender, amount] }),
});

/**
 * An intent, ready to inspect and send. Preparing reads the chain and signs nothing.
 *
 * `preview`, `warnings` and `approvals` are plain data (bigints aside): log them, show them, or hand them to a tool.
 */
export interface Prepared<Preview, Plan extends RouterPlan | undefined = RouterPlan> {
  /** What sending would do, computed with the contracts' own math */
  preview: Preview;
  /** Things to know before sending; empty when all is well */
  warnings: Warning[];
  /** Approvals still missing (every pulled token when prepared without an `account`) */
  approvals: Approval[];
  /** The router actions, to inspect or to merge into a larger plan; undefined when the intent is one direct contract call */
  plan: Plan;
  /** Native ETH sent with the call */
  value: bigint;
  /**
   * Simulates, then sends. The wallet first signs what is missing, both free: the router's Permit2 allowance for the
   * tokens it pulls (`ExecuteOptions.permit`), and where the router acts on the account's positions or deposits, a
   * message making it the account's operator (once).
   *
   * Only the prepared `account` can send it. `wallet` defaults to the one the client was made with.
   *
   * @throws TriptychError `REVERTED` with the contract's error name when the simulation fails
   * @throws TriptychError `INVALID_INPUT` when no wallet is passed and the client has none
   * @throws TriptychError `ACCOUNT_MISMATCH` when the wallet is not the prepared account
   */
  send: (wallet?: TriptychWallet) => Promise<Hash>;
  /**
   * The whole action in one call: sends each missing approval and waits for it, sends the intent, and resolves with
   * its receipt. A smart account sends it all as one batch. Read `preview` and `warnings` first: nothing pauses
   * between the approvals and the action. `wallet` defaults to the client's.
   *
   * @throws TriptychError `ACCOUNT_MISMATCH` when the wallet is not the prepared account
   * @throws TriptychError `INVALID_INPUT` when no wallet is passed and the client has none
   * @throws TriptychError `REVERTED` when an approval or the intent reverts
   */
  execute: (wallet?: TriptychWallet) => Promise<TransactionReceipt>;
  /**
   * Everything `send` and the approvals would do, as plain calls in order: the missing approvals, the router as
   * operator where it must be one and its Permit2 allowances (calls, no signature), then the action. For a sender that batches them into one
   * confirmation: a smart account, or a wallet's `sendCalls`. Reads the chain, signs and simulates nothing.
   *
   * @throws TriptychError `INVALID_INPUT` when the intent was prepared without an `account`
   */
  calls: () => Promise<Call[]>;
}

/** What the account pays into an intent, per token; `native` amounts travel as ETH with the call */
export interface Payment {
  token: Address;
  amount: bigint;
}

/** The wallet to send with: the one given, else the client's */
export function signerOf(client: BaseClient, given?: TriptychWallet): TriptychWallet {
  const wallet = given ?? client.wallet();
  if (!wallet) throw new TriptychError("INVALID_INPUT", "No wallet: pass one, or make the client with `wallet`");
  assertWalletChain(client.deployment.chainId, wallet);
  return wallet;
}

/** `Prepared.execute` for any intent: the missing approvals, each waited for, then `send` and its receipt */
export async function executeAll(
  client: BaseClient,
  intent: Pick<Prepared<unknown, RouterPlan | undefined>, "approvals" | "send">,
  account: Address | undefined,
  given?: TriptychWallet,
): Promise<TransactionReceipt> {
  const wallet = signerOf(client, given);
  // A smart account's send already carries the approvals, in the same batch
  if (wallet.account.type !== "smart" && intent.approvals.length > 0) {
    if (account && !sameToken(wallet.account.address, account)) {
      throw new TriptychError("ACCOUNT_MISMATCH", "The account must approve these tokens itself first", {
        account,
        wallet: wallet.account.address,
      });
    }
    for (const approval of intent.approvals) await client.waitFor(await approval.send(wallet));
  }
  return client.waitFor(await intent.send(wallet));
}

/** Assembles a `Prepared`: lists the approvals still missing and wires `send` to the router, or to `direct` */
export function prepared<Preview, Plan extends RouterPlan | undefined>(
  client: BaseClient,
  parts: Pick<Prepared<Preview>, "preview" | "warnings" | "value"> & {
    plan: Plan;
    pulls?: readonly { token: Address; amount: bigint; allowance?: bigint }[];
    account?: Address;
    options?: ExecuteOptions;
    /** Replaces the router call: an intent that is one direct contract call */
    direct?: (wallet: TriptychWallet) => Promise<Hash>;
    /** `direct` as a plain call sent by `account`; required with it */
    /** The direct send as plain calls, in order */
    directCall?: (account: Address) => Call | Call[];
  },
): Prepared<Preview, Plan> {
  const { preview, warnings, plan, value, account, options, direct, directCall } = parts;
  const signer = (given?: TriptychWallet) => signerOf(client, given);
  const approvals = (parts.pulls ?? [])
    .filter((pull) => pull.amount > 0n && (pull.allowance === undefined || pull.allowance < pull.amount))
    .map((pull) => ({
      ...pull,
      spender: client.deployment.external.permit2,
      send: async (given?: TriptychWallet) => {
        try {
          const wallet = signer(given);
          if (account && !sameToken(wallet.account.address, account)) {
            throw new TriptychError("ACCOUNT_MISMATCH", "Only the account itself can approve this", {
              account,
              wallet: wallet.account.address,
            });
          }
          return await wallet.writeContract({
            address: pull.token,
            abi: erc20Abi,
            functionName: "approve",
            args: [client.deployment.external.permit2, maxUint256],
            account: wallet.account,
            chain: wallet.chain,
          });
        } catch (error) {
          throw asTriptychError(error);
        }
      },
      call: client.approvePermit2Call(pull.token),
    }));
  return {
    preview,
    warnings,
    approvals,
    plan,
    value,
    async send(given) {
      try {
        const wallet = signer(given);
        if (account && !sameToken(wallet.account.address, account)) {
          throw new TriptychError("ACCOUNT_MISMATCH", "Only the account itself can send this", {
            account,
            wallet: wallet.account.address,
          });
        }
        if (direct) return await direct(wallet);
        if (!plan) throw new TriptychError("NOTHING_TO_DO", "This intent has nothing to send");
        return await client.execute(wallet, plan, { ...options, value });
      } catch (error) {
        throw asTriptychError(error);
      }
    },
    execute(given) {
      return executeAll(client, this, account, given);
    },
    async calls() {
      if (!account) throw new TriptychError("INVALID_INPUT", "Prepare the intent with an `account` to get its calls");
      const approve = approvals.map((approval) => approval.call);
      if (directCall) return [...approve, ...[directCall(account)].flat()];
      if (!plan) throw new TriptychError("NOTHING_TO_DO", "This intent has nothing to send");
      return [...approve, ...(await client.executeCalls(account, plan, { ...options, value }))];
    },
  };
}
