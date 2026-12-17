import type { Address, Hex } from "viem";
import { deployments } from "../generated/deployments";

/**
 * One Triptych deployment: a DEX's adapter and periphery, the set it borrows from (market manager, position manager), and its
 * chain's shared (factory, oracle, risk config) and external contracts. Several DEXes can share one set (Core:
 * Uniswap v3 and v4): their deployments have the same market manager and position manager.
 */
export interface TriptychDeployment {
  chain: string;
  chainId: number;
  /** The DEX: "uniswap-v3", "uniswap-v4", "fables", … */
  key: string;
  /** Its DEX's name ("Uniswap v3") */
  name: string;
  /** Its set's name in TriptychFactory: "Core" for each DEX that shares it, the DEX's own name when isolated */
  set: string;
  /**
   * Its set's key, the `deployment` of the indexer's lending rows (lenders, market history, bad debt): "core" for
   * each DEX that shares Core, the DEX's own key when isolated. Positions and trades are under the DEX's `key`
   */
  setKey: string;
  /**
   * Whether its set takes this one adapter for good. A set that isn't isolated is shared: its DEXes borrow from the
   * same markets
   */
  isolated: boolean;
  /** The adapter's index in its set, the top byte of its positions' ids (`positionAdapterIndex`): 0 when isolated */
  adapterIndex: number;
  startBlock: number;
  /** Set only after verifying that the deployed router supports final position bounds (action 21). */
  checkPosition?: boolean;
  /** Router supports a single bounded repayment (action 22). */
  repayAtLeast?: boolean;
  contracts: {
    factory: Address;
    /** The factory's admin (absent in older deployments) */
    timelock?: Address;
    oracle: Address;
    marketManager: Address;
    positionManager: Address;
    /** The one risk config of every DEX (`factory.riskConfig()`); settings are keyed by `adapter` */
    riskConfig: Address;
    /** The DEX adapter of this position manager */
    adapter: Address;
    /** The DEX's own router (TriptychUniswapV3Router, …): it swaps on that DEX only */
    router: Address;
    automator: Address;
    lens: Address;
  };
  external: {
    weth: Address;
    stable: Address;
    permit2: Address;
    uniswapV3PositionManager: Address;
    uniswapV4PositionManager: Address;
    uniswapV4StateView: Address;
    /** Uniswap's QuoterV2 and V4Quoter (absent in older files) */
    uniswapV3Quoter?: Address;
    uniswapV4Quoter?: Address;
    /** Fables' emission stream, where a Fables position's FABLES is claimed (where the chain has a "fables" deployment) */
    fablesEmissionStream?: Address;
  };
  /** The ETH / dollar pair's key in this deployment's risk config */
  pairKey: Hex;
}

/** Every built-in Triptych deployment across supported chains and DEXes */
export const DEPLOYMENTS: readonly TriptychDeployment[] = deployments as unknown as readonly TriptychDeployment[];

/** Every deployment on `chainId` (one per DEX) */
export function getDeployments(chainId: number): TriptychDeployment[] {
  return DEPLOYMENTS.filter((d) => d.chainId === chainId);
}

/** The deployment of DEX `key` on `chainId`, or undefined where it isn't deployed */
export function getDeployment(chainId: number, key: string): TriptychDeployment | undefined {
  return DEPLOYMENTS.find((d) => d.chainId === chainId && d.key === key);
}
