// A bot's session key on a user's smart account. Sends nothing.
//
// The owner creates the key in Triptych > Settings > Agents and copies it: set it as TRIPTYCH_SESSION, with RPC_URL,
// and run this. The key pays its own gas: this prints the address to send ETH to. A bot that would rather make its
// own key runs this with `--new-key` first.
//
//   pnpm tsx examples/session-key.ts
//   pnpm tsx examples/session-key.ts --new-key
import { createPublicClient, formatEther, type Hex, http, type PublicClient } from "viem";
import { robinhood } from "viem/chains";
import { createTriptychClient, getDeployment, TriptychError } from "../src/index";
import { createSessionKey, createSessionWallet, decodeApproval, sessionKeyStatus } from "../src/session/index";

try {
  process.loadEnvFile(new URL(".env", import.meta.url));
} catch {}

if (process.argv.includes("--new-key")) {
  const key = createSessionKey();
  console.log("1. Keep this secret, as an environment variable:");
  console.log(`   TRIPTYCH_SESSION_KEY=${key.privateKey}`);
  console.log('2. The owner opens Triptych > Settings > Agents, picks "My agent has its own key" and approves:');
  console.log(`   ${key.address}`);
  console.log("3. Set the approval the app shows as TRIPTYCH_SESSION, then run this again without --new-key.");
  process.exit(0);
}

const { RPC_URL, TRIPTYCH_SESSION, TRIPTYCH_SESSION_KEY } = process.env;
if (!RPC_URL || !TRIPTYCH_SESSION) throw new Error("set RPC_URL and TRIPTYCH_SESSION");

const publicClient = createPublicClient({ chain: robinhood, transport: http(RPC_URL) }) as PublicClient;
const deployment = getDeployment(robinhood.id, process.env.DEPLOYMENT ?? "uniswap-v3");
if (!deployment) throw new Error(`no deployment named ${process.env.DEPLOYMENT} on chain ${robinhood.id}`);

try {
  const wallet = await createSessionWallet({
    publicClient,
    session: TRIPTYCH_SESSION,
    privateKey: TRIPTYCH_SESSION_KEY as Hex | undefined,
  });
  const triptych = createTriptychClient({ publicClient, wallet, deployment });
  const session = await decodeApproval(TRIPTYCH_SESSION);
  const status = await sessionKeyStatus(publicClient, session.account, session.id);
  console.log(`Trading for the smart account ${wallet.account.address} on ${triptych.deployment.key}`);
  console.log(`The key is ${status} until ${new Date(session.validUntil * 1000).toISOString()}`);
  const gas = await publicClient.getBalance({ address: wallet.gasAddress });
  console.log(`It pays its own gas from ${wallet.gasAddress}, which holds ${formatEther(gas)} ETH`);
  console.log('Every intent now sends through it: triptych.openPosition(...), triptych.swap({ via: "router", ... })');
} catch (error) {
  // SESSION_EXPIRED, SESSION_REVOKED: ask the owner for a new key. INVALID_INPUT: not a session, or the wrong key for it
  if (error instanceof TriptychError) console.error(`${error.code}: ${error.message}`);
  else throw error;
}
