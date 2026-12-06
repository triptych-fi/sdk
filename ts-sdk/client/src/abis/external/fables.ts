import { parseAbi } from "viem";

/**
 * Fables' emission stream: FABLES settles hourly as a merkle root of each account's cumulative earnings, and anyone
 * can claim a leaf, which mints what's unclaimed to the leaf's account. A Triptych position's leaf is its Fables account
 * (kind 0, `id` = the address as a number)
 */
export const fablesEmissionStreamAbi = /*#__PURE__*/ parseAbi([
  "function claim(uint8 kind, uint256 id, uint256 cumulative, bytes32[] proof) returns (uint256)",
  "function keyOf(uint8 kind, uint256 id) pure returns (bytes32)",
  "function claimedOf(bytes32 key) view returns (uint256)",
  "function rootCount() view returns (uint256)",
  "function rootAt(uint256 seq) view returns (bytes32 root, uint256 cumulativeTotal, uint64 asOf)",
  "function weeklyBudget(uint256 week) view returns (uint256)",
  "error InvalidProof()",
  "error NothingToClaim()",
  "error NoRoot()",
]);

/**
 * A Fables hook: its pools' dynamic swap fee now (hundredths of a bip, each way), the claim fee it takes from unstaked
 * LPs' swap fees (bps), and its voter. The older hooks have one claim fee and one pause for all their pools; the newer
 * ones (SPCX, GME, ETH / SPY) have them per pool
 */
export const fablesHookAbi = /*#__PURE__*/ parseAbi([
  "function currentFee(bytes32 poolId, bool zeroForOne) view returns (uint24)",
  "function claimFeeBps() view returns (uint16)",
  "function claimFeeBps(bytes32 poolId) view returns (uint16)",
  "function ballotGate() view returns (address)",
  "function paused() view returns (bool)",
  "function pausedFor(bytes32 poolId) view returns (bool)",
]);

/**
 * Fables' voter: each pool's share of a week's FABLES (1e18-scaled, after the class caps), known once the week is
 * checkpointed. Weeks are Tuesday-aligned epochs, numbered as the emission stream's `weeklyBudget` weeks
 */
export const fablesVoterAbi = /*#__PURE__*/ parseAbi([
  "function currentEpoch() view returns (uint256)",
  "function checkpointedThroughEpoch() view returns (uint256)",
  "function emissionShareOf(uint256 epoch, bytes32 poolId) view returns (uint256)",
  "function isGaugeEarning(bytes32 poolId) view returns (bool)",
]);
