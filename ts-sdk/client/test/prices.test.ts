import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { Address } from "viem";
import { fetchTokenPrices, TriptychError } from "../src/index";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const token = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address;

test("prices come back by lowercase address, unpriced tokens absent", async () => {
  const asked: string[] = [];
  globalThis.fetch = (async (url: string) => {
    asked.push(url);
    return Response.json({ coins: { [`robinhood:${token(10)}`]: { price: 2.5 }, [`robinhood:${token(11)}`]: {} } });
  }) as typeof fetch;
  const { prices, failed } = await fetchTokenPrices(4663, [token(10), token(11), token(10).toUpperCase() as Address]);
  assert.equal(asked.length, 1);
  assert.ok(asked[0]!.includes(`robinhood:${token(10)},robinhood:${token(11)}`), "each token once");
  assert.deepEqual([...prices], [[token(10), 2.5]]);
  assert.deepEqual(failed, []);
});

test("a failed batch is reported, the others still priced", async () => {
  const tokens = Array.from({ length: 160 }, (_, i) => token(i + 1));
  globalThis.fetch = (async (url: string) => {
    if (url.includes(token(1))) return new Response("", { status: 429 });
    return Response.json({ coins: { [`robinhood:${token(155)}`]: { price: 1 } } });
  }) as typeof fetch;
  const { prices, failed } = await fetchTokenPrices(4663, tokens);
  assert.equal(failed.length, 150, "the first batch of 150");
  assert.equal(prices.get(token(155)), 1);
});

test("a chain DefiLlama isn't wired for is refused", async () => {
  await assert.rejects(
    fetchTokenPrices(999, [token(1)]),
    (e) => e instanceof TriptychError && e.code === "INVALID_INPUT",
  );
});
