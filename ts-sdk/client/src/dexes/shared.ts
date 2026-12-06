import { TriptychError } from "../errors";
import type { PoolSpec } from "./types";

/** A fee in hundredths of a bip (3000 = 0.30%) as a wad (1e18 = 100%) */
export const pipsWad = (pips: number): bigint => BigInt(pips) * 10n ** 12n;

/** The error for a `PoolSpec` that lacks what the DEX names its pools by */
export const missingSpec = (what: string, spec: PoolSpec) =>
  new TriptychError("INVALID_INPUT", `This DEX's pools are named by ${what}`, {
    fee: spec.fee,
    tickSpacing: spec.tickSpacing,
  });
