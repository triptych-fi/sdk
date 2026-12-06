import type { Address } from "viem";
import type { RouteSplit } from "./types";

/** "uniswap-v4-fee" → "Uniswap V4 Fee", "Uniswap_V3" → "Uniswap V3", "pancake-infinity-cl" → "Pancake Infinity CL" */
export const venueName = (id: string): string =>
  id
    .replace(/^ROBINHOOD_/, "")
    // Mixed-case ids ("OrvexCL", "PancakeInfinityCLPool") split before the case is dropped
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .replace(/([a-z])v(\d)/gi, "$1 v$2")
    .replace(/(v\d)(cl|amm)\b/gi, "$1 $2")
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((word) =>
      /^(v\d+|cl|amm|pmm|ng)$/i.test(word)
        ? word.toUpperCase()
        : /^propamm$/i.test(word)
          ? "PropAMM"
          : word.charAt(0).toUpperCase() + word.slice(1),
    )
    .join(" ");

/** A hop's venues with each name once (a source can fill through several of its pools), the largest share first */
export const mergeVenues = (venues: { name: string; share: number }[]) =>
  [...venues.reduce((m, v) => m.set(v.name, (m.get(v.name) ?? 0) + v.share), new Map<string, number>())]
    .map(([name, share]) => ({ name, share }))
    .sort((a, b) => b.share - a.share);

/** Paths through the same tokens become one split; each hop's venues by their share of that split */
export function groupSplits(
  paths: { share: number; steps: { tokenIn: Address; tokenOut: Address; venue: string; share: number }[] }[],
): RouteSplit[] {
  const splits = new Map<
    string,
    { share: number; hops: { tokenIn: Address; tokenOut: Address; venues: Map<string, number> }[] }
  >();
  for (const path of paths) {
    const key = path.steps.map((step) => `${step.tokenIn}>${step.tokenOut}`.toLowerCase()).join("|");
    let split = splits.get(key);
    if (!split) {
      split = {
        share: 0,
        hops: path.steps.map((step) => ({ tokenIn: step.tokenIn, tokenOut: step.tokenOut, venues: new Map() })),
      };
      splits.set(key, split);
    }
    split.share += path.share;
    path.steps.forEach((step, i) => {
      const venues = split.hops[i]?.venues;
      venues?.set(step.venue, (venues.get(step.venue) ?? 0) + step.share);
    });
  }
  return [...splits.values()]
    .map((split) => ({
      share: split.share,
      hops: split.hops.map((hop) => {
        const total = [...hop.venues.values()].reduce((a, b) => a + b, 0) || 1;
        return {
          tokenIn: hop.tokenIn,
          tokenOut: hop.tokenOut,
          venues: [...hop.venues]
            .map(([id, v]) => ({ name: venueName(id), share: v / total }))
            .sort((a, b) => b.share - a.share),
        };
      }),
    }))
    .sort((a, b) => b.share - a.share);
}

/** One path through a route, as `groupSplits` takes it */
export type RoutePath = Parameters<typeof groupSplits>[0][number];
