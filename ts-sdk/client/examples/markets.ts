// What can be lent and borrowed in this deployment, and what an account has lent
import { formatUnits } from "viem";
import { account, triptych } from "./setup";

const [markets, deposits] = await Promise.all([triptych.markets(), triptych.lender(account)]);
for (const m of markets) {
  const pct = (wad: bigint) => `${(Number(wad) / 1e16).toFixed(2)}%`;
  const lent = deposits.find((d) => d.asset === m.asset)?.assets ?? 0n;
  console.log(
    m.asset,
    `supply ${formatUnits(m.supplyAssets, m.decimals)}`,
    `borrowed ${formatUnits(m.borrowAssets, m.decimals)}`,
    `lend APR ${pct(m.supplyAprWad)}`,
    `borrow APR ${pct(m.borrowAprWad)}`,
    `you lent ${formatUnits(lent, m.decimals)}`,
  );
}
