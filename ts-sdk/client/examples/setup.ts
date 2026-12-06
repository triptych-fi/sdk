import { type Address, createPublicClient, createWalletClient, type Hex, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { robinhood } from "viem/chains";
import {
  createTriptychClient,
  getDeployment,
  type Prepared,
  preparedToJson,
  type RouterPlan,
  TriptychError,
  type TriptychWallet,
} from "../src/index";

// examples/.env, when there is one (see .env.example); what the shell already set wins
try {
  process.loadEnvFile(new URL(".env", import.meta.url));
} catch {}

const need = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`set ${name}`);
  return value;
};

export const chain = robinhood;
const transport = http(need("RPC_URL"));
const deployment = getDeployment(chain.id, process.env.DEPLOYMENT ?? "uniswap-v3");
if (!deployment) throw new Error(`no deployment named ${process.env.DEPLOYMENT} on chain ${chain.id}`);

const key = process.env.PRIVATE_KEY as Hex | undefined;
export const wallet: TriptychWallet | undefined = key
  ? createWalletClient({ account: privateKeyToAccount(key), chain, transport })
  : undefined;
// With a wallet the client sends with it; without one it still reads and prepares
export const triptych = createTriptychClient({
  publicClient: createPublicClient({ chain, transport }),
  wallet,
  deployment,
});
export const { weth, stable } = deployment.external;
export const account: Address = wallet?.account.address ?? (need("ACCOUNT") as Address);
export const sending = process.argv.includes("--send");
export const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));

/** Prints a prepared intent; with --send, sends its approvals and then the intent itself */
export async function show(name: string, preparing: Promise<Prepared<unknown, RouterPlan | undefined>>): Promise<void> {
  try {
    const prepared = await preparing;
    console.log(name, JSON.stringify(preparedToJson(prepared), null, 2));
    if (!sending) return;
    if (!wallet) throw new Error("set PRIVATE_KEY to send");
    if (prepared.warnings.some((w) => w.code === "WOULD_REVERT")) throw new Error("not sending: it would revert");
    const receipt = await prepared.execute(); // the missing approvals, then the intent
    console.log(name, receipt.status, receipt.transactionHash);
  } catch (error) {
    if (!(error instanceof TriptychError)) throw error;
    console.log(name, "failed:", JSON.stringify(error, null, 2));
  }
}
