import { type Address, type Hex, isAddress, isHex } from "viem";
import { TriptychError } from "../errors";

const PREFIX = "trp1:";

/**
 * What a smart account's owner copies from the Triptych app (Settings > Agents) for a bot: a session key's limits,
 * signed. With `privateKey` inside (the app made the key) the text is a secret, shown once. Without it (the bot made
 * the key) it holds no secret: it does nothing without the bot's own key
 */
export interface SessionApproval {
  chainId: number;
  /** The smart account the key trades for */
  account: Address;
  /** The session key's address */
  key: Address;
  /** The key's permission on the account (`sessionKeyStatus`) */
  id: Hex;
  /** Unix seconds: the key stops working then */
  validUntil: number;
  /** ZeroDev's serialized permission account: the key's limits and the owner's signature that enables them */
  permission: string;
  /** The session key itself, when the app made it */
  privateKey?: Hex;
  /** The smart account's key generation when it was approved: lower than the account's now means every key was revoked */
  nonce?: number;
}

const piped = async (bytes: Uint8Array<ArrayBuffer>, through: CompressionStream | DecompressionStream) =>
  new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(through)).arrayBuffer());

const toBase64 = (bytes: Uint8Array): string => {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
};
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

/**
 * The approval as one line of text, for a clipboard or an environment variable. `permission` is base64 of JSON:
 * it is packed as the JSON itself, which compresses to less than half
 */
export async function encodeApproval(approval: SessionApproval): Promise<string> {
  const plain = { ...approval, permission: new TextDecoder().decode(fromBase64(approval.permission)) };
  const packed = await piped(new TextEncoder().encode(JSON.stringify(plain)), new CompressionStream("gzip"));
  return PREFIX + toBase64(packed);
}

const notAnApproval = (cause?: unknown) =>
  new TriptychError(
    "INVALID_INPUT",
    "Not a Triptych session key: copy it again from the app (Settings > Agents)",
    {},
    { cause },
  );

/** Reads `encodeApproval`'s text back; `INVALID_INPUT` when it is anything else */
export async function decodeApproval(text: string): Promise<SessionApproval> {
  const trimmed = text.trim();
  if (!trimmed.startsWith(PREFIX)) throw notAnApproval();
  let approval: SessionApproval;
  try {
    const packed = await piped(fromBase64(trimmed.slice(PREFIX.length)), new DecompressionStream("gzip"));
    approval = JSON.parse(new TextDecoder().decode(packed));
    approval.permission = toBase64(new TextEncoder().encode(approval.permission));
  } catch (error) {
    throw notAnApproval(error);
  }
  const sound =
    Number.isInteger(approval.chainId) &&
    isAddress(approval.account) &&
    isAddress(approval.key) &&
    isHex(approval.id) &&
    Number.isInteger(approval.validUntil) &&
    typeof approval.permission === "string" &&
    (approval.privateKey === undefined || isHex(approval.privateKey)) &&
    (approval.nonce === undefined || typeof approval.nonce === "number");
  if (!sound) throw notAnApproval();
  return approval;
}
