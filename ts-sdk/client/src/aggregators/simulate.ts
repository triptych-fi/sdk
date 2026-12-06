import { type Address, encodeFunctionData, erc20Abi, hexToBigInt, multicall3Abi, type PublicClient } from "viem";
import { TriptychError } from "../errors";
import { NATIVE_ETH, type SwapTx } from "./types";

const MULTICALL3: Address = "0xcA11bde05977b3631167028862bE2a173976CA11";

/**
 * What a built swap does to `who`'s balances, run on the latest block with `eth_simulateV1`: the same transaction the
 * wallet will sign, between two balance reads. It measures what actually arrives, whatever the aggregator's calldata
 * says (its recipient, its minimum). Null when the swap reverts. Gas is free in the simulation, so an ETH balance
 * (`NATIVE_ETH`) moves by the swap alone. Needs an RPC that serves `eth_simulateV1`: a failed request throws, so it
 * is never mistaken for a swap that reverts
 *
 * @throws TriptychError REVERTED (`details.errorName` "approve") when the approval itself would revert
 */
export async function simulateSwap(
  publicClient: PublicClient,
  who: Address,
  tokenIn: Address,
  tokenOut: Address,
  tx: Pick<SwapTx, "to" | "data" | "value">,
  /** An approval the wallet hasn't sent yet, run first in the simulation */
  approve?: { spender: Address; amount: bigint },
): Promise<{ spent: bigint; received: bigint } | null> {
  const multicall3 = publicClient.chain?.contracts?.multicall3?.address ?? MULTICALL3;
  const balance = (token: Address) =>
    token.toLowerCase() === NATIVE_ETH.toLowerCase()
      ? { to: multicall3, data: encodeFunctionData({ abi: multicall3Abi, functionName: "getEthBalance", args: [who] }) }
      : { to: token, data: encodeFunctionData({ abi: erc20Abi, functionName: "balanceOf", args: [who] }) };
  const reads = [balance(tokenIn), balance(tokenOut)];
  const zeroGas = { maxFeePerGas: 0n, maxPriorityFeePerGas: 0n };
  const first = approve
    ? [
        {
          account: who,
          to: tokenIn,
          data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [approve.spender, approve.amount] }),
          ...zeroGas,
        },
      ]
    : [];
  const [block] = await publicClient.simulateBlocks({
    blocks: [
      {
        blockOverrides: { baseFeePerGas: 0n },
        calls: [...first, ...reads, { account: who, to: tx.to, data: tx.data, value: tx.value, ...zeroGas }, ...reads],
      },
    ],
  });
  if (approve && block?.calls[0]?.status !== "success")
    throw new TriptychError("REVERTED", "The token refuses this approval", { errorName: "approve", token: tokenIn });
  const calls = (block?.calls ?? []).slice(first.length);
  if (calls.length !== 5 || calls.some((call) => call.status !== "success")) return null;
  const amount = (i: number) => hexToBigInt(calls[i]?.data ?? "0x0");
  return { spent: amount(0) - amount(3), received: amount(4) - amount(1) };
}
