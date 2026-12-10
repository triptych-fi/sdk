import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type Address,
  createPublicClient,
  custom,
  encodeAbiParameters,
  encodeErrorResult,
  encodeEventTopics,
  type Hex,
  type PublicClient,
  parseEther,
  toHex,
  zeroAddress,
} from "viem";
import { entryPoint07Abi, entryPoint07Address } from "viem/account-abstraction";
import { privateKeyToAccount } from "viem/accounts";
import { robinhood } from "viem/chains";
import { TriptychError } from "../src";
import {
  callGasLimitOf,
  createSessionKey,
  createSessionWallet,
  decodeApproval,
  encodeApproval,
  isSponsorshipRefusal,
  keyRelay,
  NO_POLICY_MATCH,
  type SessionApproval,
  SPONSORSHIP_LIMIT_REACHED,
  sessionKeyStatus,
  sessionRelay,
} from "../src/session";

const ACCOUNT: Address = "0x991D1b04049737A1D6183cFdE86DB9AAEda0c04B";
const ID: Hex = "0x12345678";
const HOUR = 3600;
const now = () => Math.floor(Date.now() / 1000);

const codeOf = async (run: () => Promise<unknown>) => {
  try {
    await run();
    return "no error";
  } catch (error) {
    return error instanceof TriptychError ? error.code : String(error);
  }
};

const approvalFor = (key: Address, over: Partial<SessionApproval> = {}): SessionApproval => ({
  chainId: robinhood.id,
  account: ACCOUNT,
  key,
  id: ID,
  validUntil: now() + HOUR,
  // ZeroDev's blob is base64 of UTF-8 JSON
  permission: Buffer.from(JSON.stringify({ permissionParams: { policies: [] }, note: "é" })).toString("base64"),
  ...over,
});

test("a new session key's address is its private key's", () => {
  const key = createSessionKey();
  assert.equal(privateKeyToAccount(key.privateKey).address, key.address);
  assert.notEqual(createSessionKey().privateKey, key.privateKey);
});

test("an approval reads back as it was written, from one line of text", async () => {
  const approval = approvalFor(createSessionKey().address);
  const text = await encodeApproval(approval);
  assert.match(text, /^trp1:[A-Za-z0-9+/=]+$/);
  assert.deepEqual(await decodeApproval(`  ${text}\n`), approval);
});

test("anything that isn't an approval is INVALID_INPUT", async () => {
  const text = await encodeApproval(approvalFor(createSessionKey().address));
  for (const bad of ["", "0xabc", "trp1:not base64!", `trp1:${btoa("not gzip")}`, text.slice(0, -40)])
    assert.equal(await codeOf(() => decodeApproval(bad)), "INVALID_INPUT", bad);
  const noKey = await encodeApproval({ ...approvalFor(zeroAddress), key: "nope" as Address });
  assert.equal(await codeOf(() => decodeApproval(noKey)), "INVALID_INPUT");
});

/** A chain where the account has `code`, its permission's config is `nonce`, `hook`, and keys from before `validFrom` are revoked */
const chainWith = (code: Hex | undefined, nonce = 0, hook: Address = zeroAddress, validFrom = 0) =>
  ({
    chain: robinhood,
    getCode: async () => code,
    readContract: async ({ functionName }: { functionName: string }) =>
      functionName === "validNonceFrom" ? validFrom : { nonce, hook },
  }) as unknown as PublicClient;

test("a key reads approved until it acts, active once it has, revoked once its owner took it back", async () => {
  const one: Address = "0x0000000000000000000000000000000000000001";
  assert.equal(await sessionKeyStatus(chainWith(undefined), ACCOUNT, ID), "approved");
  assert.equal(await sessionKeyStatus(chainWith("0x60"), ACCOUNT, ID), "approved");
  assert.equal(await sessionKeyStatus(chainWith("0x60", 1, one), ACCOUNT, ID), "active");
  assert.equal(await sessionKeyStatus(chainWith("0x60", 1, zeroAddress), ACCOUNT, ID), "revoked");
});

test("after its owner revoked every key, a key from before reads revoked, used or not, and one approved after doesn't", async () => {
  const one: Address = "0x0000000000000000000000000000000000000001";
  assert.equal(await sessionKeyStatus(chainWith("0x60", 1, one, 2), ACCOUNT, ID), "revoked");
  assert.equal(await sessionKeyStatus(chainWith("0x60", 0, zeroAddress, 2), ACCOUNT, ID, 1), "revoked");
  assert.equal(await sessionKeyStatus(chainWith("0x60", 0, zeroAddress, 2), ACCOUNT, ID, 2), "approved");
  assert.equal(await sessionKeyStatus(chainWith("0x60", 2, one, 2), ACCOUNT, ID), "active");
});

test("a session wallet refuses a wrong key, a wrong chain, an expired key and a revoked one before sending anything", async () => {
  const key = createSessionKey();
  const wallet = (approval: SessionApproval, publicClient = chainWith(undefined), passKey = true) =>
    encodeApproval(approval).then((session) =>
      createSessionWallet({
        publicClient,
        session,
        privateKey: passKey ? key.privateKey : undefined,
      }),
    );
  assert.equal(await codeOf(() => wallet(approvalFor(createSessionKey().address))), "INVALID_INPUT");
  assert.equal(await codeOf(() => wallet(approvalFor(key.address, { chainId: 1 }))), "INVALID_INPUT");
  assert.equal(await codeOf(() => wallet(approvalFor(key.address, { validUntil: now() - 1 }))), "SESSION_EXPIRED");
  assert.equal(await codeOf(() => wallet(approvalFor(key.address), chainWith("0x60", 1))), "SESSION_REVOKED");
  // The app made the key: it rides inside the session, and nothing else is passed
  const inside = approvalFor(key.address, { privateKey: key.privateKey });
  assert.deepEqual(await decodeApproval(await encodeApproval(inside)), inside);
  assert.equal(await codeOf(() => wallet(inside, chainWith("0x60", 1), false)), "SESSION_REVOKED");
  // The bot made the key and didn't pass it
  assert.equal(await codeOf(() => wallet(approvalFor(key.address), chainWith(undefined), false)), "INVALID_INPUT");
});

/** A bundler answering each method from `answers`, behind the relay's fixes; the chain estimates `ownGas` for the calls */
const relayWith = (answers: Record<string, unknown>, ownGas: bigint) => {
  const asked: string[] = [];
  const base = custom({
    async request({ method }: { method: string }) {
      asked.push(method);
      const answer = answers[method];
      if (answer instanceof Error) throw answer;
      return answer;
    },
  });
  const publicClient = { estimateGas: async () => ownGas } as unknown as PublicClient;
  const { request } = sessionRelay(base, publicClient, robinhood.id)({ retryCount: 0 });
  return { asked, request: (method: string, params: unknown[] = []) => request({ method, params } as never) };
};

test("the calls' gas is the higher of the bundler's estimate and the chain's, raised by half", async () => {
  const op = { sender: ACCOUNT, callData: "0x" };
  const answers = { eth_estimateUserOperationGas: { callGasLimit: toHex(400_000n), preVerificationGas: "0x1" } };
  const low = (await relayWith(answers, 600_000n).request("eth_estimateUserOperationGas", [op, ACCOUNT])) as {
    callGasLimit: Hex;
    preVerificationGas: Hex;
  };
  assert.equal(BigInt(low.callGasLimit), 900_000n);
  assert.equal(low.preVerificationGas, "0x1");
  const high = (await relayWith(answers, 100n).request("eth_estimateUserOperationGas", [op, ACCOUNT])) as {
    callGasLimit: Hex;
  };
  assert.equal(BigInt(high.callGasLimit), 600_000n);
});

test("a sponsor's own gas number for the calls gets the same margin", async () => {
  const chain = (ownGas: bigint) => ({ estimateGas: async () => ownGas }) as unknown as PublicClient;
  const op = { sender: ACCOUNT, callData: "0x" as Hex };
  // The compound of 2026-12-07: the sponsor said 485,073 and the calls needed 513,476
  assert.equal(await callGasLimitOf(chain(516_994n), op, ACCOUNT, 485_073n), 775_491n);
  assert.equal(await callGasLimitOf(chain(100n), op, ACCOUNT, 400_000n), 600_000n);
  // The chain's estimate failed: the sponsor's number, raised
  const failing = { estimateGas: () => Promise.reject(new Error("no")) } as unknown as PublicClient;
  assert.equal(await callGasLimitOf(failing, op, ACCOUNT, 400_000n), 600_000n);
});

test("an included action that reverted throws REVERTED_ON_CHAIN with its transaction, not a hash that reads as done", async () => {
  const receipt = {
    success: false,
    reason: "0x",
    sender: ACCOUNT,
    userOpHash: `0x${"aa".repeat(32)}`,
    actualGasCost: "0x3e8",
    receipt: { transactionHash: `0x${"bb".repeat(32)}` },
  };
  const reverted = relayWith({ eth_getUserOperationReceipt: receipt }, 0n);
  await assert.rejects(reverted.request("eth_getUserOperationReceipt"), (error: TriptychError) => {
    assert.equal(error.code, "REVERTED_ON_CHAIN");
    assert.deepEqual(error.details, {
      transactionHash: receipt.receipt.transactionHash,
      reason: "0x",
      gasCost: "1000",
    });
    return true;
  });
  const landed = relayWith({ eth_getUserOperationReceipt: { ...receipt, success: true } }, 0n);
  assert.equal(((await landed.request("eth_getUserOperationReceipt")) as typeof receipt).success, true);
});

const TX_HASH: Hex = `0x${"cc".repeat(32)}`;
/** A signed action as a smart account's client hands it to its relay */
const OP = {
  sender: ACCOUNT,
  nonce: "0x7",
  callData: "0x1234",
  callGasLimit: "0x30d40",
  verificationGasLimit: "0x4c4b40",
  preVerificationGas: "0x0",
  maxFeePerGas: "0x0",
  maxPriorityFeePerGas: "0x0",
  signature: `0x${"22".repeat(65)}`,
} as const;

/**
 * A session key as its own relay, over a chain where its address holds `eth`, the account has `code`, and the
 * EntryPoint refuses the action with `failedOp` or the calls revert (`callsRevert`)
 */
function keyRelayOn(chain: { eth: bigint; code?: Hex; failedOp?: string; callsRevert?: boolean; success?: boolean }) {
  const key = privateKeyToAccount(createSessionKey().privateKey);
  const asked: string[] = [];
  let userOpHash: Hex = "0x";
  const publicClient = createPublicClient({
    chain: robinhood,
    transport: custom(
      {
        async request({ method, params }: { method: string; params: [{ to?: Address }] }) {
          asked.push(method);
          switch (method) {
            case "eth_chainId":
              return toHex(robinhood.id);
            case "eth_getBalance":
              return toHex(chain.eth);
            case "eth_getCode":
              return chain.code ?? "0x";
            case "eth_maxPriorityFeePerGas":
              return "0x1";
            case "eth_getBlockByNumber":
              return { number: "0x1", baseFeePerGas: toHex(20_000_000n), timestamp: "0x1", transactions: [] };
            case "eth_getTransactionCount":
              return "0x0";
            case "eth_estimateGas": {
              // The calls, as the EntryPoint sends them to the account
              if (params[0].to === ACCOUNT) {
                if (chain.callsRevert || !chain.code) throw { code: 3, message: "execution reverted", data: "0x" };
                return toHex(200_000n);
              }
              if (chain.failedOp)
                throw {
                  code: 3,
                  message: "execution reverted",
                  data: encodeErrorResult({ abi: entryPoint07Abi, errorName: "FailedOp", args: [0n, chain.failedOp] }),
                };
              return toHex(1_000_000n);
            }
            case "eth_sendRawTransaction":
              return TX_HASH;
            case "eth_getTransactionReceipt":
              return {
                status: "0x1",
                gasUsed: toHex(800_000n),
                effectiveGasPrice: toHex(20_000_000n),
                transactionHash: TX_HASH,
                logs: [
                  {
                    address: entryPoint07Address,
                    topics: encodeEventTopics({
                      abi: entryPoint07Abi,
                      eventName: "UserOperationEvent",
                      args: { userOpHash, sender: ACCOUNT, paymaster: zeroAddress },
                    }),
                    data: encodeAbiParameters(
                      [{ type: "uint256" }, { type: "bool" }, { type: "uint256" }, { type: "uint256" }],
                      [7n, chain.success ?? true, 0n, 700_000n],
                    ),
                    blockNumber: "0x1",
                    logIndex: "0x0",
                    transactionIndex: "0x0",
                    transactionHash: TX_HASH,
                    blockHash: TX_HASH,
                    removed: false,
                  },
                ],
              };
            default:
              return null;
          }
        },
      },
      { retryCount: 0 },
    ),
  }) as PublicClient;
  const { request } = keyRelay(publicClient, key)({ retryCount: 0 });
  return {
    asked,
    request: (method: string, params: unknown[] = []) => request({ method, params } as never),
    send: async () => {
      userOpHash = (await request({
        method: "eth_sendUserOperation",
        params: [OP, entryPoint07Address],
      } as never)) as Hex;
      return userOpHash;
    },
  };
}

test("a key as its own relay sizes an action at no fee: the chain's estimate of its calls, and nothing for a bundler", async () => {
  const estimate = (chain: Parameters<typeof keyRelayOn>[0]) =>
    keyRelayOn(chain).request("eth_estimateUserOperationGas", [OP, entryPoint07Address]) as Promise<{
      callGasLimit: Hex;
      preVerificationGas: Hex;
    }>;
  const sized = await estimate({ eth: 0n, code: "0x60" });
  assert.equal(BigInt(sized.callGasLimit), 200_000n);
  assert.equal(BigInt(sized.preVerificationGas), 0n);
  // No account yet: its first action creates it, so the calls get a fixed allowance
  assert.equal(BigInt((await estimate({ eth: 0n })).callGasLimit), 3_000_000n);
  // The account exists and the calls revert: refused before anything is signed
  await assert.rejects(estimate({ eth: 0n, code: "0x60", callsRevert: true }));
});

test("a key with no ETH for an action's gas is INSUFFICIENT_GAS, with its address and what it needs, and nothing is sent", async () => {
  const relay = keyRelayOn({ eth: 1n, code: "0x60" });
  await assert.rejects(relay.send(), (wrapped: Error) => {
    const error = wrapped.cause as TriptychError;
    assert.equal(error.code, "INSUFFICIENT_GAS");
    assert.equal(error.details.balance, "1");
    assert.ok(BigInt(error.details.needed as string) > 1n);
    return true;
  });
  assert.ok(!relay.asked.includes("eth_sendRawTransaction"));
});

test("an action the smart account's limits refuse is SESSION_REFUSED with the EntryPoint's reason, and nothing is sent", async () => {
  const relay = keyRelayOn({ eth: parseEther("1"), code: "0x60", failedOp: "AA24 signature error" });
  await assert.rejects(relay.send(), (wrapped: Error) => {
    const error = wrapped.cause as TriptychError;
    assert.equal(error.code, "SESSION_REFUSED");
    assert.equal(error.details.reason, "AA24 signature error");
    return true;
  });
  assert.ok(!relay.asked.includes("eth_sendRawTransaction"));
});

test("a key with ETH sends the action itself, once, and reads its outcome from the transaction's receipt", async () => {
  const relay = keyRelayOn({ eth: parseEther("1"), code: "0x60" });
  assert.equal(await relay.request("eth_getUserOperationReceipt", [`0x${"dd".repeat(32)}`]), null);
  const hash = await relay.send();
  assert.equal(relay.asked.filter((method) => method === "eth_sendRawTransaction").length, 1);
  const receipt = (await relay.request("eth_getUserOperationReceipt", [hash])) as {
    success: boolean;
    actualGasCost: Hex;
    receipt: { transactionHash: Hex };
  };
  assert.equal(receipt.success, true);
  assert.equal(receipt.receipt.transactionHash, TX_HASH);
  // What the key's address paid: the gas used at the price paid
  assert.equal(BigInt(receipt.actualGasCost), 800_000n * 20_000_000n);

  const reverted = keyRelayOn({ eth: parseEther("1"), code: "0x60", success: false });
  const revertedReceipt = (await reverted.request("eth_getUserOperationReceipt", [await reverted.send()])) as {
    success: boolean;
  };
  assert.equal(revertedReceipt.success, false);
});

// Fixtures in the shapes viem throws (viem/errors: RpcRequestError, HttpRequestError, TimeoutError), as plain objects:
// what the classifier reads is the shape, not the class

/** viem's RpcRequestError for a JSON-RPC error body `{ code, message }`, wrapped as an action's error is */
const rpcError = (code: number, message: string) => {
  const cause = Object.assign(new Error("RPC Request failed."), {
    name: "RpcRequestError",
    shortMessage: "RPC Request failed.",
    code,
    details: message,
  });
  return Object.assign(new Error("RPC Request failed."), { shortMessage: "RPC Request failed.", cause });
};

/** viem's HttpRequestError: the relay answered with an HTTP error status, or not at all */
const httpError = (status: number | undefined, details: string) =>
  Object.assign(new Error("HTTP request failed."), {
    name: "HttpRequestError",
    shortMessage: "HTTP request failed.",
    status,
    details,
  });

test("ZeroDev's no-policy answer is a refusal", () => {
  assert.equal(isSponsorshipRefusal(rpcError(-32500, NO_POLICY_MATCH)), true);
  assert.equal(isSponsorshipRefusal(rpcError(-32602, `paymaster error: ${NO_POLICY_MATCH}`)), true);
});

test("ZeroDev's used-up monthly limit is a refusal, though it comes as an HTTP error", () => {
  const body = '"You have hit your monthly gas sponsorship limit. Please upgrade your billing plan."';
  assert.ok(body.includes(SPONSORSHIP_LIMIT_REACHED));
  for (const status of [400, 402, 403, 429, undefined])
    assert.equal(isSponsorshipRefusal(httpError(status, body)), true, String(status));
  assert.equal(isSponsorshipRefusal(rpcError(-32500, body)), true);
});

test("an action that fails anyway is not a refusal", () => {
  assert.equal(isSponsorshipRefusal(rpcError(-32500, "AA23 reverted duplicate permissionHash")), false);
  assert.equal(isSponsorshipRefusal(rpcError(-32500, "AA21 didn't pay prefund")), false);
  assert.equal(isSponsorshipRefusal(rpcError(-32521, "execution reverted: transfer amount exceeds balance")), false);
});

test("loose words that only sound like a refusal are not one", () => {
  for (const message of [
    "Rate limit exceeded",
    "No gas policy found",
    "Insufficient credits",
    "UserOperation not sponsored",
    "gas limit exceeds block gas limit",
  ])
    assert.equal(isSponsorshipRefusal(rpcError(-32500, message)), false, message);
});

test("a relay that answers with an HTTP error or not at all is not a refusal", () => {
  assert.equal(isSponsorshipRefusal(httpError(429, `Too Many Requests: ${NO_POLICY_MATCH}`)), false);
  assert.equal(isSponsorshipRefusal(httpError(503, "Service Unavailable")), false);
  assert.equal(isSponsorshipRefusal(new TypeError("fetch failed")), false);
  assert.equal(
    isSponsorshipRefusal(Object.assign(new Error("The request took too long"), { name: "TimeoutError" })),
    false,
  );
});

test("an unknown error, or the words outside a JSON-RPC error, is not a refusal", () => {
  assert.equal(isSponsorshipRefusal(undefined), false);
  assert.equal(isSponsorshipRefusal("boom"), false);
  assert.equal(isSponsorshipRefusal(new Error(NO_POLICY_MATCH)), false);
});
