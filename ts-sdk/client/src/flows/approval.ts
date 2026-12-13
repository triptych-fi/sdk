import * as core from "@triptych-fi/sdk-core";

/**
 * What to approve for spending `amount`: 2% more and one wei, as amounts move a little between a preview and its
 * block (interest accrues, the pool moves)
 */
export const approvalAmount = (amount: bigint): bigint => BigInt(core.approvalAmount(amount.toString()));

/** Whether `allowance` is too low to spend `amount`: under the amount plus 1%. Never for nothing */
export const needsApproval = (amount: bigint, allowance: bigint): boolean =>
  core.needsApproval(amount.toString(), allowance.toString());
