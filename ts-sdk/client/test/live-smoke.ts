// Read-only check against the live chain: ROBINHOOD_RPC_URL=… tsx test/live-smoke.ts. Sends nothing.
import { createPublicClient, custom, http, type PublicClient } from "viem";
import { robinhood } from "viem/chains";
import { createTriptychClient, type PoolChoice, TriptychError } from "../src/index";

const url = process.env.ROBINHOOD_RPC_URL;
if (!url) throw new Error("set ROBINHOOD_RPC_URL");
const inner = http(url)({ chain: robinhood });
let requests = 0;
const counting = custom({
  request: (args) => {
    requests++;
    return inner.request(args);
  },
});
const publicClient = createPublicClient({ chain: robinhood, transport: counting }) as PublicClient;
const show = (value: unknown) => JSON.stringify(value, (_, v) => (typeof v === "bigint" ? `${v}n` : v), 1);
const account = "0x1111111111111111111111111111111111111111";

const triptych = createTriptychClient({ publicClient });
const { weth, stable } = triptych.external;
const pools: PoolChoice[] = [
  { dex: "uniswap-v3", fee: 3000 },
  { dex: "uniswap-v4", fee: 500, tickSpacing: 10 },
];

for (const pool of pools) {
  const key = pool.dex;
  if (!triptych.deployments.some((d) => d.key === key)) continue;
  for (const run of ["first", "again"]) {
    requests = 0;
    try {
      const open = await triptych.openPosition({
        pair: { token0: stable, token1: weth },
        pool,
        range: { lowerPrice: 1800, upperPrice: 2300, quote: stable },
        margin: { token: stable, amount: 100_000000n },
        leverage: 3,
        account,
      });
      console.log(key, run, "requests:", requests, "actions:", open.plan.encode().actions, "value:", open.value);
      if (run === "first")
        console.log(
          show({
            preview: open.preview,
            warnings: open.warnings,
            approvals: open.approvals.map(({ send: _, ...a }) => a),
          }),
        );
    } catch (error) {
      console.log(key, run, "requests:", requests, error instanceof TriptychError ? show(error) : error);
    }
  }
}

requests = 0;
const supplied = await triptych.supply({ asset: stable, amount: 10_000000n, account });
console.log(
  "supply requests:",
  requests,
  show({
    preview: supplied.preview,
    warnings: supplied.warnings.map((w) => w.code),
    approvals: supplied.approvals.length,
  }),
);
// Position 1 is Uniswap v3's first: its id's top byte is that adapter's index, 0
for (const [name, run] of [
  ["withdraw", () => triptych.withdraw({ account, asset: stable, amount: "all" })],
  ["addMargin", () => triptych.addMargin({ account, id: 1n, margin: { token: stable, amount: 1n } })],
  ["liquidate", () => triptych.liquidate({ borrower: account, id: 1n })],
] as const) {
  await run().then(
    () => console.log(name, "prepared"),
    (error) => console.log(name, error instanceof TriptychError ? error.code : String(error).slice(0, 200)),
  );
}
requests = 0;
await triptych.closePosition({ account, id: 1n }).then(
  (close) => console.log("close", show(close.preview)),
  (error) =>
    console.log(
      "close requests:",
      requests,
      error instanceof TriptychError ? show(error) : String(error).slice(0, 300),
    ),
);
