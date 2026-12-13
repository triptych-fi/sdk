import * as core from "@triptych-fi/sdk-core";

/**
 * The index, in its set, of the adapter position `id` was opened through (`PositionId.adapterIndex`). A set that
 * several DEXes share (Core) tells their positions apart by it: it is the deployment's `adapterIndex`. Every position
 * of an isolated set has 0
 */
export const positionAdapterIndex = (id: bigint): number => core.positionAdapterIndex(id.toString());

/**
 * Position `id`'s count under its adapter, from 1 (`PositionId.number`): the short number to show for it. The id itself
 * carries the adapter's index in its top byte, so the second DEX of a shared set has ids from 2^248 + 1
 *
 * @example
 * `#${positionNumber(position.id)}` // "#12"
 */
export const positionNumber = (id: bigint): bigint => BigInt(core.positionNumber(id.toString()));
