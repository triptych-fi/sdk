import { deserializePermissionAccount } from "@zerodev/permissions";
import { toECDSASigner } from "@zerodev/permissions/signers";
import { createKernelAccountClient } from "@zerodev/sdk";
import { getEntryPoint, KERNEL_V3_1 } from "@zerodev/sdk/constants";
import {
  type Address,
  createWalletClient,
  custom,
  encodeFunctionData,
  type Hex,
  isAddressEqual,
  type PublicClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type { Call, TriptychWallet } from "../client";
import { TriptychError } from "../errors";
import { decodeApproval } from "./approval";
import { sessionKeyStatus } from "./key";
import { keyRelay } from "./key-relay";
import { sessionRelay } from "./relay";

const ENTRY_POINT = getEntryPoint("0.7");
const KERNEL = KERNEL_V3_1;

/** What a bot needs to trade for a smart account: what its owner copied from the app */
export interface SessionWalletConfig {
  /** Its chain is the one traded on */
  publicClient: PublicClient;
  /**
   * The `trp1:` line the smart account's owner copied from the Triptych app (Settings > Agents). A secret when the app
   * made the key: keep it in an environment variable
   */
  session: string;
  /** Only when the bot made its own key (`createSessionKey`) and the owner approved its address: that key */
  privateKey?: Hex;
}

type SendArgs = { calls?: readonly Call[]; to?: Address; data?: Hex; value?: bigint };

/** The `TriptychError` inside an error viem wrapped on its way out of the relay, if there is one */
function ownError(error: unknown): TriptychError | undefined {
  for (let e = error, depth = 0; e instanceof Error && depth < 8; e = e.cause, depth++)
    if (e instanceof TriptychError) return e;
  return undefined;
}

/** A session and the key that signs for it, checked against `publicClient`'s chain and each other */
async function sessionKey(config: SessionWalletConfig) {
  const chain = config.publicClient.chain;
  if (!chain) throw new TriptychError("INVALID_INPUT", "publicClient has no chain: create it with `chain`");
  const approval = await decodeApproval(config.session);
  const privateKey = config.privateKey ?? approval.privateKey;
  if (!privateKey)
    throw new TriptychError(
      "INVALID_INPUT",
      `This session is the approval of a key its bot made (${approval.key}): pass that key as \`privateKey\``,
      { key: approval.key },
    );
  const key = privateKeyToAccount(privateKey);
  if (approval.chainId !== chain.id)
    throw new TriptychError(
      "INVALID_INPUT",
      `The session is for chain ${approval.chainId}, publicClient is on ${chain.id}`,
    );
  if (!isAddressEqual(key.address, approval.key))
    throw new TriptychError(
      "INVALID_INPUT",
      `The session is for the key ${approval.key}, privateKey is ${key.address}'s`,
      { approved: approval.key, key: key.address },
    );
  return { chain, approval, key };
}

/** A session key's wallet: a `TriptychWallet`, and the address whose ETH pays its gas */
export type SessionWallet = TriptychWallet & {
  /** The session key's own address: send it ETH, it pays the gas of every action */
  gasAddress: Address;
};

/**
 * A session key as a wallet `createTriptychClient` takes: every intent and agent tool sends through the owner's smart
 * account, inside the limits the owner approved (Triptych's contracts only, an expiry, an action cap; it can't send
 * funds out).
 *
 * The key pays its own gas: its address (`wallet.gasAddress`) sends each action and must hold a little ETH. The smart
 * account pays nothing, and no bundler or paymaster is involved. Throws `INSUFFICIENT_GAS` when that address can't
 * pay, `SESSION_REFUSED` when the account's limits refuse an action (both before anything is sent), `SESSION_EXPIRED`
 * or `SESSION_REVOKED` when the key no longer works, and `REVERTED_ON_CHAIN` when an action was included and reverted.
 *
 * Swaps must go through the router (`swap({ via: "router" })`): the key may not call an aggregator's contract.
 */
export async function createSessionWallet(config: SessionWalletConfig): Promise<SessionWallet> {
  const { publicClient } = config;
  const { chain, approval, key } = await sessionKey(config);

  /** Why the key no longer works, if it doesn't */
  const ended = async (): Promise<TriptychError | undefined> => {
    if (approval.validUntil <= Date.now() / 1000)
      return new TriptychError(
        "SESSION_EXPIRED",
        `The session key expired on ${new Date(approval.validUntil * 1000).toISOString()}: its owner must approve it again`,
        { validUntil: approval.validUntil, key: approval.key },
      );
    if ((await sessionKeyStatus(publicClient, approval.account, approval.id, approval.nonce)) === "revoked")
      return new TriptychError("SESSION_REVOKED", "The smart account's owner revoked this session key", {
        account: approval.account,
        key: approval.key,
      });
    return undefined;
  };
  const over = await ended();
  if (over) throw over;

  const account = await deserializePermissionAccount(
    publicClient,
    ENTRY_POINT,
    KERNEL,
    approval.permission,
    await toECDSASigner({ signer: key }),
  );
  // The key is its own relay, so the action's fee is zero: the account pays nothing, the key's address pays the gas
  const client = createKernelAccountClient({
    account,
    chain,
    client: publicClient,
    bundlerTransport: sessionRelay(keyRelay(publicClient, key), publicClient, chain.id),
    pollingInterval: 300,
    userOperation: { estimateFeesPerGas: async () => ({ maxFeePerGas: 0n, maxPriorityFeePerGas: 0n }) },
  });

  const send = async (calls: readonly Call[]): Promise<Hex> => {
    try {
      return await client.sendTransaction({ calls });
    } catch (error) {
      throw (await ended().catch(() => undefined)) ?? ownError(error) ?? error;
    }
  };
  const callsOf = (args: SendArgs): readonly Call[] => {
    if (args.calls) return args.calls;
    if (!args.to) throw new TriptychError("INVALID_INPUT", "sendTransaction needs `calls` or `to`");
    return [{ to: args.to, data: args.data ?? "0x", value: args.value }];
  };
  // A smart account's client is not viem's WalletClient type: it sends the same calls, as one batch
  return {
    ...client,
    gasAddress: key.address,
    sendTransaction: (args: SendArgs) => send(callsOf(args)),
    writeContract: (args: Parameters<typeof encodeFunctionData>[0] & { address: Address; value?: bigint }) =>
      send([{ to: args.address, data: encodeFunctionData(args), value: args.value }]),
  } as unknown as SessionWallet;
}

/**
 * Sends the ETH left at a session key's address (its gas money) to `to`, by default the smart account it traded for:
 * for when the key has expired or been revoked, or the bot is done. Works whatever the key's state. Returns the
 * transaction's hash, or undefined when what is left wouldn't pay for the transfer
 */
export async function returnGas(config: SessionWalletConfig & { to?: Address }): Promise<Hex | undefined> {
  const { publicClient } = config;
  const { chain, approval, key } = await sessionKey(config);
  const to = config.to ?? approval.account;
  const [balance, gas, fees] = await Promise.all([
    publicClient.getBalance({ address: key.address }),
    publicClient.estimateGas({ account: key.address, to, value: 1n }).catch(() => 0n),
    publicClient.estimateFeesPerGas(),
  ]);
  const gasLimit = (gas * 120n) / 100n;
  const value = balance - gasLimit * fees.maxFeePerGas;
  if (gas === 0n || value <= 0n) return undefined;
  const wallet = createWalletClient({ account: key, chain, transport: custom(publicClient) });
  return wallet.sendTransaction({
    to,
    value,
    gas: gasLimit,
    maxFeePerGas: fees.maxFeePerGas,
    maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
  });
}
