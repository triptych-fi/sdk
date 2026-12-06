import { type Address, concat, type Hex } from "viem";
import { TriptychError } from "../errors";

/**
 * The aggregators the routers swap through, fixed in `TriptychBaseRouter` (its `aggregators()`): 0x's AllowanceHolder,
 * KyberSwap, 1inch (its mainnet router and its Robinhood one), Velora's Augustus v6.2 and OpenOcean. Each is both the
 * contract a quote's transaction goes to and the spender the router approves, for exactly the amount sold, during
 * that call only
 */
export const ROUTER_AGGREGATORS = {
  zeroEx: "0x0000000000001fF3684f28c67538d4D072C22734",
  kyberSwap: "0x6131B5fae19EA4f9D964eAc0408E4408b66337b5",
  oneInch: "0x111111125421cA6dc452d289314280a0f8842A65",
  oneInchRobinhood: "0x5A705DE8982235a7fa45bB83dCaCf03a211389C7",
  velora: "0x6A000F20005980200259B80c5102003040001068",
  openOcean: "0x6352a56caadC4F1E25CD6c75970Fa768A3304e64",
} as const satisfies Record<string, Address>;

/** Whether the routers swap through `address`, one of `ROUTER_AGGREGATORS` */
export const isRouterAggregator = (address: Address): boolean =>
  Object.values(ROUTER_AGGREGATORS).some((known) => known.toLowerCase() === address.toLowerCase());

/** Whether `route` is an aggregator's call (`encodeAggregatorRoute`) rather than a DEX path */
export const isAggregatorRoute = (route: Hex): boolean =>
  route.length >= 42 && isRouterAggregator(route.slice(0, 42) as Address);

/**
 * A router route from an aggregator quote's transaction, built with the deployment's router as its sender and
 * recipient: the transaction's `to`, then its calldata. The router sends it no value and checks what arrives against
 * the swap's minimum, which must be above zero; it refuses an aggregator route for an exact output (`swapForDebt`)
 *
 * @throws TriptychError INVALID_INPUT when `to` isn't one of `ROUTER_AGGREGATORS`
 */
export function encodeAggregatorRoute(transaction: { to: Address; data: Hex }): Hex {
  if (!isRouterAggregator(transaction.to))
    throw new TriptychError("INVALID_INPUT", "The routers swap only through the aggregators in ROUTER_AGGREGATORS", {
      to: transaction.to,
    });
  return concat([transaction.to, transaction.data]);
}
