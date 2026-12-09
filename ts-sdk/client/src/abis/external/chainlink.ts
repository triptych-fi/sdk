import { parseAbi } from "viem";

/** A Chainlink aggregator's latest round: what the oracle reads behind each token's price */
export const chainlinkAggregatorAbi = /*#__PURE__*/ parseAbi([
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
]);

/**
 * A Chainlink feed as the oracle lists it (a proxy). The proxy emits nothing: each new answer is an event of the
 * aggregator behind it now, which Chainlink can replace
 */
export const chainlinkFeedAbi = /*#__PURE__*/ parseAbi([
  "function aggregator() view returns (address)",
  "event AnswerUpdated(int256 indexed current, uint256 indexed roundId, uint256 updatedAt)",
]);
