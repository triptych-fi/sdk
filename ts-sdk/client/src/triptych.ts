import type { Address, PublicClient } from "viem";
import {
  type BaseClient,
  type BaseClientConfig,
  batched,
  createBaseClient,
  getDeployments,
  loadCore,
  type TriptychDeployment,
} from "./client";
import { type DexKey, DYNAMIC_FEE, type PoolSpec, type ProofsUrl } from "./dexes";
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
  type SwitchDebtArgs,
  setLeverage,
  supply,
  swap,
  switchDebt,
  type WithdrawArgs,
  withdraw,
} from "./intents";
import { positionAdapterIndex } from "./metrics";

/** An intent's arguments with `account` optional: a client made with a `wallet` fills it in */
export type Mine<T extends { account: Address }> = Omit<T, "account"> & { account?: Address };

/** What `createTriptychClient` takes */
export interface TriptychClientConfig extends Omit<BaseClientConfig, "deployment"> {
  /** The set: "core" (the default), or an isolated set's key */
  set?: string;
  /**
   * The deployments to find the set in, for addresses the SDK doesn't have built in (a local node, a test). Default:
   * the built-in ones of `publicClient`'s chain
   */
  deployments?: readonly TriptychDeployment[];
}

/** A pool and the DEX it is on */
export type PoolChoice = PoolSpec & { dex: DexKey };

/** What the client's `openPosition` takes: {@link OpenPositionArgs}, with the pool naming its DEX */
export interface OpenArgs extends Omit<OpenPositionArgs, "pool"> {
  /**
   * Which pool, on which DEX:
   *
   * - `{ dex: "uniswap-v3", fee }` (hundredths of a bip: 3000 = 0.30%)
   * - `{ dex: "uniswap-v4", fee, tickSpacing }`, plus `hooks` for a hooked pool
   * - `{ dex: "fables", hooks, tickSpacing }`
   */
  pool: PoolChoice;
  /**
   * A Fables pool: earn FABLES instead of the pool's swap fees. Default true. False opens the same pool through the
   * Uniswap v4 adapter, for its swap fees: the position is then a Uniswap v4 one, and can't be staked later. Ignored
   * on Uniswap
   */
  stake?: boolean;
}

function deploymentsOf(config: TriptychClientConfig): readonly TriptychDeployment[] {
  if (config.deployments) return config.deployments;
  const chain = config.publicClient.chain;
  if (!chain) {
    throw new TriptychError(
      "INVALID_INPUT",
      "publicClient has no chain: create it with `chain`, or pass `deployments`",
    );
  }
  return getDeployments(chain.id);
}

/**
 * The SDK's entry point: one client for a whole set (Core by default) on `publicClient`'s chain, with the intents, one
 * call per thing a user does. No address to look up: each call finds its DEX's contracts itself.
 *
 * - An open: from `pool.dex`
 * - Anything on a position: from the position's id, which carries its DEX
 * - Lending, a swap, the markets: they belong to the set, and go through its first DEX's router and lens
 *
 * `dex(key)` is one DEX's own client, for everything else: its pairs, allowances, and `execute` with a plan of your
 * own. Each intent is also a standalone function taking that client first (`openPosition(triptych.dex("fables"),
 * args)`), for bundles that want only what they use.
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
 * const triptych = createTriptychClient({ publicClient, wallet });
 * const supply = await triptych.supply({ asset, amount });
 * console.log(supply.preview, supply.warnings);
 * await supply.execute();
 *
 * @throws TriptychError `INVALID_INPUT` when the chain has no such set
 */
export function createTriptychClient(config: TriptychClientConfig) {
  const { set: setKey = "core", deployments: _given, ...shared } = config;
  const publicClient = batched(config.publicClient);
  const all = deploymentsOf(config);
  const clients = all
    .filter((deployment) => deployment.setKey === setKey)
    .sort((a, b) => a.adapterIndex - b.adapterIndex)
    .map((deployment) => createBaseClient({ ...shared, publicClient, deployment }));
  // What belongs to the set and to no DEX (its markets, lending, a plain swap) goes through its first DEX
  const [first] = clients;
  if (!first) {
    throw new TriptychError("INVALID_INPUT", `Triptych has no "${setKey}" set on this chain`, {
      set: setKey,
      sets: [...new Set(all.map((deployment) => deployment.setKey))].join(", "),
    });
  }
  const set = { key: setKey, name: first.deployment.set, isolated: first.deployment.isolated };

  const dex = (key: string): BaseClient => {
    const client = clients.find((c) => c.deployment.key === key);
    if (!client) {
      throw new TriptychError("INVALID_INPUT", `The ${set.name} set has no DEX "${key}"`, {
        dex: key,
        dexes: clients.map((c) => c.deployment.key).join(", "),
      });
    }
    return client;
  };
  const dexOfPosition = async (id: bigint): Promise<BaseClient> => {
    await loadCore();
    const adapterIndex = positionAdapterIndex(id);
    const client = clients.find((c) => c.deployment.adapterIndex === adapterIndex);
    if (!client) {
      throw new TriptychError("INVALID_INPUT", `Position ${id} is of no DEX in the ${set.name} set`, {
        id: id.toString(),
        adapterIndex,
      });
    }
    return client;
  };
  /** `ids` grouped by the DEX each position is of */
  const byDex = async (ids: readonly bigint[]): Promise<[BaseClient, bigint[]][]> => {
    const groups = new Map<BaseClient, bigint[]>();
    for (const id of ids) {
      const client = await dexOfPosition(id);
      groups.set(client, [...(groups.get(client) ?? []), id]);
    }
    return [...groups];
  };
  /** The DEX client an open goes through, and the pool as that DEX names it */
  const dexOfPool = ({ dex: key, ...pool }: PoolChoice, stake?: boolean): { client: BaseClient; pool: PoolSpec } => {
    // A Fables pool is a Uniswap v4 pool with Fables' hook: unstaked, it is the Uniswap v4 adapter's
    if (key === "fables" && stake === false) {
      return { client: dex("uniswap-v4"), pool: { ...pool, fee: pool.fee ?? DYNAMIC_FEE } };
    }
    return { client: dex(key), pool };
  };

  /** `args` with the client's wallet as the account when they name none */
  const own = <T extends { account?: Address }>(args: T): T => ({
    ...args,
    account: args.account ?? first.wallet()?.account.address,
  });
  /** The same for an intent that can't be prepared without an account */
  const mine = <T extends { account: Address }>(args: Mine<T>): T => {
    const account = args.account ?? first.wallet()?.account.address;
    if (!account) throw new TriptychError("INVALID_INPUT", "No account: pass one, or make the client with `wallet`");
    return { ...args, account } as unknown as T;
  };

  return {
    /** The set: its key ("core"), its name in the factory, and whether it takes one DEX for good */
    set,
    /** The set's deployments, one per DEX, in the order their adapters were added */
    deployments: clients.map((c) => c.deployment),
    /** The chain's tokens and outside contracts: WETH, the dollar, Permit2, each DEX's own */
    external: first.deployment.external,
    /** The client reads go through */
    publicClient: first.publicClient as PublicClient,
    /** The wallet the client was made with, read at each call; undefined without one */
    wallet: first.wallet,
    /**
     * One DEX's own client ("uniswap-v3", "uniswap-v4", "fables"): its pairs, allowances, fees, and `execute`
     *
     * @throws TriptychError `INVALID_INPUT` when the set has no such DEX
     */
    dex,
    /**
     * The client of the DEX position `id` was opened on
     *
     * @throws TriptychError `INVALID_INPUT` for an id of no DEX in the set
     */
    dexOfPosition,

    /** Every lending market of the set. {@link BaseClient.markets} */
    markets: first.markets,
    /** One lending market of the set */
    market: first.market,
    /** An account's lender shares and their value in every market of the set */
    lender: first.lender,
    /** A position, whichever of the set's DEXes it is on */
    position: async (account: Address, id: bigint) => (await dexOfPosition(id)).position(account, id),
    /** Positions across the set's DEXes, in the order of `ids` */
    async positions(account: Address, ids: readonly bigint[]) {
      const groups = await byDex(ids);
      const views = (await Promise.all(groups.map(([client, theirs]) => client.positions(account, theirs)))).flat();
      return ids.flatMap((id) => views.find((view) => view.id === id) ?? []);
    },
    /**
     * `positions`, split by whether the oracle prices them now, each list grouped by DEX.
     * {@link BaseClient.positionsOrUnpriced}
     */
    async positionsOrUnpriced(account: Address, ids: readonly bigint[]) {
      const groups = await byDex(ids);
      const reads = await Promise.all(groups.map(([client, theirs]) => client.positionsOrUnpriced(account, theirs)));
      return { priced: reads.flatMap((r) => r.priced), unpriced: reads.flatMap((r) => r.unpriced) };
    },
    /** Waits for a transaction's receipt */
    waitFor: first.waitFor,

    /** Opens a leveraged liquidity position in `pool`, on `pool.dex`. {@link openPosition} */
    openPosition: async ({ pool, stake, ...args }: OpenArgs) => {
      const to = dexOfPool(pool, stake);
      return openPosition(to.client, own({ ...args, pool: to.pool }));
    },
    /** Closes a position entirely and repays its debts. {@link closePosition} */
    closePosition: async (args: Mine<ClosePositionArgs>) => closePosition(await dexOfPosition(args.id), mine(args)),
    /** Adds margin from the wallet: lower leverage. {@link addMargin} */
    addMargin: async (args: Mine<AddMarginArgs>) => addMargin(await dexOfPosition(args.id), mine(args)),
    /** Takes margin out to the wallet: higher leverage. {@link removeMargin} */
    removeMargin: async (args: Mine<RemoveMarginArgs>) => removeMargin(await dexOfPosition(args.id), mine(args)),
    /** Repays debt from the wallet. {@link repay} */
    repay: async (args: Mine<RepayArgs>) => repay(await dexOfPosition(args.id), mine(args)),
    /** Moves a position to a target leverage without touching the wallet. {@link setLeverage} */
    setLeverage: async (args: Mine<SetLeverageArgs>) => setLeverage(await dexOfPosition(args.id), mine(args)),
    /** Moves a debt into the position's other token. {@link switchDebt} */
    switchDebt: async (args: Mine<SwitchDebtArgs>) => switchDebt(await dexOfPosition(args.id), mine(args)),
    /** Pays a position's earned fees to its owner. {@link collectFees} */
    collectFees: async (args: Mine<PositionArgs>) => collectFees(await dexOfPosition(args.id), mine(args)),
    /** Adds a position's earned fees to its liquidity. {@link compound} */
    compound: async (args: Mine<PositionArgs & { slippageBps?: bigint }>) =>
      compound(await dexOfPosition(args.id), mine(args)),
    /** Claims a Fables position's rewards. {@link claimRewards} */
    claimRewards: async (args: Mine<PositionArgs & { proofsUrl?: ProofsUrl }>) =>
      claimRewards(await dexOfPosition(args.id), mine(args)),
    /** What an account is still owed from a position it may no longer hold. {@link leftover} */
    leftover: async (args: Mine<PositionArgs>) => leftover(await dexOfPosition(args.id), mine(args).account, args.id),
    /** Pays the fees an account is still owed from a position it may no longer hold. {@link collectLeftoverFees} */
    collectLeftoverFees: async (args: Mine<PositionArgs>) =>
      collectLeftoverFees(await dexOfPosition(args.id), mine(args)),
    /** Liquidates an unhealthy position with no capital. {@link liquidate} */
    liquidate: async (args: LiquidateArgs) => liquidate(await dexOfPosition(args.id), own(args)),
    /** Lends a token to its market. {@link supply} */
    supply: async (args: SupplyArgs) => supply(first, own(args)),
    /** Withdraws a lender's deposit. {@link withdraw} */
    withdraw: async (args: Mine<WithdrawArgs>) => withdraw(first, mine(args)),
    /** Swaps one token for another through an aggregator or the router. {@link swap} */
    swap: async (args: Mine<SwapArgs>) => swap(first, mine(args)),
  };
}

/** What `createTriptychClient` returns */
export type TriptychClient = ReturnType<typeof createTriptychClient>;
