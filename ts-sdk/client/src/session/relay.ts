import {
  type Address,
  getAddress,
  type Hex,
  HttpRequestError,
  type PublicClient,
  TimeoutError,
  type Transport,
  toHex,
} from "viem";
import { formatUserOperation, getUserOperationHash } from "viem/account-abstraction";
import { TriptychError } from "../errors";

// The bundler's estimate ran a market withdrawal out of gas on a fork (371k estimated, 670k used)
const CALL_GAS_BUFFER_PCT = 150n;

/** How many times, a second apart, a send whose answer was lost is looked up before it is called failed */
const LOST_SEND_LOOKUPS = 5;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** An action of a smart account that was included, from its receipt: who it was and what its gas cost the account */
export interface IncludedAction {
  chainId: number;
  account: Address;
  userOpHash: Hex;
  /** Wei the account paid (0 when the relay covered it) */
  cost: bigint;
}

/** An included action that reverted: nothing changed, and its gas was still paid */
export interface RevertedAction {
  transactionHash: Hex;
  /** The revert's data ("0x" when it ran out of gas) */
  reason: Hex;
  gasCost: bigint;
}

/** What a caller can hear from, or change in, `sessionRelay` */
export interface SessionRelayOptions {
  /** Told of each included action, from its receipt */
  onIncluded?: (action: IncludedAction) => void;
  /** The error thrown for an included action that reverted (default: `TriptychError` `REVERTED_ON_CHAIN`) */
  revertedError?: (action: RevertedAction) => Error;
}

type UserOperationRpc = { sender: Address; callData: Hex };
type UserOperationReceiptRpc = {
  success: boolean;
  reason: Hex;
  sender: Address;
  userOpHash: Hex;
  actualGasCost: Hex;
  receipt: { transactionHash: Hex };
} | null;

const revertedOnChain = ({ transactionHash, reason, gasCost }: RevertedAction): Error =>
  new TriptychError(
    "REVERTED_ON_CHAIN",
    "The action was included and reverted: nothing changed, and its gas was paid",
    {
      transactionHash,
      reason,
      gasCost: gasCost.toString(),
    },
  );

/**
 * The calls' gas as the chain estimates it, sent by the EntryPoint as it sends them; 0 when the estimate fails. The
 * bundler's own estimate fell short on an open (553k estimated, 870k needed; tx 0x36845ec2…, 2026-11-19)
 */
const ownCallGas = (
  publicClient: PublicClient,
  userOperation: UserOperationRpc,
  entryPoint: Address,
): Promise<bigint> =>
  publicClient
    .estimateGas({ account: entryPoint, to: userOperation.sender, data: userOperation.callData })
    .catch(() => 0n);

/**
 * The gas limit for a smart account's calls: the higher of `estimated` (a bundler's or a sponsor's number) and the
 * chain's own estimate, raised by half. For a number that never passes through `sessionRelay`: a sponsor that answers
 * with its own gas limits is not asked for an estimate (a compound ran out of gas that way: 478k given, 513k needed;
 * tx 0x9ce103d8…, 2026-12-07)
 */
export const callGasLimitOf = async (
  publicClient: PublicClient,
  userOperation: UserOperationRpc,
  entryPoint: Address,
  estimated: bigint,
): Promise<bigint> => {
  const own = await ownCallGas(publicClient, userOperation, entryPoint);
  return ((own > estimated ? own : estimated) * CALL_GAS_BUFFER_PCT) / 100n;
};

/**
 * A bundler's transport with three fixes, for a smart account's client (`bundlerTransport`). The calls' gas is the
 * higher of the bundler's estimate and the chain's, raised by half. An included action that reverted throws: its bundle
 * still succeeds, so nothing else would say so. A send whose answer was lost (a timeout, a dropped connection) is
 * looked up by its hash for a few seconds before it is called failed: it may have landed. The caller's request options
 * pass through (viem sends with no retry, so a signed action is never sent twice)
 */
export const sessionRelay = (
  base: Transport,
  publicClient: PublicClient,
  chainId: number,
  options: SessionRelayOptions = {},
): Transport => {
  const revertedError = options.revertedError ?? revertedOnChain;
  return (config) => {
    const transport = base(config);
    type Request = typeof transport.request;
    const send = async (args: { method: string; params?: unknown[] }, requestOptions: unknown) => {
      try {
        return await transport.request(args as never, requestOptions as never);
      } catch (error) {
        if (!(error instanceof HttpRequestError || error instanceof TimeoutError)) throw error;
        const [userOperation, entryPointAddress] = args.params as [Record<string, Hex>, Address];
        const hash = getUserOperationHash({
          userOperation: formatUserOperation(userOperation as never),
          entryPointAddress,
          entryPointVersion: "0.7",
          chainId,
        });
        for (let lookup = 0; lookup < LOST_SEND_LOOKUPS; lookup++) {
          const known = await transport
            .request({ method: "eth_getUserOperationByHash", params: [hash] } as never, { retryCount: 0 } as never)
            .catch(() => null);
          if (known) return hash;
          await sleep(1000);
        }
        throw error;
      }
    };
    return {
      ...transport,
      request: (async (args: { method: string; params?: unknown[] }, requestOptions?: unknown) => {
        if (args.method === "eth_sendUserOperation") return send(args, requestOptions);
        const result = await transport.request(args as never, requestOptions as never);
        if (args.method === "eth_getUserOperationReceipt") {
          const receipt = result as UserOperationReceiptRpc;
          if (receipt)
            options.onIncluded?.({
              chainId,
              account: getAddress(receipt.sender),
              userOpHash: receipt.userOpHash,
              cost: BigInt(receipt.actualGasCost),
            });
          if (receipt && !receipt.success)
            throw revertedError({
              transactionHash: receipt.receipt.transactionHash,
              reason: receipt.reason,
              gasCost: BigInt(receipt.actualGasCost),
            });
          return result;
        }
        if (args.method !== "eth_estimateUserOperationGas") return result;
        const estimate = result as { callGasLimit: Hex };
        const [userOperation, entryPoint] = args.params as [UserOperationRpc, Address];
        const raised = await callGasLimitOf(publicClient, userOperation, entryPoint, BigInt(estimate.callGasLimit));
        return { ...estimate, callGasLimit: toHex(raised) };
      }) as Request,
    };
  };
};

/** Each link of an error's cause chain */
function chain(error: unknown): object[] {
  const out: object[] = [];
  for (let e = error, depth = 0; e && typeof e === "object" && depth < 8; e = (e as { cause?: unknown }).cause, depth++)
    out.push(e);
  return out;
}

const text = (e: object, key: string): string | undefined => {
  const value = (e as Record<string, unknown>)[key];
  return typeof value === "string" ? value : undefined;
};

/**
 * ZeroDev's answer when no gas policy covers an action, as its paymaster returns it to `zd_sponsorUserOperation` (the
 * text Dynamic's ZeroDev SDK checks in `isGasSponsorshipError`)
 */
export const NO_POLICY_MATCH = "userOp did not match any gas sponsoring policies";

/**
 * ZeroDev's answer once the project's monthly sponsorship is used up: an HTTP error whose body is "You have hit your
 * monthly gas sponsorship limit. Please upgrade your billing plan." (seen 2026-12-10)
 */
export const SPONSORSHIP_LIMIT_REACHED = "hit your monthly gas sponsorship limit";

/**
 * Whether ZeroDev's paymaster refused to pay an action's gas, so the action can be prepared again unsponsored. Only for
 * errors from the paymaster's own call. True only for a confirmed refusal: a JSON-RPC error saying no policy matched
 * (`NO_POLICY_MATCH`), or an answer, HTTP status included, saying the monthly limit is used up
 * (`SPONSORSHIP_LIMIT_REACHED`); false for anything else: any other HTTP status (a 429, a 5xx), a network failure, a
 * simulation or validation failure (an AA code, a revert), and every unknown error
 */
export function isSponsorshipRefusal(error: unknown): boolean {
  const links = chain(error);
  if (links.some((e) => text(e, "details")?.includes(SPONSORSHIP_LIMIT_REACHED))) return true;
  // An HTTP failure carries its status: the relay didn't answer, it didn't refuse
  if (links.some((e) => typeof (e as { status?: unknown }).status === "number")) return false;
  // A JSON-RPC error answered by the paymaster: viem's RpcRequestError keeps the server's message in `details`
  const rpc = links.find((e) => typeof (e as { code?: unknown }).code === "number" && text(e, "details") !== undefined);
  const message = rpc && text(rpc, "details");
  return !!message && message.includes(NO_POLICY_MATCH) && !/\bAA\d\d\b/.test(message);
}
