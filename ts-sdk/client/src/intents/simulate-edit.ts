import { type Address, decodeFunctionResult, encodeFunctionData, erc20Abi, hexToBigInt, multicall3Abi } from "viem";
import { triptychLensAbi } from "../abis";
import type { BaseClient } from "../client";
import { TriptychError } from "../errors";
import { sameToken } from "../router";
import type { EditIntentPreview } from "./position";
import type { Prepared } from "./prepared";

/**
 * Simulate a prepared edit and read its resulting lens state and wallet deltas in the SAME block.
 * Requires eth_simulateV1. Includes prerequisite approvals from calls(), without simulating wallet
 * validation, bundler fees or signatures. Throws on unavailable RPC, revert or incomplete response.
 * Wallet changes in WETH include the change in native ETH.
 */
export async function simulateEdit(
  client: BaseClient,
  account: Address,
  id: bigint,
  edit: Prepared<EditIntentPreview>,
) {
  const { publicClient, deployment } = client;
  const { token0, token1 } = edit.preview;
  const multicall = publicClient.chain?.contracts?.multicall3?.address ?? "0xcA11bde05977b3631167028862bE2a173976CA11";
  const wallet = [token0, token1].map((to) => ({
    to,
    data: encodeFunctionData({ abi: erc20Abi, functionName: "balanceOf", args: [account] }),
  }));
  wallet.push({
    to: multicall,
    data: encodeFunctionData({ abi: multicall3Abi, functionName: "getEthBalance", args: [account] }),
  });
  const read = {
    to: deployment.contracts.lens,
    data: encodeFunctionData({ abi: triptychLensAbi, functionName: "getPosition", args: [account, id] }),
  };
  const steps = (await edit.calls()).map((call) => ({ ...call, account, maxFeePerGas: 0n, maxPriorityFeePerGas: 0n }));
  const calls = [read, ...wallet, ...steps, read, ...wallet];
  const [block] = await publicClient.simulateBlocks({ blocks: [{ blockOverrides: { baseFeePerGas: 0n }, calls }] });
  const result = block?.calls;
  if (!result || result.length !== calls.length || result.some((r) => r.status !== "success"))
    throw new TriptychError("REVERTED", "The edit or a balance read failed in simulation");
  const end = 4 + steps.length;
  const position = (i: number) =>
    decodeFunctionResult({ abi: triptychLensAbi, functionName: "getPosition", data: result[i].data });
  const delta = (i: number) => hexToBigInt(result[end + i].data) - hexToBigInt(result[i].data);
  const native = delta(3);
  const change = (token: Address, i: number) => delta(i) + (sameToken(token, deployment.external.weth) ? native : 0n);
  const before = position(0),
    after = position(end);
  for (const state of [before, after]) {
    if (
      state.id !== id ||
      !sameToken(state.account, account) ||
      !sameToken(state.adapter, deployment.contracts.adapter) ||
      !sameToken(state.token0, token0) ||
      !sameToken(state.token1, token1)
    )
      throw new TriptychError("INVALID_INPUT", "The simulated position does not match this edit");
  }
  return { before, after, wallet0: change(token0, 1), wallet1: change(token1, 2), native };
}
