import {
  type Address,
  BaseError,
  ContractFunctionRevertedError,
  ContractFunctionZeroDataError,
  createPublicClient,
  type Hex,
  type PublicClient,
  webSocket,
  zeroAddress,
} from "viem";
import {
  chainlinkFeedAbi,
  triptychMarketManagerAbi,
  triptychOracleAbi,
  triptychPositionManagerAbi,
  uniswapV3PoolAbi,
  uniswapV4PoolManagerAbi,
  uniswapV4PositionManagerAbi,
} from "../abis";
import { TriptychError } from "../errors";
import {
  type MarketManagerLog,
  type PositionManagerLog,
  type RealtimeLiquidityEvent,
  type RealtimeSwapEvent,
  v3LiquidityEvent,
  v3SwapEvent,
  v4LiquidityEvent,
  v4SwapEvent,
} from "./events";
import { chainDeployments } from "./shared";

/**
 * off ─▶ connecting ─▶ live. A socket error, or no socket to use: polling (`onPoll` every `pollMs`), from where the
 * socket is tried again every `retryMs`: polling ─▶ connecting ─▶ live | polling
 */
export type RealtimeStatus = "off" | "connecting" | "live" | "polling";

/**
 * What to listen to, and where each thing heard goes. Only `publicClient` is required: Triptych's own contracts, the
 * oracle and Uniswap v4's pool manager are found from its chain
 */
export interface RealtimeFeedConfig {
  /** Reads the chain the feed listens to, and answers for it while the socket is down */
  publicClient: PublicClient;
  /** The WebSocket RPC to listen on. Default: the chain's own public one; where there is none, the feed polls */
  wsUrl?: string;
  /** Pools to hear the swaps and liquidity changes of: a pool's address (Uniswap v3) or its id (Uniswap v4, Fables) */
  pools?: readonly (Address | Hex)[];
  /** Tokens to hear the oracle's price updates of */
  tokens?: readonly Address[];
  /** Every change of status */
  onStatus?: (status: RealtimeStatus) => void;
  /** Every new block, by its number */
  onBlock?: (blockNumber: bigint) => void;
  /**
   * The oracle has a new price for `token` (one of `tokens`): read it again. Never called for a token whose feed is
   * not Chainlink's (a `PythFeed` emits nothing), so read such a price on a timer
   */
  onOraclePrice?: (token: Address) => void;
  /** Every swap in `pools` */
  onSwap?: (swap: RealtimeSwapEvent) => void;
  /** Every liquidity change in `pools` */
  onLiquidity?: (change: RealtimeLiquidityEvent) => void;
  /** The position managers' events: positions opened, increased, redeemed, liquidated, transferred */
  onPositionManagerLogs?: (logs: PositionManagerLog[]) => void;
  /** The market managers' events: supplies, borrows, repays, interest, bad debt */
  onMarketManagerLogs?: (logs: MarketManagerLog[]) => void;
  /** Every `pollMs` while the status is `polling`: nothing is pushed then, so read again what you show */
  onPoll?: () => void;
  /** The socket is back, after polling or a restart: what happened in between was not heard, so read again once */
  onResync?: () => void;
  /** Each new socket, to watch more with (a wallet's transfers, …). What it returns is called when that socket closes */
  onConnect?: (ws: PublicClient) => (() => void) | undefined;
  /** How often `onPoll` is called while polling. Default 30 s */
  pollMs?: number;
  /** No block heard for this long, or for four blocks' time where the chain is slower: the socket is dead. Default 15 s */
  silentMs?: number;
  /** No swap heard for this long: the chain is asked whether there were any. Default 20 s */
  quietSwapsMs?: number;
  /** How often the socket is tried again while polling. Default 60 s */
  retryMs?: number;
  /** How far a socket's logs may trail the chain before one counts as missed. Default 5 s */
  socketLagMs?: number;
}

/** The most blocks one missed-swaps check asks the chain about */
const QUIET_CHECK_MAX_BLOCKS = 2_000n;

/** Whether a read failed because the contract refused it (it has no such function), not because the RPC did */
const refused = (error: unknown): boolean =>
  error instanceof BaseError &&
  error.walk((e) => e instanceof ContractFunctionRevertedError || e instanceof ContractFunctionZeroDataError) !== null;

/**
 * Listens to the chain over a WebSocket: blocks, swaps and liquidity changes of `pools`, the oracle's price updates of
 * `tokens`, and Triptych's own events. It keeps itself alive: a dead socket is replaced, and while none works it
 * polls. Returns what stops it.
 *
 * @throws TriptychError `INVALID_INPUT` when the client names no chain, Triptych isn't deployed on it, or a pool is
 * neither an address nor a 32-byte id
 */
export function startRealtimeFeed(config: RealtimeFeedConfig): () => void {
  const { publicClient } = config;
  const deployments = chainDeployments(publicClient);
  const { contracts, external } = deployments[0];
  const chain = publicClient.chain;
  const pollMs = config.pollMs ?? 30_000;
  const silentMs = config.silentMs ?? 15_000;
  const quietSwapsMs = config.quietSwapsMs ?? 20_000;
  const retryMs = config.retryMs ?? 60_000;
  const socketLagMs = config.socketLagMs ?? 5_000;

  const pools = config.pools ?? [];
  const malformed = pools.find((pool) => pool.length !== 42 && pool.length !== 66);
  if (malformed) {
    throw new TriptychError("INVALID_INPUT", `A pool is its address or its 32-byte id, not ${malformed}`, {
      pool: malformed,
    });
  }
  // Slipstream pools emit Uniswap v3's Swap, Mint and Burn; a Fables pool is one of Uniswap v4's
  const poolContracts = pools.filter((pool) => pool.length === 42);
  const poolIds = pools.filter((pool) => pool.length === 66);
  const tokens = config.tokens ?? [];
  // Several DEXes can share a set, and so its two managers
  const positionManagers = [...new Set(deployments.map((d) => d.contracts.positionManager))];
  const marketManagers = [...new Set(deployments.map((d) => d.contracts.marketManager))];
  let v4PoolManager: Address | undefined;

  let status: RealtimeStatus = "off";
  const setStatus = (next: RealtimeStatus) => {
    if (status === next) return;
    status = next;
    config.onStatus?.(next);
  };

  /** The first block heard and the latest: between them, how long a block takes on this chain */
  let first: { number: bigint; at: number } | null = null;
  let heard: { number: bigint; at: number } | null = null;
  const onBlock = (number: bigint) => {
    if (heard && number <= heard.number) return;
    heard = { number, at: Date.now() };
    first ??= heard;
    config.onBlock?.(number);
  };
  /** 0 until two blocks were heard */
  const blockMs = () =>
    first && heard && heard.number > first.number ? (heard.at - first.at) / Number(heard.number - first.number) : 0;

  /** Swaps are accounted for up to this block, at this time: the last one heard, or the last check that found none */
  let quiet: { block: bigint | null; at: number } = { block: null, at: Date.now() };
  const heardSwaps = () => {
    quiet = { block: heard?.number ?? null, at: Date.now() };
  };

  let disconnect: (() => void) | undefined;
  let connectedAt = 0;
  let poller: ReturnType<typeof setInterval> | undefined;
  let watchdog: ReturnType<typeof setInterval> | undefined;
  let stopped = false;

  const fallBack = () => {
    if (stopped) return;
    setStatus("polling");
    if (poller) return;
    const pollBlock = () => void publicClient.getBlockNumber().then(onBlock, () => {});
    pollBlock();
    poller = setInterval(() => {
      config.onPoll?.();
      pollBlock();
    }, pollMs);
  };

  /**
   * The aggregator that emits each token's new answers now, in lowercase, with its tokens. A token is left out when
   * the oracle has no feed for it, or its feed has no aggregator behind it (a `PythFeed`)
   */
  async function aggregators(): Promise<Map<string, Address[]>> {
    const tokensOf = new Map<string, Address[]>();
    await Promise.all(
      tokens.map(async (token) => {
        const [feed] = await publicClient.readContract({
          address: contracts.oracle,
          abi: triptychOracleAbi,
          functionName: "feedOf",
          args: [token],
        });
        if (feed === zeroAddress) return;
        const aggregator = await publicClient
          .readContract({ address: feed, abi: chainlinkFeedAbi, functionName: "aggregator" })
          .catch((error: unknown) => {
            if (refused(error)) return null;
            throw error;
          });
        if (!aggregator) return;
        const key = aggregator.toLowerCase();
        tokensOf.set(key, [...(tokensOf.get(key) ?? []), token]);
      }),
    );
    return tokensOf;
  }

  // || not ??: an empty url is no url
  const url = config.wsUrl || chain?.rpcUrls.default.webSocket?.[0];
  if (!url) {
    fallBack();
  } else {
    disconnect = connect(url);
    // A public RPC can drop the subscriptions and keep the socket open with no error, or never answer on a new one:
    // nothing arrives and the status still reads live. So a socket that goes quiet is replaced, and `onResync` lets
    // the caller refill the gap
    const restart = () => {
      disconnect?.();
      disconnect = connect(url);
      config.onResync?.();
    };
    // Blocks can keep coming while the log subscriptions are dead (seen on a public RPC, 2026-12-01): every price then
    // stands still and the status reads live. Swaps are the busiest logs, so when none is heard for `quietSwapsMs` the
    // chain is asked for the ones since: any the socket never delivered means it is dead
    let checking = false;
    const checkSwaps = async () => {
      if (checking || !heard || pools.length === 0) return;
      // Nothing to compare with yet (a new socket): swaps count as heard up to this block
      if (quiet.block === null) return heardSwaps();
      const ms = blockMs();
      if (ms === 0) return;
      const to = heard.number - BigInt(Math.ceil(socketLagMs / ms));
      const from = quiet.block + 1n > to - QUIET_CHECK_MAX_BLOCKS ? quiet.block + 1n : to - QUIET_CHECK_MAX_BLOCKS;
      if (to < from) return;
      checking = true;
      const asked = { socket: connectedAt, quiet };
      try {
        const [inContracts, inIds] = await Promise.all([
          poolContracts.length
            ? publicClient.getContractEvents({
                address: poolContracts,
                abi: uniswapV3PoolAbi,
                eventName: "Swap",
                fromBlock: from,
                toBlock: to,
              })
            : [],
          poolIds.length && v4PoolManager
            ? publicClient.getContractEvents({
                address: v4PoolManager,
                abi: uniswapV4PoolManagerAbi,
                eventName: "Swap",
                args: { id: poolIds },
                fromBlock: from,
                toBlock: to,
              })
            : [],
        ]);
        // A swap heard or a new socket while asking: this answer is about the past
        if (stopped || asked.socket !== connectedAt || asked.quiet !== quiet) return;
        if (inContracts.length + inIds.length > 0) restart();
        else quiet = { block: to, at: Date.now() };
      } catch {
        // The RPC didn't answer: asked again on the next tick
      } finally {
        checking = false;
      }
    };
    watchdog = setInterval(() => {
      if (stopped) return;
      if (poller) {
        // Polling isn't final: the socket is tried again every `retryMs`, and a try not live in `silentMs` has failed
        const tried = Date.now() - connectedAt;
        if (status === "connecting" && tried >= silentMs) setStatus("polling");
        else if (status === "polling" && tried >= retryMs) {
          disconnect?.();
          disconnect = connect(url);
        }
        return;
      }
      // `silentMs` suits a chain with blocks every second or less; a slower one gets four of its own blocks
      const silent = Math.max(silentMs, 4 * blockMs());
      if (Date.now() - Math.max(heard?.at ?? 0, connectedAt) < silent) {
        if (status === "live" && Date.now() - quiet.at >= quietSwapsMs) void checkSwaps();
        return;
      }
      restart();
    }, silentMs / 3);
  }

  function connect(wsUrl: string): () => void {
    connectedAt = Date.now();
    setStatus("connecting");
    const ws = createPublicClient({ chain, transport: webSocket(wsUrl, { keepAlive: true, reconnect: true }) });
    let closed = false;
    const onError = () => void (closed || fallBack());
    const unwatch: (() => void)[] = [];
    let stopCustom: (() => void) | undefined;

    void (async () => {
      try {
        onBlock(await ws.getBlockNumber());
        const tokensOf = config.onOraclePrice && tokens.length > 0 ? await aggregators() : new Map<string, Address[]>();
        if (poolIds.length > 0) {
          v4PoolManager ??= await publicClient.readContract({
            address: external.uniswapV4PositionManager,
            abi: uniswapV4PositionManagerAbi,
            functionName: "poolManager",
          });
        }
        if (stopped || closed) return;

        unwatch.push(ws.watchBlockNumber({ onBlockNumber: onBlock, onError }));
        if (tokensOf.size > 0) {
          unwatch.push(
            ws.watchContractEvent({
              address: [...tokensOf.keys()] as Address[],
              abi: chainlinkFeedAbi,
              eventName: "AnswerUpdated",
              onLogs: (logs) => {
                for (const log of logs) {
                  for (const token of tokensOf.get(log.address.toLowerCase()) ?? []) config.onOraclePrice?.(token);
                }
              },
              onError,
            }),
          );
        }
        // Swaps are listened to even with no `onSwap`: the watchdog tells a dead socket by them
        if (poolContracts.length > 0) {
          unwatch.push(
            ws.watchContractEvent({
              address: poolContracts,
              abi: uniswapV3PoolAbi,
              eventName: "Swap",
              strict: true,
              onLogs: (logs) => {
                heardSwaps();
                for (const log of logs) config.onSwap?.(v3SwapEvent(log));
              },
              onError,
            }),
          );
        }
        if (poolIds.length > 0 && v4PoolManager) {
          unwatch.push(
            ws.watchContractEvent({
              address: v4PoolManager,
              abi: uniswapV4PoolManagerAbi,
              eventName: "Swap",
              args: { id: poolIds },
              strict: true,
              onLogs: (logs) => {
                heardSwaps();
                for (const log of logs) config.onSwap?.(v4SwapEvent(log));
              },
              onError,
            }),
          );
        }
        const onLiquidity = config.onLiquidity;
        if (onLiquidity && poolContracts.length > 0) {
          const heardChanges = (changes: (RealtimeLiquidityEvent | null)[]) => {
            for (const change of changes) if (change) onLiquidity(change);
          };
          unwatch.push(
            ws.watchContractEvent({
              address: poolContracts,
              abi: uniswapV3PoolAbi,
              eventName: "Mint",
              strict: true,
              onLogs: (logs) => heardChanges(logs.map((log) => v3LiquidityEvent(log, true))),
              onError,
            }),
            ws.watchContractEvent({
              address: poolContracts,
              abi: uniswapV3PoolAbi,
              eventName: "Burn",
              strict: true,
              onLogs: (logs) => heardChanges(logs.map((log) => v3LiquidityEvent(log, false))),
              onError,
            }),
          );
        }
        if (onLiquidity && poolIds.length > 0 && v4PoolManager) {
          unwatch.push(
            ws.watchContractEvent({
              address: v4PoolManager,
              abi: uniswapV4PoolManagerAbi,
              eventName: "ModifyLiquidity",
              args: { id: poolIds },
              strict: true,
              onLogs: (logs) => {
                for (const log of logs) {
                  const change = v4LiquidityEvent(log);
                  if (change) onLiquidity(change);
                }
              },
              onError,
            }),
          );
        }
        if (config.onPositionManagerLogs) {
          unwatch.push(
            ws.watchContractEvent({
              address: positionManagers,
              abi: triptychPositionManagerAbi,
              strict: true,
              onLogs: config.onPositionManagerLogs,
              onError,
            }),
          );
        }
        if (config.onMarketManagerLogs) {
          unwatch.push(
            ws.watchContractEvent({
              address: marketManagers,
              abi: triptychMarketManagerAbi,
              strict: true,
              onLogs: config.onMarketManagerLogs,
              onError,
            }),
          );
        }
        stopCustom = config.onConnect?.(ws);

        setStatus("live");
        // The subscriptions were only just asked for: the first check sets where missed swaps are counted from
        quiet = { block: null, at: Date.now() };
        if (poller) {
          clearInterval(poller);
          poller = undefined;
          config.onResync?.();
        }
      } catch {
        if (!closed) fallBack();
      }
    })();

    return () => {
      closed = true;
      for (const stop of unwatch) stop();
      stopCustom?.();
      void ws.transport.getRpcClient().then(
        (client: { close(): void }) => client.close(),
        () => {},
      );
    };
  }

  return () => {
    stopped = true;
    if (watchdog) clearInterval(watchdog);
    if (poller) clearInterval(poller);
    disconnect?.();
    setStatus("off");
  };
}
