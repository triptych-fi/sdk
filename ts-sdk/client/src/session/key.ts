import { type Address, concatHex, type Hex, type PublicClient, pad, parseAbi, zeroAddress } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

/**
 * A session key a bot makes for itself, when it would rather not be handed one: keep `privateKey` (an environment
 * variable) and give `address` to the smart account's owner, who approves it in the Triptych app (Settings > Agents,
 * "My agent has its own key") and hands back an approval with no secret in it
 */
export function createSessionKey(): { privateKey: Hex; address: Address } {
  const privateKey = generatePrivateKey();
  return { privateKey, address: privateKeyToAccount(privateKey).address };
}

/**
 * Where a session key stands on its smart account: "approved" (its owner signed for it, and it hasn't acted yet),
 * "active" (it has acted) or "revoked" (its owner took it back: it can never act again)
 */
export type SessionKeyStatus = "approved" | "active" | "revoked";

const kernelAbi = parseAbi([
  "function validationConfig(bytes21 vId) view returns ((uint32 nonce, address hook))",
  "function validNonceFrom() view returns (uint32)",
]);

/** A permission's id as the smart account (Kernel) keys it: the permission type's byte, then the id */
export const validationId = (permissionId: Hex): Hex =>
  concatHex(["0x02", pad(permissionId, { size: 20, dir: "right" })]);

/**
 * Reads `SessionKeyStatus` for the key whose permission on `account` is `permissionId` (`SessionApproval.id`).
 * `approvedAt` (`SessionApproval.nonce`) lets a key that never acted read "revoked" after its owner revoked every key
 * at once
 */
export async function sessionKeyStatus(
  publicClient: PublicClient,
  account: Address,
  permissionId: Hex,
  approvedAt?: number,
): Promise<SessionKeyStatus> {
  // The account is created by its first action: until then nothing is installed or revoked on it
  if (!(await publicClient.getCode({ address: account }))) return "approved";
  const kernel = { address: account, abi: kernelAbi } as const;
  const [{ nonce, hook }, validFrom] = await Promise.all([
    publicClient.readContract({ ...kernel, functionName: "validationConfig", args: [validationId(permissionId)] }),
    publicClient.readContract({ ...kernel, functionName: "validNonceFrom" }),
  ]);
  // The owner revoked every key: the account refuses the ones from before
  if ((nonce === 0 ? (approvedAt ?? validFrom) : nonce) < validFrom) return "revoked";
  if (nonce === 0) return "approved";
  return hook === zeroAddress ? "revoked" : "active";
}
