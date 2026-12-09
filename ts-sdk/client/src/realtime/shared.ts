import type { PublicClient } from "viem";
import { getDeployments, type TriptychDeployment } from "../client";
import { TriptychError } from "../errors";

/**
 * Triptych's deployments on the chain `publicClient` reads (one per DEX): where a chain-wide helper finds every
 * address it needs.
 *
 * @throws TriptychError `INVALID_INPUT` when the client names no chain, or Triptych isn't deployed on it
 */
export function chainDeployments(publicClient: PublicClient): [TriptychDeployment, ...TriptychDeployment[]] {
  const chain = publicClient.chain;
  if (!chain) {
    throw new TriptychError("INVALID_INPUT", "The public client has no chain: pass `chain` to createPublicClient");
  }
  const [first, ...rest] = getDeployments(chain.id);
  if (!first) {
    throw new TriptychError("INVALID_INPUT", `Triptych is not deployed on chain ${chain.id}`, { chainId: chain.id });
  }
  return [first, ...rest];
}
