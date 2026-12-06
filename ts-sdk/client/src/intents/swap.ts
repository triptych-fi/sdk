import { type Address, encodeFunctionData, erc20Abi, type Hash, type Hex, maxUint256 } from "viem";
import { triptychRouterAbi } from "../abis";
import {
  type Aggregator,
  type AggregatorId,
  type AggregatorQuote,
  encodeAggregatorRoute,
  gasCostOf,
  isPlausibleQuote,
  NATIVE_ETH,
  RETRIES,
  type RouteSplit,
  rankAfterGas,
  routerAggregators,
  type SwapTx,
  simulateSwap,
  soundQuote,
  type UsdValue,
} from "../aggregators";
import { type BaseClient, isSmartWallet, loadCore, type TriptychWallet } from "../client";
import { asTriptychError, TriptychError, type Warning } from "../errors";
import { RouterPlan, sameToken } from "../router";
import { type Approval, approveCall, executeAll, type Prepared, signerOf } from "./prepared";
import { DEFAULT_SLIPPAGE_BPS, slippageOf } from "./slippage";

/** How long a built swap stays valid */
const DEADLINE_SECONDS = 20 * 60;

/** What `swap` takes */
export interface SwapArgs {
  /** The wallet that sends the swap and receives its output */
  account: Address;
  /** The token sold; `NATIVE_ETH` for ETH */
  tokenIn: Address;
  /** The token bought; `NATIVE_ETH` for ETH */
  tokenOut: Address;
  /** Sold, in `tokenIn` units */
  amountIn: bigint;
  /** The aggregators to quote (`createAggregators`) */
  aggregators: readonly Aggregator[];
  /** Only this aggregator: the route the user picked. Default: the best of them */
  source?: AggregatorId;
  /** Slippage tolerance in basis points. Default 50 (0.5%) */
  slippageBps?: bigint;
  /**
   * The least the swap may pay, as shown to the user, enforced on chain on both paths: the router checks it, and a
   * swap straight to an aggregator is built with the slippage that puts its minimum there. A fresh quote that can't
   * reach it is refused (`PRICE_MOVED`); one that only moved a little is not
   */
  minAmountOut?: bigint;
  /** Prices tokens to drop quotes paying out more than they take in (`soundQuote`) and to pick the best after gas */
  usd?: UsdValue;
  /**
   * Straight to the aggregator's own contract (the default), or through Triptych's router, which checks the output
   * itself: what a session key uses, since it may call only the routers. Straight to an aggregator, the checks rest
   * on the simulation, so a wallet holding less than `amountIn` is refused (`INSUFFICIENT_BALANCE`)
   */
  via?: "router" | "aggregator";
  /**
   * What the aggregator's contract is approved for, straight to an aggregator: "exact" (the default) is the amount
   * sold, so nothing is left after the swap; "unlimited" is no limit, so later swaps of this token through the same
   * aggregator ask for no approval. Through the router the token is approved to Permit2, once
   */
  approve?: "exact" | "unlimited";
  /** Seconds the built swap stays valid; default 20 minutes */
  deadlineSeconds?: number;
}

/** What swapping would do */
export interface SwapPreview {
  tokenIn: Address;
  tokenOut: Address;
  amountIn: bigint;
  /** What the route quotes */
  amountOut: bigint;
  /** The least it pays, or the swap reverts */
  amountOutMin: bigint;
  /** What arrived when the swap was simulated against the wallet now; undefined through the router when its balance is short */
  simulatedOut?: bigint;
  source: AggregatorId;
  via: "router" | "aggregator";
  /** How it fills */
  route: RouteSplit[];
}

/**
 * Swaps through the best aggregator route, straight to the aggregator's own contract unless `via` is "router":
 * quoted, built, then simulated against the wallet with any missing approval run first. A route that would revert is
 * asked again without its sources (`RETRIES`). Refuses a swap that would take more than `amountIn`, send other ETH,
 * or pay under `minAmountOut`. Through the router, a wallet short of `amountIn` still gets its swap, which the router
 * checks on chain, with an `INSUFFICIENT_BALANCE` warning
 *
 * ```ts
 * const s = await swap(client, { account, tokenIn: NATIVE_ETH, tokenOut: usdg, amountIn: 10n ** 16n, aggregators });
 * for (const approval of s.approvals) await client.waitFor(await approval.send(wallet));
 * await client.waitFor(await s.send(wallet));
 * ```
 *
 * @throws TriptychError NO_ROUTE, PRICE_MOVED, UNSAFE_ROUTE, REVERTED, INSUFFICIENT_BALANCE (straight to an aggregator
 *   only), or INVALID_INPUT (same token twice, nothing sold, non-positive minAmountOut, or ETH for WETH: a wrap)
 */
export async function swap(client: BaseClient, args: SwapArgs): Promise<Prepared<SwapPreview, RouterPlan | undefined>> {
  const { account, tokenIn, tokenOut, amountIn } = args;
  if (amountIn <= 0n || sameToken(tokenIn, tokenOut))
    throw new TriptychError("INVALID_INPUT", "A swap sells a positive amount of one token for another", {
      tokenIn,
      tokenOut,
    });
  if (args.minAmountOut !== undefined && args.minAmountOut <= 0n)
    throw new TriptychError("INVALID_INPUT", "A swap's minimum output must be positive", {
      minAmountOut: args.minAmountOut.toString(),
    });
  const { publicClient, deployment } = client;
  const router = deployment.contracts.router;
  const weth = deployment.external.weth;
  const permit2 = deployment.external.permit2;
  const eth = (token: Address) => sameToken(token, NATIVE_ETH);
  if ((eth(tokenIn) && sameToken(tokenOut, weth)) || (eth(tokenOut) && sameToken(tokenIn, weth)))
    throw new TriptychError("INVALID_INPUT", "ETH for WETH is a wrap, not a swap: deposit to or withdraw from WETH", {
      tokenIn,
      tokenOut,
    });
  const slippage = Number(slippageOf(args.slippageBps, DEFAULT_SLIPPAGE_BPS));
  const via = args.via ?? "aggregator";
  const ethIn = sameToken(tokenIn, NATIVE_ETH);
  const ethOut = sameToken(tokenOut, NATIVE_ETH);
  // Through the router the aggregator swaps the router's WETH, never ETH
  const asked = (token: Address) => (sameToken(token, NATIVE_ETH) ? (via === "router" ? weth : NATIVE_ETH) : token);
  const allowanceTo = (spender: Address): Promise<bigint> =>
    ethIn
      ? Promise.resolve(amountIn)
      : publicClient.readContract({
          address: tokenIn,
          abi: erc20Abi,
          functionName: "allowance",
          args: [account, spender],
        });

  const [, listed, balance, routerAllowance, permit2Allowance] = await Promise.all([
    loadCore(),
    via === "router" ? routerAggregators(client) : undefined,
    ethIn
      ? publicClient.getBalance({ address: account })
      : publicClient.readContract({ address: tokenIn, abi: erc20Abi, functionName: "balanceOf", args: [account] }),
    via === "router" && !ethIn ? allowanceTo(router) : undefined,
    via === "router" && !ethIn && permit2 ? allowanceTo(permit2) : undefined,
  ]);
  const candidates = args.aggregators.filter(
    (a) => (args.source === undefined || a.id === args.source) && (!listed || listed.has(a.contract.toLowerCase())),
  );
  const short = balance < amountIn;
  // Straight to an aggregator nothing on chain checks the swap for us: unsimulated, it isn't handed out
  if (short && via === "aggregator")
    throw new TriptychError("INSUFFICIENT_BALANCE", "The wallet holds less than the amount sold", {
      balance: balance.toString(),
      amountIn: amountIn.toString(),
    });
  const floor = args.minAmountOut;
  const moved = (quoted: bigint) =>
    new TriptychError("PRICE_MOVED", "The swap pays less than the minimum now", {
      received: quoted.toString(),
      minimum: floor?.toString(),
    });

  const build = async (quote: AggregatorQuote, deadline: number): Promise<SwapTx & { plan?: RouterPlan }> => {
    if (via === "aggregator") {
      // Simulated below with its approval, so the aggregator's own allowance check would only refuse a first swap
      const unchecked = { skipChecks: true };
      const tx = await quote.build(account, slippage, deadline, account, unchecked);
      if (floor === undefined || tx.amountOutMin >= floor) return tx;
      if (tx.amountOut < floor) throw moved(tx.amountOut);
      // The fresh quote is under the one shown but still reaches the minimum: built again with the slippage that
      // puts its own minimum there (rounded down, so never under it)
      const tighter = Number(((tx.amountOut - floor) * 10_000n) / tx.amountOut);
      const again = await quote.build(account, tighter, deadline, account, unchecked);
      if (again.amountOutMin < floor) throw moved(again.amountOut);
      return again;
    }
    const leg = await quote.build(router, slippage, deadline, account);
    if (leg.value !== 0n) throw new TriptychError("UNSAFE_ROUTE", "The route wants ETH the router doesn't send");
    if (floor !== undefined && leg.amountOut < floor) throw moved(leg.amountOut);
    const amountOutMin = floor ?? leg.amountOutMin;
    const plan = new RouterPlan();
    if (!ethIn) plan.pull(tokenIn, amountIn);
    plan.swap(asked(tokenIn), asked(tokenOut), amountIn, amountOutMin, encodeAggregatorRoute(leg));
    const { actions, params } = plan.encode();
    const data: Hex = encodeFunctionData({
      abi: triptychRouterAbi,
      functionName: "execute",
      args: [actions, params, BigInt(deadline), ethOut],
    });
    return { to: router, data, value: ethIn ? amountIn : 0n, amountOut: leg.amountOut, amountOutMin, plan };
  };

  const ask = { tokenIn: asked(tokenIn), tokenOut: asked(tokenOut), amountIn, origin: account };
  const [first, cost] = await Promise.all([
    Promise.all(candidates.map((a) => soundQuote(a, ask, args.usd))),
    gasCostOf(client, args.usd),
  ]);
  let quote: AggregatorQuote | null =
    rankAfterGas(
      first.filter((q): q is AggregatorQuote => q !== null),
      ask.tokenOut,
      cost,
    )[0] ?? null;

  for (let attempt = 0; quote && attempt <= RETRIES; attempt++) {
    const deadline = Math.floor(Date.now() / 1000) + (args.deadlineSeconds ?? DEADLINE_SECONDS);
    const tx = await build(quote, deadline).catch((error: unknown) => {
      if (error instanceof TriptychError) throw error;
      return null;
    });
    if (!tx) {
      quote = await quote.without().catch(() => null);
      continue;
    }
    // Re-check plausibility against the firm quote returned by build
    if (!isPlausibleQuote(args.usd, ask.tokenIn, amountIn, ask.tokenOut, tx.amountOut)) {
      quote = await quote.without().catch(() => null);
      continue;
    }
    // ETH goes along only to sell ETH, and then exactly the amount sold
    if (tx.value !== (ethIn ? amountIn : 0n))
      throw new TriptychError("UNSAFE_ROUTE", "The swap would send other ETH than the amount sold", {
        source: quote.source,
      });
    // Simulated with an approval of the spender itself. The router then takes the tokens through Permit2: what the
    // user is asked for is Permit2's approval (once per token), and `send` signs the router's allowance
    const spender = via === "router" ? router : quote.spender;
    const allowance = via === "router" ? (routerAllowance ?? amountIn) : await allowanceTo(spender);
    const approve = !ethIn && allowance < amountIn ? { spender, amount: amountIn } : undefined;
    const toPermit2 =
      approve && via === "router" ? (permit2Allowance ?? (permit2 ? await allowanceTo(permit2) : 0n)) : 0n;
    const atLeast = floor ?? tx.amountOutMin;
    let simulatedOut: bigint | undefined;
    if (!short) {
      // A failed request throws: only a swap that reverts is asked again
      const outcome = await simulateSwap(publicClient, account, tokenIn, tokenOut, tx, approve);
      if (!outcome) {
        quote = await quote.without().catch(() => null);
        continue;
      }
      if (outcome.spent > amountIn)
        throw new TriptychError("UNSAFE_ROUTE", "The swap would take more than the amount sold", {
          source: quote.source,
        });
      if (outcome.received < atLeast)
        throw new TriptychError("PRICE_MOVED", "The swap pays less than the minimum now", {
          received: outcome.received.toString(),
          minimum: atLeast.toString(),
        });
      simulatedOut = outcome.received;
    }
    const warnings: Warning[] = short
      ? [{ code: "INSUFFICIENT_BALANCE", message: "The wallet holds less than the amount sold" }]
      : [];
    const approval = (to: Address, amount: bigint, now: bigint): Approval => ({
      token: tokenIn,
      spender: to,
      amount: amountIn,
      allowance: now,
      call: approveCall(tokenIn, to, amount),
      send: async (given?: TriptychWallet) => {
        try {
          const wallet = signerOf(client, given);
          if (!sameToken(wallet.account.address, account))
            throw new TriptychError("ACCOUNT_MISMATCH", "The wallet is not the account this was prepared for", {
              account,
              wallet: wallet.account.address,
            });
          return await wallet.writeContract({
            address: tokenIn,
            abi: erc20Abi,
            functionName: "approve",
            args: [to, amount],
            account: wallet.account,
            chain: wallet.chain,
          });
        } catch (error) {
          throw asTriptychError(error);
        }
      },
    });
    const approvals: Approval[] = !approve
      ? []
      : via === "aggregator"
        ? [approval(spender, args.approve === "unlimited" ? maxUint256 : amountIn, allowance)]
        : toPermit2 < amountIn
          ? [approval(permit2, maxUint256, toPermit2)]
          : [];
    const built = tx;
    return {
      preview: {
        tokenIn,
        tokenOut,
        amountIn,
        amountOut: built.amountOut,
        amountOutMin: built.amountOutMin,
        simulatedOut,
        source: quote.source,
        via,
        route: quote.route,
      },
      warnings,
      approvals,
      plan: built.plan,
      value: built.value,
      execute(this: Prepared<SwapPreview, RouterPlan | undefined>, given) {
        return executeAll(client, this, account, given);
      },
      async send(given): Promise<Hash> {
        try {
          const wallet = signerOf(client, given);
          if (!sameToken(wallet.account.address, account))
            throw new TriptychError("ACCOUNT_MISMATCH", "The wallet is not the account this was prepared for", {
              account,
              wallet: wallet.account.address,
            });
          // Through the router: the wallet signs the router's Permit2 allowance with the swap
          if (built.plan) {
            return await client.execute(wallet, built.plan, {
              value: built.value,
              nativeOut: ethOut,
              deadlineSeconds: args.deadlineSeconds ?? DEADLINE_SECONDS,
            });
          }
          // A smart account approves and swaps as one batch
          if (isSmartWallet(wallet)) {
            const calls = [
              ...approvals.map((approval) => approval.call),
              { to: built.to, data: built.data, value: built.value },
            ];
            return await wallet.sendTransaction({ calls });
          }
          return await wallet.sendTransaction({
            account: wallet.account,
            chain: wallet.chain,
            to: built.to,
            data: built.data,
            value: built.value,
          });
        } catch (error) {
          throw asTriptychError(error);
        }
      },
      calls: async () => [
        ...approvals.map((approval) => approval.call),
        ...(built.plan
          ? await client.executeCalls(account, built.plan, {
              value: built.value,
              nativeOut: ethOut,
              deadlineSeconds: args.deadlineSeconds ?? DEADLINE_SECONDS,
            })
          : [{ to: built.to, data: built.data, value: built.value }]),
      ],
    };
  }
  throw new TriptychError("NO_ROUTE", "No aggregator has a route for this swap", { tokenIn, tokenOut });
}
