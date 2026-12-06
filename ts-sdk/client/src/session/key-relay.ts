import {
  type Address,
  BaseError,
  ContractFunctionRevertedError,
  createWalletClient,
  custom,
  formatEther,
  type Hex,
  type LocalAccount,
  type PublicClient,
  parseEventLogs,
  type Transport,
  toHex,
} from "viem";
import {
  entryPoint07Abi,
  entryPoint07Address,
  formatUserOperation,
  getUserOperationHash,
  toPackedUserOperation,
} from "viem/account-abstraction";
import { TriptychError } from "../errors";

// Gas the account's own checks may use. A first action also installs the key (4.3M on a fork, 2026-12-06). Free: an
// action's fee is zero, and its sender pays only the gas really used
const VERIFICATION_GAS = 10_000_000n;
// The calls' gas when the account doesn't exist yet: its first action creates it, so they can't be estimated before
const FIRST_ACTION_CALL_GAS = 3_000_000n;
const TX_GAS_BUFFER_PCT = 120n;

type UserOperationRpc = Record<string, Hex> & { sender: Address; callData: Hex };
type TransactionReceiptRpc = {
  status: Hex;
  gasUsed: Hex;
  effectiveGasPrice: Hex;
  transactionHash: Hex;
  logs: Parameters<typeof parseEventLogs>[0]["logs"];
};

/** The EntryPoint's reason when it refuses an action before running it ("AA24 signature error"), if that is why */
function refusal(error: unknown): string | undefined {
  if (!(error instanceof BaseError)) return undefined;
  const reverted = error.walk((e) => e instanceof ContractFunctionRevertedError);
  if (!(reverted instanceof ContractFunctionRevertedError)) return undefined;
  const { errorName, args } = reverted.data ?? {};
  if (errorName !== "FailedOp" && errorName !== "FailedOpWithRevert") return undefined;
  return String(args?.[1]);
}

/**
 * A session key as its own relay, for a smart account's client (`bundlerTransport`): the key's address sends each
 * action to the EntryPoint itself and pays the transaction's gas from its own ETH. No bundler, no paymaster, and the
 * smart account pays nothing: the action's fee is zero. An action is simulated first and refused, unsent, when the
 * account would refuse it (`SESSION_REFUSED`), its calls would revert, or the key's address can't pay
 * (`INSUFFICIENT_GAS`)
 */
export function keyRelay(publicClient: PublicClient, key: LocalAccount): Transport {
  const chain = publicClient.chain;
  if (!chain) throw new TriptychError("INVALID_INPUT", "publicClient has no chain: create it with `chain`");
  const wallet = createWalletClient({ account: key, chain, transport: custom(publicClient) });
  /** Each action sent, by its hash: the transaction that carried it */
  const sent = new Map<Hex, Hex>();

  const estimate = async (userOperation: UserOperationRpc) => {
    // A call to an address with no code succeeds and costs next to nothing: it says nothing about the calls
    const exists = await publicClient.getCode({ address: userOperation.sender });
    const callGas = exists
      ? await publicClient.estimateGas({
          account: entryPoint07Address,
          to: userOperation.sender,
          data: userOperation.callData,
        })
      : FIRST_ACTION_CALL_GAS;
    return {
      preVerificationGas: "0x0",
      verificationGasLimit: toHex(VERIFICATION_GAS),
      callGasLimit: toHex(callGas),
    };
  };

  const send = async (rpc: UserOperationRpc): Promise<Hex> => {
    const userOperation = formatUserOperation(rpc as never);
    const request = {
      address: entryPoint07Address,
      abi: entryPoint07Abi,
      functionName: "handleOps",
      args: [[toPackedUserOperation(userOperation)], key.address],
    } as const;
    const [gas, fees, balance] = await Promise.all([
      publicClient.estimateContractGas({ ...request, account: key.address }).catch((error) => {
        const reason = refusal(error);
        if (!reason) throw error;
        throw new TriptychError(
          "SESSION_REFUSED",
          `The smart account refused the action (${reason}): the session key's limits don't allow it`,
          { reason },
          { cause: error },
        );
      }),
      publicClient.estimateFeesPerGas(),
      publicClient.getBalance({ address: key.address }),
    ]);
    const gasLimit = (gas * TX_GAS_BUFFER_PCT) / 100n;
    const needed = gasLimit * fees.maxFeePerGas;
    if (balance < needed)
      throw new TriptychError(
        "INSUFFICIENT_GAS",
        `The session key's address ${key.address} holds ${formatEther(balance)} ETH and this action's gas needs ${formatEther(needed)}: send it ETH on chain ${chain.id}`,
        { address: key.address, balance: balance.toString(), needed: needed.toString(), chainId: chain.id },
      );
    const transactionHash = await wallet.writeContract({
      ...request,
      gas: gasLimit,
      maxFeePerGas: fees.maxFeePerGas,
      maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
    });
    const hash = getUserOperationHash({
      userOperation,
      entryPointAddress: entryPoint07Address,
      entryPointVersion: "0.7",
      chainId: chain.id,
    });
    sent.set(hash, transactionHash);
    return hash;
  };

  /** The action's receipt, as a bundler answers it; null until its transaction is included */
  const receiptOf = async (hash: Hex) => {
    const transactionHash = sent.get(hash);
    if (!transactionHash) return null;
    const receipt = (await publicClient.request({
      method: "eth_getTransactionReceipt",
      params: [transactionHash],
    })) as TransactionReceiptRpc | null;
    if (!receipt) return null;
    const logs = parseEventLogs({ abi: entryPoint07Abi, logs: receipt.logs });
    const included = logs.find((log) => log.eventName === "UserOperationEvent" && log.args.userOpHash === hash);
    const reverted = logs.find((log) => log.eventName === "UserOperationRevertReason" && log.args.userOpHash === hash);
    const args = included?.eventName === "UserOperationEvent" ? included.args : undefined;
    return {
      userOpHash: hash,
      entryPoint: entryPoint07Address,
      sender: args?.sender ?? key.address,
      nonce: toHex(args?.nonce ?? 0n),
      // No event: the whole transaction reverted (the account changed between the simulation and the send)
      success: args?.success ?? false,
      reason: reverted?.eventName === "UserOperationRevertReason" ? reverted.args.revertReason : "0x",
      // What the key's address paid: the account pays nothing
      actualGasCost: toHex(BigInt(receipt.gasUsed) * BigInt(receipt.effectiveGasPrice)),
      actualGasUsed: receipt.gasUsed,
      logs: receipt.logs,
      receipt,
    };
  };

  return custom(
    {
      async request({ method, params }: { method: string; params?: unknown[] }) {
        switch (method) {
          case "eth_chainId":
            return toHex(chain.id);
          case "eth_supportedEntryPoints":
            return [entryPoint07Address];
          case "eth_estimateUserOperationGas":
            return estimate(params?.[0] as UserOperationRpc);
          case "eth_sendUserOperation":
            return send(params?.[0] as UserOperationRpc);
          case "eth_getUserOperationReceipt":
            return receiptOf(params?.[0] as Hex);
          case "eth_getUserOperationByHash":
            return sent.has(params?.[0] as Hex) ? { userOpHash: params?.[0] } : null;
          default:
            throw new Error(`keyRelay does not answer ${method}`);
        }
      },
    },
    { retryCount: 0 },
  );
}
