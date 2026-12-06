import { type Address, encodeFunctionData, erc20Abi, type Hex, maxUint256, parseAbi } from "viem";
import { type EncodedPlan, minBigInt, type PermitBatch, type PermitDetails, RouterPlan } from "../router";
import { assertWalletChain, type ClientContext } from "./context";
import type { Call, PermitMode, TriptychWallet } from "./types";

/**
 * Permit2: how every router takes tokens. A token is approved to Permit2 once, for everything; each router then
 * needs an allowance from the owner, with an amount and an expiry, given by a free signature
 */

/** The most a Permit2 allowance holds: "no limit" */
export const MAX_PERMIT2_AMOUNT = 2n ** 160n - 1n;

/** How long a standing ("no limit") allowance a wallet signs for its own sends lasts, unless the client says */
const STANDING_SECONDS = 30 * 24 * 60 * 60;

/** Permit2 keeps an expiry in 48 bits: the last one is as good as never */
const NEVER = 2 ** 48 - 1;

/** When a standing allowance signed at `now` ends: the client's `standingSeconds`, where 0 is never */
function standingUntil(ctx: ClientContext, now: number, minExpiration: number): number {
  const seconds = ctx.standingSeconds?.() ?? STANDING_SECONDS;
  if (seconds <= 0) return NEVER;
  const target = now + seconds;
  return Math.min(NEVER, Math.max(target, minExpiration));
}

export const permit2Abi = /*#__PURE__*/ parseAbi([
  "function allowance(address user, address token, address spender) view returns (uint160 amount, uint48 expiration, uint48 nonce)",
  "function approve(address token, address spender, uint160 amount, uint48 expiration)",
]);

const PERMIT_BATCH_TYPES = {
  PermitBatch: [
    { name: "details", type: "PermitDetails[]" },
    { name: "spender", type: "address" },
    { name: "sigDeadline", type: "uint256" },
  ],
  PermitDetails: [
    { name: "token", type: "address" },
    { name: "amount", type: "uint160" },
    { name: "expiration", type: "uint48" },
    { name: "nonce", type: "uint48" },
  ],
} as const;

/** An owner's Permit2 allowance of one token for the router */
export interface Permit2Allowance {
  /** What the token lets Permit2 move (an ERC-20 allowance; Permit2 can move nothing without it) */
  tokenAllowance: bigint;
  amount: bigint;
  /** Unix seconds */
  expiration: number;
  /** The nonce the next signed permit for this token must use */
  nonce: number;
}

/** `owner`'s Permit2 allowance of `token` for the router */
export async function permit2Allowance(
  { publicClient, deployment, router }: ClientContext,
  token: Address,
  owner: Address,
): Promise<Permit2Allowance> {
  const permit2 = deployment.external.permit2;
  const [tokenAllowance, [amount, expiration, nonce]] = await Promise.all([
    publicClient.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [owner, permit2] }),
    publicClient.readContract({
      address: permit2,
      abi: permit2Abi,
      functionName: "allowance",
      args: [owner, token, router.address],
    }),
  ]);
  return { tokenAllowance, amount, expiration, nonce };
}

/**
 * The owner signs Permit2 allowances for the router (free, no transaction); put the result in a plan's `permit`.
 * `details` take each token's next nonce from `permit2Allowance`
 */
async function signPermitBatch(
  { deployment, router }: ClientContext,
  wallet: TriptychWallet,
  details: readonly PermitDetails[],
  sigDeadline: bigint,
): Promise<{ batch: PermitBatch; signature: Hex }> {
  assertWalletChain(deployment.chainId, wallet);
  const batch: PermitBatch = { details, spender: router.address, sigDeadline };
  const signature = await wallet.signTypedData({
    account: wallet.account,
    domain: { name: "Permit2", chainId: deployment.chainId, verifyingContract: deployment.external.permit2 },
    types: PERMIT_BATCH_TYPES,
    primaryType: "PermitBatch",
    message: { details: details.map((d) => ({ ...d })), spender: batch.spender, sigDeadline },
  });
  return { batch, signature };
}

/** The call that lets Permit2 move `token` for whoever sends it: for everything, once per token */
export const approvePermit2Call = ({ deployment }: ClientContext, token: Address): Call => ({
  to: token,
  data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [deployment.external.permit2, maxUint256] }),
});

/** The sender's Permit2 allowance of `token` for the router, as a call it sends (no signature) */
export const permit2ApproveCall = (
  { deployment, router }: ClientContext,
  token: Address,
  amount: bigint,
  expiration: number,
): Call => ({
  to: deployment.external.permit2,
  data: encodeFunctionData({
    abi: permit2Abi,
    functionName: "approve",
    args: [token, router.address, amount, expiration],
  }),
});

/**
 * The Permit2 allowances `pulls` still need from `account` before a call ending at `deadline`, in `mode`: none for
 * a token the router may already pull enough of, by Permit2 or by an approval of the router itself
 */
export async function missingPermits(
  ctx: ClientContext,
  account: Address,
  pulls: readonly { token: Address; amount: bigint }[],
  deadline: bigint,
  mode: PermitMode,
): Promise<PermitDetails[]> {
  const { publicClient, deployment, router } = ctx;
  const permit2 = deployment.external.permit2;
  const now = Math.floor(Date.now() / 1000);
  const exactExpiration = Number(minBigInt(deadline, BigInt(NEVER)));
  const read = await Promise.all(
    pulls
      .filter((pull) => pull.amount > 0n)
      .map(async (pull) => {
        const [direct, [amount, expiration, nonce]] = await Promise.all([
          publicClient.readContract({
            address: pull.token,
            abi: erc20Abi,
            functionName: "allowance",
            args: [account, router.address],
          }),
          publicClient.readContract({
            address: permit2,
            abi: permit2Abi,
            functionName: "allowance",
            args: [account, pull.token, router.address],
          }),
        ]);
        return {
          ...pull,
          need: minBigInt(pull.amount, MAX_PERMIT2_AMOUNT),
          direct,
          permit: { amount, expiration, nonce },
        };
      }),
  );
  return read
    .filter(
      ({ amount, need, direct, permit }) => direct < amount && (permit.amount < need || permit.expiration < deadline),
    )
    .map(({ token, need, permit }) => ({
      token,
      amount: mode === "standing" ? MAX_PERMIT2_AMOUNT : need,
      expiration: mode === "standing" ? standingUntil(ctx, now, exactExpiration) : exactExpiration,
      nonce: permit.nonce,
    }));
}

/**
 * The wallet's signature for the Permit2 allowances a plan's pulls still need, as the router's PERMIT action to run
 * first; undefined when it needs none
 */
export async function permitAction(
  ctx: ClientContext,
  wallet: TriptychWallet,
  pulls: readonly { token: Address; amount: bigint }[],
  deadline: bigint,
  mode: PermitMode,
): Promise<EncodedPlan | undefined> {
  const details = await missingPermits(ctx, wallet.account.address, pulls, deadline, mode);
  if (details.length === 0) return undefined;
  const { batch, signature } = await signPermitBatch(ctx, wallet, details, deadline);
  return new RouterPlan().permit(batch, signature).encode();
}
