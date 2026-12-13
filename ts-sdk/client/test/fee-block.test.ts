import assert from "node:assert/strict";
import { test } from "node:test";
import type { ClientContext } from "../src/client/context";
import { positionMethods } from "../src/client/positions";

test("the position lens and refused token checks use the same requested block", async () => {
  const blocks: (bigint | undefined)[] = [];
  const ctx = {
    deployment: { contracts: {} },
    publicClient: {
      readContract: async ({ blockNumber, functionName }: { blockNumber?: bigint; functionName: string }) => {
        blocks.push(blockNumber);
        return functionName === "price"
          ? [0n, 0n, true]
          : [{ id: 1n, token0: "a", token1: "b", debts: [], stale: true }];
      },
    },
  } as unknown as ClientContext;
  await positionMethods(ctx).positionsOrUnpriced("0x01", [1n], 123n);
  assert.deepEqual(blocks, [123n, 123n, 123n]);
});
