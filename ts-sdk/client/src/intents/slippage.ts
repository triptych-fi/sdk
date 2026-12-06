import { TriptychError } from "../errors";

/** Default slippage tolerance of every intent: 0.5% */
export const DEFAULT_SLIPPAGE_BPS = 50n;

/** The highest slippage an intent takes, 20%: past it a sandwich could take a fifth of a trade */
export const MAX_SLIPPAGE_BPS = 2_000n;

/** Slippage in basis points, checked */
export function slippageOf(slippageBps: bigint | undefined, fallback: bigint): bigint {
  const bps = slippageBps ?? fallback;
  if (bps < 0n || bps > MAX_SLIPPAGE_BPS)
    throw new TriptychError("INVALID_INPUT", "Slippage is in basis points, at most 2,000 (20%)", {
      slippageBps: String(bps),
    });
  return bps;
}
