import { type Address, encodeFunctionData, erc20Abi, parseAbi } from "viem";
import { operatorAbi } from "./authorize";
import type { ClientContext } from "./context";
import { permit2Abi } from "./permit2";
import type { Call } from "./types";

const lockdownAbi = /*#__PURE__*/ parseAbi(["function lockdown((address token, address spender)[] approvals)"]);

/** What the router may take of one token from a wallet */
export interface TokenApproval {
  token: Address;
  /** The router's Permit2 allowance; 0 when there is none or it has ended */
  amount: bigint;
  /** When the Permit2 allowance ends, in Unix seconds; 0 with no allowance */
  expiration: number;
  /** The token's approval of the router itself, outside Permit2: no expiry */
  direct: bigint;
}

/** Everything a wallet lets one deployment's router do, read from the chain */
export interface WalletApprovals {
  /** The router acts on the wallet's positions (borrow, redeem, fees): no expiry */
  positions: boolean;
  /** The router withdraws the wallet's lender shares: no expiry */
  lending: boolean;
  /**
   * Tokens with a direct router approval or an unexpired Permit2 allowance for the router (including dormant Permit2
   * allowances where the token's own Permit2 approval is currently 0, so they can still be locked down); tokens with
   * neither are left out
   */
  tokens: TokenApproval[];
}

/**
 * Takes back Permit2 allowances: one call for any number of tokens and spenders (routers), from the wallet itself.
 * Permit2 is one contract for every deployment of a chain
 */
export const permit2LockdownCall = (
  permit2: Address,
  pairs: readonly { token: Address; spender: Address }[],
): Call => ({
  to: permit2,
  data: encodeFunctionData({ abi: lockdownAbi, functionName: "lockdown", args: [pairs.map((p) => ({ ...p }))] }),
});

/** What a wallet lets this deployment's router do, and the calls that take each part back */
export function approvalMethods(ctx: ClientContext) {
  const { publicClient, router, positionManager, marketManager, deployment } = ctx;
  const permit2 = deployment.external.permit2;
  return {
    /** Everything `owner` lets the router do: its operator rights, direct approvals, and unexpired Permit2 allowances for `tokens` */
    async approvals(owner: Address, tokens: readonly Address[]): Promise<WalletApprovals> {
      const now = Math.floor(Date.now() / 1000);
      const isOperator = (target: typeof positionManager | typeof marketManager) =>
        publicClient.readContract({
          address: target.address,
          abi: operatorAbi,
          functionName: "isOperator",
          args: [owner, router.address],
        });
      const [positions, lending, read] = await Promise.all([
        isOperator(positionManager),
        isOperator(marketManager),
        Promise.all(
          tokens.map(async (token) => {
            const [[amount, expiration], direct] = await Promise.all([
              publicClient.readContract({
                address: permit2,
                abi: permit2Abi,
                functionName: "allowance",
                args: [owner, token, router.address],
              }),
              publicClient.readContract({
                address: token,
                abi: erc20Abi,
                functionName: "allowance",
                args: [owner, router.address],
              }),
            ]);
            // Report any unexpired Permit2 allowance even if the token's ERC-20 Permit2 approval is currently 0, so
            // a dormant standing allowance can still be revoked before re-approving Permit2 for another router
            const live = expiration >= now && amount > 0n;
            return { token, amount: live ? amount : 0n, expiration: live ? expiration : 0, direct };
          }),
        ),
      ]);
      return { positions, lending, tokens: read.filter((t) => t.amount > 0n || t.direct > 0n) };
    },

    /**
     * The calls that take back what `approvals` lists, for the wallet to send: the tokens' approvals of the router
     * itself, and with `operators` its operator rights (the wallet's next action then asks for them again). Permit2
     * allowances go in one `permit2LockdownCall` for every deployment
     */
    revokeCalls(approvals: WalletApprovals, operators = false): Call[] {
      const operator = (target: Address): Call => ({
        to: target,
        data: encodeFunctionData({ abi: operatorAbi, functionName: "setOperator", args: [router.address, false] }),
      });
      return [
        ...approvals.tokens
          .filter((t) => t.direct > 0n)
          .map((t) => ({
            to: t.token,
            data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [router.address, 0n] }),
          })),
        ...(operators && approvals.positions ? [operator(positionManager.address)] : []),
        ...(operators && approvals.lending ? [operator(marketManager.address)] : []),
      ];
    },
  };
}
