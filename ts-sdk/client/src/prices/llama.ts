import type { Address } from "viem";
import { TriptychError } from "../errors";

const API = "https://coins.llama.fi/prices/current";
/** DefiLlama's free tier caps the URL at 9,000 characters, about 53 per token */
const PER_CALL = 150;

/** DefiLlama's name for each chain the SDK prices tokens on, by chain id */
export const LLAMA_CHAINS: Readonly<Record<number, string>> = { 1: "ethereum", 4663: "robinhood" };

/** What one `fetchTokenPrices` call read */
export interface TokenPrices {
  /** USD per whole token, keyed by the lowercase address. A token DefiLlama doesn't price is absent */
  prices: Map<Address, number>;
  /** Tokens whose batch failed (network, rate limit): ask again later */
  failed: Address[];
}

/**
 * USD prices from DefiLlama, for display: a token Triptych has no oracle for (the swap tab's), or a USD figure next to an
 * amount. Never for risk, which reads Triptych's oracle only. Keyless; from a browser each user has its own rate limit.
 * Asks in batches of 150; a failed batch is reported in `failed`, never thrown
 *
 * @throws TriptychError INVALID_INPUT for a chain DefiLlama isn't wired for here
 */
export async function fetchTokenPrices(
  chainId: number,
  tokens: readonly Address[],
  options: { signal?: AbortSignal } = {},
): Promise<TokenPrices> {
  const chain = LLAMA_CHAINS[chainId];
  if (!chain) throw new TriptychError("INVALID_INPUT", `No DefiLlama prices for chain ${chainId}`, { chainId });
  const unique = [...new Set(tokens.map((token) => token.toLowerCase() as Address))];
  const batches = Array.from({ length: Math.ceil(unique.length / PER_CALL) }, (_, i) =>
    unique.slice(i * PER_CALL, (i + 1) * PER_CALL),
  );
  const result: TokenPrices = { prices: new Map(), failed: [] };
  await Promise.all(
    batches.map(async (batch) => {
      const coins = await readBatch(chain, batch, options.signal);
      if (!coins) {
        result.failed.push(...batch);
        return;
      }
      for (const [key, { price }] of Object.entries(coins)) {
        if (typeof price === "number" && Number.isFinite(price) && price > 0)
          result.prices.set(key.slice(key.indexOf(":") + 1).toLowerCase() as Address, price);
      }
    }),
  );
  return result;
}

async function readBatch(
  chain: string,
  batch: readonly Address[],
  signal: AbortSignal | undefined,
): Promise<Record<string, { price?: number }> | null> {
  try {
    const response = await fetch(`${API}/${batch.map((token) => `${chain}:${token}`).join(",")}`, { signal });
    if (!response.ok) return null;
    const answer = (await response.json()) as { coins?: Record<string, { price?: number }> };
    return answer.coins ?? {};
  } catch {
    return null;
  }
}
