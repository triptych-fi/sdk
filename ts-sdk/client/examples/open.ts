// Open a 3x position on the stable / WETH pool with 100 of the stable as margin, 15% either side of the price:
// tsx examples/open.ts [uniswap-v3|uniswap-v4]
import type { PoolChoice } from "../src/index";
import { account, args, show, stable, triptych, weth } from "./setup";

const POOLS: Record<string, PoolChoice> = {
  "uniswap-v3": { dex: "uniswap-v3", fee: 3000 },
  "uniswap-v4": { dex: "uniswap-v4", fee: 500, tickSpacing: 10 },
};
const pool = POOLS[args[0] ?? "uniswap-v3"];
if (!pool) throw new Error(`no example pool on ${args[0]}: use ${Object.keys(POOLS).join(", ")}`);

// The oracle's price of WETH in the stable, to put a range around
const pair = await triptych.dex(pool.dex).pair(stable, weth);
const [stablePriceWad, wethPriceWad] =
  pair.token0.toLowerCase() === stable.toLowerCase()
    ? [pair.price0Wad, pair.price1Wad]
    : [pair.price1Wad, pair.price0Wad];
const price = Number(wethPriceWad) / Number(stablePriceWad);

await show(
  "open",
  triptych.openPosition({
    pair: { token0: stable, token1: weth },
    pool,
    range: { lowerPrice: price * 0.85, upperPrice: price * 1.15, quote: stable },
    margin: { token: stable, amount: 100_000000n },
    leverage: 3,
    account,
  }),
);
