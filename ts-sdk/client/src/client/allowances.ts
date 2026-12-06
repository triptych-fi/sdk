import { type Address, erc20Abi, type Hash, maxUint256 } from "viem";
import { maxBigInt, minBigInt } from "../router";
import { assertWalletChain, type ClientContext, lenderId } from "./context";
import { approvePermit2Call, type Permit2Allowance, permit2Abi, permit2Allowance } from "./permit2";
import type { Call, TriptychWallet } from "./types";

/** What the router may do for an account (token allowances, operator rights), and the calls that grant it */
export function allowanceMethods(ctx: ClientContext) {
  const { publicClient, positionManager, marketManager, deployment } = ctx;
  const router = deployment.contracts.router;
  const permit2 = deployment.external.permit2;
  const routerAllowance = (token: Address, owner: Address) =>
    publicClient.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [owner, router] });
  return {
    /** `owner`'s Permit2 allowance of `token` for the router */
    permit2Allowance: (token: Address, owner: Address): Promise<Permit2Allowance> =>
      permit2Allowance(ctx, token, owner),
    /** The one-time approval letting Permit2 move `token` (no limit), as a plain call */
    approvePermit2Call: (token: Address): Call => approvePermit2Call(ctx, token),
    balanceOf: (token: Address, owner: Address) =>
      publicClient.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [owner] }),
    /** How much of `token` the router may pull from `owner` by its own approval (not Permit2's: `pullAllowance`) */
    routerAllowance,
    /**
     * How much of `token` a send can take from `owner` with no approval transaction first: what the token lets
     * Permit2 move (the send signs the router's allowance), or the router itself if that is more
     */
    async approvedAllowance(token: Address, owner: Address): Promise<bigint> {
      const [direct, toPermit2] = await Promise.all([
        routerAllowance(token, owner),
        publicClient.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [owner, permit2] }),
      ]);
      return maxBigInt(direct, toPermit2);
    },
    /**
     * How much of `token` the router may pull from `owner` now: its approval of the router, or else its unexpired
     * Permit2 allowance, as far as the token lets Permit2 move it
     */
    async pullAllowance(token: Address, owner: Address): Promise<bigint> {
      const [direct, toPermit2, [amount, expiration]] = await Promise.all([
        routerAllowance(token, owner),
        publicClient.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [owner, permit2] }),
        publicClient.readContract({
          address: permit2,
          abi: permit2Abi,
          functionName: "allowance",
          args: [owner, token, router],
        }),
      ]);
      const now = Math.floor(Date.now() / 1000);
      const viaPermit2 = expiration >= now ? minBigInt(amount, toPermit2) : 0n;
      return maxBigInt(direct, viaPermit2);
    },
    /** Whether the router may act on `account`'s positions (borrow, increase, redeem, fees) */
    isRouterOperator: (account: Address) =>
      publicClient.readContract({ ...positionManager, functionName: "isOperator", args: [account, router] }),
    /** Whether the router may withdraw `account`'s lender shares in every market (an ERC-6909 operator) */
    isRouterLenderOperator: (account: Address) =>
      publicClient.readContract({ ...marketManager, functionName: "isOperator", args: [account, router] }),
    /** How many of `owner`'s lender shares in `asset`'s market the router may withdraw (an ERC-6909 allowance) */
    routerShareAllowance: (asset: Address, owner: Address) =>
      publicClient.readContract({
        ...marketManager,
        functionName: "allowance",
        args: [owner, router, lenderId(asset)],
      }),

    /**
     * Lets Permit2 move `token` for the wallet: a transaction, once per token, for everything. Permit2 moves nothing
     * on its own: each send signs the router's allowance, with an amount and an expiry (`ExecuteOptions.permit`)
     */
    approvePermit2: async (wallet: TriptychWallet, token: Address): Promise<Hash> => {
      assertWalletChain(deployment.chainId, wallet);
      return wallet.writeContract({
        address: token,
        abi: erc20Abi,
        functionName: "approve",
        args: [permit2, maxUint256],
      });
    },
    /** Approves the router itself for `amount` of `token`, in place of Permit2: sends then sign nothing for it */
    approveRouter: async (wallet: TriptychWallet, token: Address, amount: bigint): Promise<Hash> => {
      assertWalletChain(deployment.chainId, wallet);
      return wallet.writeContract({ address: token, abi: erc20Abi, functionName: "approve", args: [router, amount] });
    },
    setRouterOperator: async (wallet: TriptychWallet, approved = true): Promise<Hash> => {
      assertWalletChain(deployment.chainId, wallet);
      return wallet.writeContract({ ...positionManager, functionName: "setOperator", args: [router, approved] });
    },
    setRouterLenderOperator: async (wallet: TriptychWallet, approved = true): Promise<Hash> => {
      assertWalletChain(deployment.chainId, wallet);
      return wallet.writeContract({ ...marketManager, functionName: "setOperator", args: [router, approved] });
    },
    /** Lets the router withdraw exactly `shares` of the account's lender shares in `asset`'s market, nothing else */
    approveRouterShares: async (wallet: TriptychWallet, asset: Address, shares: bigint): Promise<Hash> => {
      assertWalletChain(deployment.chainId, wallet);
      return wallet.writeContract({
        ...marketManager,
        functionName: "approve",
        args: [router, lenderId(asset), shares],
      });
    },
  };
}
