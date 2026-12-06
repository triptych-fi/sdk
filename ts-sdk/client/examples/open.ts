// Open a 3x position on the stable / WETH pool with 100 of the stable as margin, 15% either side of the price
import { account, show, stable, triptych, weth } from "./setup";

const key = triptych.deployment.key;
const pool =
  key === "uniswap-v3" ? { fee: 3000 } : key === "uniswap-v4" ? { fee: 500, tickSpacing: 10 } : { tickSpacing: 50 };

// The oracle's price of WETH in the stable, to put a range around
const pair = await triptych.pair(stable, weth);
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
