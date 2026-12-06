import { type Address, concatHex, encodeFunctionData, erc20Abi, type Hash, type TransactionReceipt } from "viem";
import { maxBigInt, type RouterPlan } from "../router";
import { authorizeAction, operatorCall } from "./authorize";
import { assertWalletChain, type ClientContext } from "./context";
import { approvePermit2Call, missingPermits, permit2ApproveCall, permitAction } from "./permit2";
import type { Call, ExecuteOptions, TriptychWallet } from "./types";

const DEFAULT_DEADLINE_SECONDS = 20 * 60;
const GAS_BUFFER_PCT = 25n;
const withGasBuffer = (estimate: bigint) => (estimate * (100n + GAS_BUFFER_PCT)) / 100n;

/** What a smart account's client adds to a wallet client: one transaction of several calls */
export interface BatchSender {
  sendTransaction(args: { calls: readonly Call[] }): Promise<Hash>;
}

/** Whether `wallet` is a smart-account client that batches `calls` in one transaction */
export const isSmartWallet = (wallet: TriptychWallet): wallet is TriptychWallet & BatchSender =>
  wallet.account.type === "smart";

/** Sending: a plan through the router, a direct withdrawal, and waiting for either */
export function executeMethods(ctx: ClientContext) {
  const { publicClient, router, marketManager, deadlineSeconds, deployment } = ctx;
  const permit2 = deployment.external.permit2;
  const permitModeOf = (options: ExecuteOptions) => options.permit ?? ctx.permitMode?.() ?? "exact";
  const deadlineOf = (options: ExecuteOptions) =>
    BigInt(
      Math.floor(Date.now() / 1000) + (options.deadlineSeconds ?? deadlineSeconds?.() ?? DEFAULT_DEADLINE_SECONDS),
    );
  /**
   * A plan as plain calls for `account`, for a sender that batches (a smart account, a wallet's `sendCalls`): the
   * router's `execute`, after the call making the router the account's operator when `authorize` asks and it isn't
   * one, and the Permit2 allowances its pulls still need (`options.permit`). Nothing is signed and nothing is
   * simulated: the sender does both
   */
  const executeCalls = async (account: Address, plan: RouterPlan, options: ExecuteOptions = {}): Promise<Call[]> => {
    const { actions, params } = plan.encode();
    const deadline = deadlineOf(options);
    const args = [actions, params, deadline, options.nativeOut ?? false] as const;
    const [needed, operator] = await Promise.all([
      missingPermits(ctx, account, plan.pulls, deadline, permitModeOf(options)),
      options.authorize ? operatorCall(ctx, account, options.authorize === "lending") : undefined,
    ]);
    const permits = needed.map((d) => permit2ApproveCall(ctx, d.token, d.amount, d.expiration));
    const execute: Call = {
      to: router.address,
      data: encodeFunctionData({ abi: router.abi, functionName: "execute", args }),
      value: options.value,
    };
    return [...(operator ? [operator] : []), ...permits, execute];
  };
  /** Permit2 ERC-20 approvals still missing for a plan's pulls */
  const approveCalls = async (account: Address, plan: RouterPlan): Promise<Call[]> => {
    const checked = await Promise.all(
      plan.pulls
        .filter((pull) => pull.amount > 0n)
        .map(async (pull) => {
          const [direct, toPermit2] = await Promise.all([
            publicClient.readContract({
              address: pull.token,
              abi: erc20Abi,
              functionName: "allowance",
              args: [account, router.address],
            }),
            publicClient.readContract({
              address: pull.token,
              abi: erc20Abi,
              functionName: "allowance",
              args: [account, permit2],
            }),
          ]);
          return { ...pull, approved: maxBigInt(direct, toPermit2) };
        }),
    );
    return checked
      .filter(({ amount, approved }) => approved < amount)
      .map(({ token }) => approvePermit2Call(ctx, token));
  };
  return {
    /** Runs a plan through the router for the wallet's account, which may be a smart account's client */
    async execute(wallet: TriptychWallet, plan: RouterPlan, options: ExecuteOptions = {}): Promise<Hash> {
      assertWalletChain(ctx.deployment.chainId, wallet);
      // A smart account cannot sign `SetOperator` (the tokens recover a plain signature): it sends the operator call
      // and the plan as one batch, which its bundler simulates. The batch also lets Permit2 move what the plan pulls
      // and gives the router its allowance, so a smart account never approves as a step of its own. That allowance
      // is a call it pays for, where a wallet's is a free signature (~65k gas on a session key's send: the call and
      // its key's check of it), so it is a standing one unless the send says "exact"
      if (isSmartWallet(wallet)) {
        const [approves, calls] = await Promise.all([
          approveCalls(wallet.account.address, plan),
          executeCalls(wallet.account.address, plan, { ...options, permit: options.permit ?? "standing" }),
        ]);
        return wallet.sendTransaction({ calls: [...approves, ...calls] });
      }
      const deadline = deadlineOf(options);
      let { actions, params } = plan.encode();
      const first = options.authorize
        ? await authorizeAction(ctx, wallet, options.authorize === "lending", deadline)
        : undefined;
      // The Permit2 allowances the pulls still need: one free signature, run before them
      const permit = await permitAction(ctx, wallet, plan.pulls, deadline, permitModeOf(options));
      for (const before of [permit, first]) {
        if (!before) continue;
        actions = concatHex([before.actions, actions]);
        params = [...before.params, ...params];
      }
      const call = {
        ...router,
        account: wallet.account,
        functionName: "execute",
        args: [actions, params, deadline, options.nativeOut ?? false],
        value: options.value,
      } as const;
      const { request } = await publicClient.simulateContract(call);
      const gas = withGasBuffer(await publicClient.estimateContractGas(call));
      return wallet.writeContract({ ...request, gas });
    },

    executeCalls,

    waitFor: (hash: Hash): Promise<TransactionReceipt> => publicClient.waitForTransactionReceipt({ hash }),

    /**
     * Withdraws `shares` of `asset` straight from the market manager to the wallet, no approval needed. For native ETH out
     * use `withdrawPlan` with `nativeOut`
     */
    async withdrawShares(wallet: TriptychWallet, asset: Address, shares: bigint): Promise<Hash> {
      assertWalletChain(ctx.deployment.chainId, wallet);
      const call = {
        ...marketManager,
        functionName: "redeem",
        args: [asset, shares, wallet.account.address, wallet.account.address],
        account: wallet.account,
      } as const;
      const { request } = await publicClient.simulateContract(call);
      const gas = withGasBuffer(await publicClient.estimateContractGas(call));
      return wallet.writeContract({ ...request, gas });
    },
  };
}
