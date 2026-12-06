import { parseAbi } from "viem";

/** A Chainlink aggregator's latest round: what the oracle reads behind each token's price */
export const chainlinkAggregatorAbi = /*#__PURE__*/ parseAbi([
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
]);
