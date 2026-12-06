import type { Address, PublicClient } from "viem";
import {
  triptychErrorsAbi,
  triptychLensAbi,
  triptychMarketManagerAbi,
  triptychOracleAbi,
  triptychPositionManagerAbi,
  triptychRiskConfigAbi,
  triptychRouterAbi,
} from "../abis";
import { TriptychError } from "../errors";
import { batched } from "./batch";
import type { TriptychDeployment } from "./deployment";
import type { PermitMode, TriptychWallet } from "./types";

/** What `createBaseClient` takes */
export interface BaseClientConfig {
  publicClient: PublicClient;
  deployment: TriptychDeployment;
  /**
   * The wallet that sends, so no call has to name it: `send()` and `execute()` use it, and the intents take its
   * address as their `account`. A function is read at each call, for a wallet that can change (a browser wallet
   * switching accounts). Without one the client still reads and prepares, and `send(wallet)` takes the wallet
   */
  wallet?: TriptychWallet | (() => TriptychWallet | undefined);
  /** The deadline `execute` uses when its options name none, read at each call (default 20 minutes) */
  deadlineSeconds?: () => number;
  /** What a wallet signs for the tokens a send pulls when its options don't say, read at each call (default "exact") */
  permitMode?: () => PermitMode;
  /** How long a "standing" allowance lasts, in seconds, read at each call (default 30 days); 0: it never expires */
  standingSeconds?: () => number;
}

// The router and lens revert with other contracts' errors too (the core's, the adapters', Permit2's, the token
// helper's): given the generated list of them all, viem names any revert
const makeRouterAbiWithErrors = () => [...triptychRouterAbi, ...triptychErrorsAbi] as const;
const makeLensAbiWithErrors = () => [...triptychLensAbi, ...triptychErrorsAbi] as const;

type RouterAbiWithErrors = ReturnType<typeof makeRouterAbiWithErrors>;
type LensAbiWithErrors = ReturnType<typeof makeLensAbiWithErrors>;

let cachedRouterAbi: RouterAbiWithErrors | undefined;
let cachedLensAbi: LensAbiWithErrors | undefined;
const routerAbiWithErrors = (): RouterAbiWithErrors => (cachedRouterAbi ??= makeRouterAbiWithErrors());
const lensAbiWithErrors = (): LensAbiWithErrors => (cachedLensAbi ??= makeLensAbiWithErrors());

type Target<Abi> = { readonly address: Address; readonly abi: Abi };

/** What every part of the base client shares: the batched public client and the deployment's contracts */
export interface ClientContext {
  readonly publicClient: PublicClient;
  readonly deployment: TriptychDeployment;
  /** The wallet the client was made with, now; undefined without one */
  readonly wallet: () => TriptychWallet | undefined;
  readonly deadlineSeconds?: () => number;
  readonly permitMode?: () => PermitMode;
  readonly standingSeconds?: () => number;
  readonly router: Target<RouterAbiWithErrors>;
  readonly lens: Target<LensAbiWithErrors>;
  readonly positionManager: Target<typeof triptychPositionManagerAbi>;
  readonly marketManager: Target<typeof triptychMarketManagerAbi>;
  readonly oracle: Target<typeof triptychOracleAbi>;
  readonly riskConfig: Target<typeof triptychRiskConfigAbi>;
}

export function clientContext({
  publicClient,
  deployment,
  wallet,
  deadlineSeconds,
  permitMode,
  standingSeconds,
}: BaseClientConfig): ClientContext {
  const { contracts } = deployment;
  const router = { address: contracts.router, abi: routerAbiWithErrors() } as const;
  return {
    publicClient: batched(publicClient),
    deployment,
    wallet: typeof wallet === "function" ? wallet : () => wallet,
    deadlineSeconds,
    permitMode,
    standingSeconds,
    router,
    lens: { address: contracts.lens, abi: lensAbiWithErrors() },
    positionManager: { address: contracts.positionManager, abi: triptychPositionManagerAbi },
    marketManager: { address: contracts.marketManager, abi: triptychMarketManagerAbi },
    oracle: { address: contracts.oracle, abi: triptychOracleAbi },
    riskConfig: { address: contracts.riskConfig, abi: triptychRiskConfigAbi },
  };
}

/** A lender's ERC-6909 id in the market manager: its market's asset */
export const lenderId = (asset: Address): bigint => BigInt(asset);

/** Ensures `wallet` is connected to `chainId` before any signature or transaction */
export function assertWalletChain(chainId: number, wallet: TriptychWallet): void {
  const walletChainId = wallet.chain?.id;
  if (walletChainId !== chainId) {
    throw new TriptychError(
      "INVALID_INPUT",
      walletChainId === undefined
        ? `Wallet has no chain configured (expected chain ${chainId})`
        : `Wallet is on chain ${walletChainId}, expected ${chainId}`,
      { chainId, walletChainId },
    );
  }
}
