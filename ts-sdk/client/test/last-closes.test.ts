import assert from "node:assert/strict";
import { test } from "node:test";
import type { Address, PublicClient } from "viem";
import { robinhood } from "viem/chains";
import { createBaseClient, getDeployment } from "../src/index";

const deployment = getDeployment(robinhood.id, "uniswap-v3")!;
const STOCK: Address = "0x1111111111111111111111111111111111111111";
const QUOTE_A: Address = "0x2222222222222222222222222222222222222222";
const QUOTE_B: Address = "0x3333333333333333333333333333333333333333";
const AGGREGATOR: Address = "0x4444444444444444444444444444444444444444";
const CLOSED_AT = 1_796_000_000;

test("pairs asking for the same stale token's last close in the same moment share one read", async () => {
  const reads: string[] = [];
  const publicClient = {
    readContract: async ({ functionName }: { functionName: string }) => {
      reads.push(functionName);
      if (functionName === "getPair") return { stale0: true, stale1: false, price0Wad: 5n, price1Wad: 1n };
      if (functionName === "feedOf") return [AGGREGATOR, 3600, 18];
      if (functionName === "latestRoundData") return [1n, 100n, 0n, BigInt(CLOSED_AT), 1n];
      throw new Error(`unexpected read: ${functionName}`);
    },
  } as unknown as PublicClient;
  const client = createBaseClient({ publicClient, deployment });
  const count = (name: string) => reads.filter((read) => read === name).length;

  const [a, b] = await Promise.all([client.pairOrUnpriced(STOCK, QUOTE_A), client.pairOrUnpriced(STOCK, QUOTE_B)]);
  assert.deepEqual(a.lastClose, { priceWad: 5n, updatedAt: CLOSED_AT });
  assert.deepEqual(b.lastClose, { priceWad: 5n, updatedAt: CLOSED_AT });
  assert.equal(count("feedOf"), 1);
  assert.equal(count("latestRoundData"), 1);

  // Nothing is kept: a later read asks the feed again
  await client.pairOrUnpriced(STOCK, QUOTE_A);
  assert.equal(count("feedOf"), 2);
  assert.equal(count("latestRoundData"), 2);
});
