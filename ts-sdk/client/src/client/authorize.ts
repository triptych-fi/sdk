import { type Address, encodeFunctionData, type Hex, parseAbi, parseSignature } from "viem";
import { type EncodedPlan, RouterPlan } from "../router";
import { assertWalletChain, type ClientContext } from "./context";
import type { Call, TriptychWallet } from "./types";

export const operatorAbi = /*#__PURE__*/ parseAbi([
  "function isOperator(address owner, address operator) view returns (bool)",
  "function setOperator(address spender, bool approved) returns (bool)",
  "function nonces(address owner) view returns (uint256)",
]);

const SET_OPERATOR_TYPES = {
  SetOperator: [
    { name: "owner", type: "address" },
    { name: "operator", type: "address" },
    { name: "approved", type: "bool" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
} as const;

/**
 * The call that makes the router `account`'s operator, for a sender that batches (it needs no signature); undefined
 * when the router already is one. `lending`: on the market manager (withdrawals), else the position manager
 */
export async function operatorCall(
  { publicClient, deployment }: ClientContext,
  account: Address,
  lending: boolean,
): Promise<Call | undefined> {
  const { contracts } = deployment;
  const token = { address: lending ? contracts.marketManager : contracts.positionManager, abi: operatorAbi } as const;
  if (await publicClient.readContract({ ...token, functionName: "isOperator", args: [account, contracts.router] })) {
    return undefined;
  }
  return {
    to: token.address,
    data: encodeFunctionData({ abi: operatorAbi, functionName: "setOperator", args: [contracts.router, true] }),
  };
}

/**
 * The AUTHORIZE action that makes the router the wallet's operator in the same transaction, signed now (`SetOperator`,
 * free); undefined when the router already is one. `lending`: on the market manager (withdrawals), else the position manager
 */
export async function authorizeAction(
  ctx: ClientContext,
  wallet: TriptychWallet,
  lending: boolean,
  deadline: bigint,
): Promise<EncodedPlan | undefined> {
  const signature = await signAuthorize(ctx, wallet, lending, deadline);
  return signature ? new RouterPlan().authorize(lending, deadline, signature).encode() : undefined;
}

/**
 * The wallet's `SetOperator` signature making the router its operator (free), for a plan's `authorize`; undefined
 * when the router already is one
 */
async function signAuthorize(
  { publicClient, deployment }: ClientContext,
  wallet: TriptychWallet,
  lending: boolean,
  deadline: bigint,
): Promise<{ v: number; r: Hex; s: Hex } | undefined> {
  assertWalletChain(deployment.chainId, wallet);
  const { contracts } = deployment;
  const token = { address: lending ? contracts.marketManager : contracts.positionManager, abi: operatorAbi } as const;
  const account = wallet.account.address;
  const [already, nonce] = await Promise.all([
    publicClient.readContract({ ...token, functionName: "isOperator", args: [account, contracts.router] }),
    publicClient.readContract({ ...token, functionName: "nonces", args: [account] }),
  ]);
  if (already) return undefined;
  const signature = parseSignature(
    await wallet.signTypedData({
      account: wallet.account,
      domain: {
        name: lending ? "Triptych Market Manager" : "Triptych Position Manager",
        version: "1",
        chainId: deployment.chainId,
        verifyingContract: token.address,
      },
      types: SET_OPERATOR_TYPES,
      primaryType: "SetOperator",
      message: { owner: account, operator: contracts.router, approved: true, nonce, deadline },
    }),
  );
  return { v: Number(signature.v ?? 27n + BigInt(signature.yParity)), r: signature.r, s: signature.s };
}
