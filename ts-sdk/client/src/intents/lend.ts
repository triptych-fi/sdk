import * as core from "@triptych-fi/sdk-core";
import { type Address, encodeFunctionData, zeroAddress } from "viem";
import { triptychMarketManagerAbi } from "../abis";
import { type BaseClient, loadCore } from "../client";
import { TriptychError, type Warning } from "../errors";
import type { RouterPlan } from "../router";
import { sameToken } from "../router";
import { funding } from "./funding";
import { type Prepared, prepared } from "./prepared";

/** What `supply` takes */
export interface SupplyArgs {
  /** The token to lend */
  asset: Address;
  /** How much, in token units */
  amount: bigint;
  /** The wallet that will send: lets the preparation check its balance and approval */
  account?: Address;
  /** Pay WETH as ETH with the call (default). False pulls WETH like any token */
  payNative?: boolean;
}

/** What a supply does */
export interface SupplyPreview {
  asset: Address;
  amount: bigint;
  /** Lender shares the deposit mints at the market's rate now */
  shares: bigint;
  /** What lenders earn now, per year, 1e18 = 100%. It moves with the market's utilization */
  supplyAprWad: bigint;
}

/**
 * Prepares lending a token to a market: it earns the interest borrowers pay, and can be withdrawn whenever the
 * market has the cash.
 *
 * @example
 * const supplied = await supply(triptych, { asset: usdg, amount: 1_000_000000n, account });
 * for (const approval of supplied.approvals) await triptych.waitFor(await approval.send(wallet));
 * await supplied.send(wallet);
 *
 * @throws TriptychError `INVALID_INPUT` when the amount is zero or the deployment has no market for the token
 */
export async function supply(client: BaseClient, args: SupplyArgs): Promise<Prepared<SupplyPreview>> {
  if (args.amount <= 0n) throw new TriptychError("INVALID_INPUT", "A supply needs an amount");
  const weth = client.deployment.external.weth;
  const native = args.payNative !== false && sameToken(args.asset, weth) ? weth : undefined;
  const marketManager = { address: client.deployment.contracts.marketManager, abi: triptychMarketManagerAbi } as const;
  const [market, shares, funds] = await Promise.all([
    client.market(args.asset).catch(() => null),
    client.publicClient
      .readContract({ ...marketManager, functionName: "convertToShares", args: [args.asset, args.amount] })
      .catch(() => 0n),
    funding(client, args.account, [{ token: args.asset, amount: args.amount }], native),
  ]);
  if (!market || market.asset === zeroAddress)
    throw new TriptychError("INVALID_INPUT", "This deployment has no lending market for the token", {
      asset: args.asset,
    });
  const { plan, value } = client.supplyPlan(args.asset, args.amount, native !== undefined);
  return prepared(client, {
    preview: { asset: market.asset, amount: args.amount, shares, supplyAprWad: market.supplyAprWad },
    warnings: funds.warnings,
    plan,
    value: value ?? 0n,
    pulls: funds.pulls,
    account: args.account,
    options: {},
  });
}

/** What `withdraw` takes */
export interface WithdrawArgs {
  /** The lender: the wallet that will send */
  account: Address;
  /** The token lent */
  asset: Address;
  /** How much to take out, in token units, or "all" */
  amount: bigint | "all";
  /** Receive WETH as ETH (default). False sends WETH */
  receiveNative?: boolean;
}

/** What a withdrawal does */
export interface WithdrawPreview {
  asset: Address;
  /** What is paid out, in token units (a few wei under the amount asked: shares round in the market's favor) */
  amount: bigint;
  /** Lender shares burned */
  shares: bigint;
  /** The most the market can pay this lender now: the deposit, capped by the market's cash */
  maxWithdraw: bigint;
  /** What stays lent */
  remaining: bigint;
}

/**
 * Prepares withdrawing a lender's deposit, interest included. ETH is paid through the router (`plan` is set, and the
 * wallet signs a free message letting the router withdraw); any other token is one direct call to the market
 * (`plan` is undefined).
 *
 * @example
 * const withdrawn = await withdraw(triptych, { account, asset: usdg, amount: "all" });
 * await withdrawn.send(wallet);
 *
 * @throws TriptychError `INVALID_INPUT`, `NOTHING_TO_DO` when the account has nothing lent in the token
 */
export async function withdraw(
  client: BaseClient,
  args: WithdrawArgs,
): Promise<Prepared<WithdrawPreview, RouterPlan | undefined>> {
  if (args.amount !== "all" && args.amount <= 0n)
    throw new TriptychError("INVALID_INPUT", "A withdrawal needs an amount");
  const marketManager = { address: client.deployment.contracts.marketManager, abi: triptychMarketManagerAbi } as const;
  const [, lender, askedResult] = await Promise.all([
    loadCore(),
    client.lender(args.account),
    args.amount === "all"
      ? undefined
      : client.publicClient
          .readContract({
            ...marketManager,
            functionName: "convertToShares",
            args: [args.asset, args.amount],
          })
          .then(
            (value) => ({ ok: true as const, value }),
            (error: unknown) => ({ ok: false as const, error }),
          ),
  ]);
  const deposit = lender.find((l) => sameToken(l.asset, args.asset));
  if (!deposit || deposit.shares === 0n)
    throw new TriptychError("NOTHING_TO_DO", "The account has nothing lent in this token", { asset: args.asset });
  if (askedResult && !askedResult.ok) throw askedResult.error;
  const asked = askedResult?.value;
  const sized = core.withdrawal({
    depositAssets: deposit.assets.toString(),
    depositShares: deposit.shares.toString(),
    askedShares: asked?.toString(),
  });
  const [shares, amount] = [BigInt(sized.shares), BigInt(sized.assets)];
  const warnings: Warning[] =
    amount > deposit.maxRedeemAssets
      ? [
          {
            code: "LOW_MARKET_CASH",
            message: `The market can pay ${deposit.maxRedeemAssets} of this now: the rest is lent out`,
          },
        ]
      : [];
  const preview = {
    asset: deposit.asset,
    amount,
    shares,
    maxWithdraw: deposit.maxRedeemAssets,
    remaining: deposit.assets - amount,
  };
  const nativeOut = args.receiveNative !== false && sameToken(args.asset, client.deployment.external.weth);
  if (nativeOut) {
    return prepared(client, {
      preview,
      warnings,
      plan: client.withdrawPlan(deposit.asset, shares),
      value: 0n,
      account: args.account,
      options: { nativeOut: true, authorize: "lending" },
    });
  }
  return prepared(client, {
    preview,
    warnings,
    plan: undefined,
    value: 0n,
    account: args.account,
    direct: (wallet) => client.withdrawShares(wallet, deposit.asset, shares),
    directCall: (account) => ({
      to: client.deployment.contracts.marketManager,
      data: encodeFunctionData({
        abi: triptychMarketManagerAbi,
        functionName: "redeem",
        args: [deposit.asset, shares, account, account],
      }),
    }),
  });
}
