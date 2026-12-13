import * as core from "@triptych-fi/sdk-core";

/**
 * Whether US stock prices are live at `timestamp` (unix seconds), by the contracts' own calendar: Sunday 20:00 to
 * Friday 20:00 New York time, less NYSE's holidays and the evenings of its early closes. Outside it a stock's feed is
 * stale and its positions are valued at the last close
 */
export const isMarketOpen = (timestamp: number): boolean => core.isMarketOpen(timestamp);

/**
 * When US stock prices are next live (unix seconds): `timestamp` itself while they are, else the next session's start,
 * always 20:00 New York
 *
 * @example
 * const now = Math.floor(Date.now() / 1000);
 * const secondsLeft = nextMarketOpen(now) - now; // 0 while the market is open
 */
export const nextMarketOpen = (timestamp: number): number => core.nextMarketOpen(timestamp);
