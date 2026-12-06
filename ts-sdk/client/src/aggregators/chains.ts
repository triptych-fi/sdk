import type { Address } from "viem";
import { TriptychError } from "../errors";
import type { AggregatorId } from "./types";

/** What the SDK knows of the aggregators on one chain */
export interface AggregatorChain {
  /** KyberSwap's name for it, in its API's path */
  kyber: string;
  /**
   * Each aggregator's contract: the only address a quote may name as its spender or send to. Their APIs name both
   * in every reply, so without a pin a hacked or spoofed API could have users approve or send ETH to an attacker
   */
  contracts: Record<AggregatorId, Address>;
}

/**
 * The chains the aggregators are wired for, by chain id. Robinhood Chain's contracts were read from each API and
 * checked on chain 2026-11-15; an aggregator that moves to a new contract stops quoting until this is updated
 */
export const AGGREGATOR_CHAINS: Readonly<Record<number, AggregatorChain>> = {
  4663: {
    kyber: "robinhood",
    contracts: {
      kyber: "0x6131B5fae19EA4f9D964eAc0408E4408b66337b5",
      "0x": "0x0000000000001fF3684f28c67538d4D072C22734",
      "1inch": "0x5A705DE8982235a7fa45bB83dCaCf03a211389C7",
      velora: "0x6A000F20005980200259B80c5102003040001068",
      openocean: "0x6352a56caadC4F1E25CD6c75970Fa768A3304e64",
    },
  },
};

/**
 * The aggregators' wiring on `chainId`
 *
 * @throws TriptychError INVALID_INPUT for a chain they aren't wired for
 */
export function aggregatorChain(chainId: number): AggregatorChain {
  const chain = AGGREGATOR_CHAINS[chainId];
  if (!chain) throw new TriptychError("INVALID_INPUT", `No aggregators are wired for chain ${chainId}`, { chainId });
  return chain;
}
