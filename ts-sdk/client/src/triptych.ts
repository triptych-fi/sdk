import type { Address } from "viem";
import { type BaseClient, createBaseClient } from "./client";
import type { ProofsUrl } from "./dexes";
import { TriptychError } from "./errors";
import {
  type AddMarginArgs,
  addMargin,
  type ClosePositionArgs,
  claimRewards,
  closePosition,
  collectFees,
  collectLeftoverFees,
  compound,
  type LiquidateArgs,
  leftover,
  liquidate,
  type OpenPositionArgs,
  openPosition,
  type PositionArgs,
  type RemoveMarginArgs,
  type RepayArgs,
  removeMargin,
  repay,
  type SetLeverageArgs,
  type SupplyArgs,
  type SwapArgs,
  setLeverage,
  supply,
  swap,
  type WithdrawArgs,
  withdraw,
} from "./intents";

/** An intent's arguments with `account` optional: a client made with a `wallet` fills it in */
export type Mine<T extends { account: Address }> = Omit<T, "account"> & { account?: Address };

/**
 * The SDK's entry point for one deployment (one DEX on one chain): every read and write of the base client, plus the
 * intents, one call per thing a user does. Each intent is also a standalone function taking the client first
 * (`openPosition(triptych, args)`), for bundles that want only what they use.
 *
 * Every intent prepares first and signs nothing: it returns a preview, warnings, missing approvals, `send` and
 * `execute` (approvals, the action and its receipt in one call). Made with a `wallet`, the client sends with it and
 * uses its address as each intent's `account`.
 *
 * Reads are batched through Multicall3 where the chain has it, whether or not `publicClient` was set up to batch.
 * An open prepares in two or three RPC requests.
 *
 * @example
 * const publicClient = createPublicClient({ chain: robinhood, transport: http() });
 * const triptych = createTriptychClient({ publicClient, wallet, deployment: getDeployment(robinhood.id, "uniswap-v3")! });
 * const supply = await triptych.supply({ asset, amount });
 * console.log(supply.preview, supply.warnings);
 * await supply.execute();
 */
export function createTriptychClient(config: Parameters<typeof createBaseClient>[0]) {
  const base: BaseClient = createBaseClient(config);
  /** `args` with the client's wallet as the account when they name none */
  const own = <T extends { account?: Address }>(args: T): T => ({
    ...args,
    account: args.account ?? base.wallet()?.account.address,
  });
  /** The same for an intent that can't be prepared without an account */
  const mine = <T extends { account: Address }>(args: Mine<T>): T => {
    const account = args.account ?? base.wallet()?.account.address;
    if (!account) throw new TriptychError("INVALID_INPUT", "No account: pass one, or make the client with `wallet`");
    return { ...args, account } as unknown as T;
  };
  return {
    ...base,
    /** Opens a leveraged liquidity position. {@link openPosition} */
    openPosition: (args: OpenPositionArgs) => openPosition(base, own(args)),
    /** Closes a position entirely and repays its debts. {@link closePosition} */
    closePosition: (args: Mine<ClosePositionArgs>) => closePosition(base, mine(args)),
    /** Adds margin from the wallet: lower leverage. {@link addMargin} */
    addMargin: (args: Mine<AddMarginArgs>) => addMargin(base, mine(args)),
    /** Takes margin out to the wallet: higher leverage. {@link removeMargin} */
    removeMargin: (args: Mine<RemoveMarginArgs>) => removeMargin(base, mine(args)),
    /** Repays debt from the wallet. {@link repay} */
    repay: (args: Mine<RepayArgs>) => repay(base, mine(args)),
    /** Moves a position to a target leverage without touching the wallet. {@link setLeverage} */
    setLeverage: (args: Mine<SetLeverageArgs>) => setLeverage(base, mine(args)),
    /** Pays a position's earned fees to its owner. {@link collectFees} */
    collectFees: (args: Mine<PositionArgs>) => collectFees(base, mine(args)),
    /** Adds a position's earned fees to its liquidity. {@link compound} */
    compound: (args: Mine<PositionArgs & { slippageBps?: bigint }>) => compound(base, mine(args)),
    /** Claims a Fables position's rewards. {@link claimRewards} */
    claimRewards: (args: Mine<PositionArgs & { proofsUrl?: ProofsUrl }>) => claimRewards(base, mine(args)),
    /** What an account is still owed from a position it may no longer hold. {@link leftover} */
    leftover: (args: Mine<PositionArgs>) => leftover(base, mine(args).account, args.id),
    /** Pays the fees an account is still owed from a position it may no longer hold. {@link collectLeftoverFees} */
    collectLeftoverFees: (args: Mine<PositionArgs>) => collectLeftoverFees(base, mine(args)),
    /** Liquidates an unhealthy position with no capital. {@link liquidate} */
    liquidate: (args: LiquidateArgs) => liquidate(base, own(args)),
    /** Lends a token to its market. {@link supply} */
    supply: (args: SupplyArgs) => supply(base, own(args)),
    /** Withdraws a lender's deposit. {@link withdraw} */
    withdraw: (args: Mine<WithdrawArgs>) => withdraw(base, mine(args)),
    /** Swaps one token for another through an aggregator or the router. {@link swap} */
    swap: (args: Mine<SwapArgs>) => swap(base, mine(args)),
  };
}

/** What `createTriptychClient` returns */
export type TriptychClient = ReturnType<typeof createTriptychClient>;
