// What the chain cannot list: an account's positions, what it paid in, and its trades. Needs INDEXER_URL
import { createIndexerClient, positionIds } from "../src/index";
import { account, triptych } from "./setup";

const url = process.env.INDEXER_URL;
if (!url) throw new Error("set INDEXER_URL");
const indexer = createIndexerClient({ url });

const ids = await positionIds(indexer, triptych, account);
const [{ priced, unpriced }, flows, trades] = await Promise.all([
  triptych.positionsOrUnpriced(account, ids),
  indexer.flows(account),
  indexer.trades({ account, limit: 10 }),
]);

for (const p of priced) {
  // A position's id is its own across the set's DEXes: the DEX is in its top byte
  const flow = flows.find((f) => f.positionId === String(p.id));
  const equity = Number(p.collateralUsdWad - p.debtUsdWad) / 1e18;
  const pnl = flow ? equity + flow.withdrawnUsd - flow.depositedUsd : undefined;
  console.log(
    `#${p.id}`,
    `equity $${equity.toFixed(2)}`,
    `health ${(Number(p.healthWad) / 1e18).toFixed(3)}`,
    pnl === undefined ? "" : `PnL $${pnl.toFixed(2)}`,
  );
}
if (unpriced.length) console.log(unpriced.length, "position(s) the oracle cannot price right now");
for (const t of trades)
  console.log(new Date(t.timestamp * 1000).toISOString(), t.kind, `#${t.positionId}`, `$${t.sizeUsd.toFixed(2)}`);
