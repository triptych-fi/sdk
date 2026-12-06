import type { BaseClient } from "../client";
import type { Prepared } from "../intents";
import {
  addMargin,
  claimRewards,
  closePosition,
  collectFees,
  collectLeftoverFees,
  compound,
  liquidate,
  openPosition,
  removeMargin,
  repay,
  setLeverage,
  supply,
  switchDebt,
  withdraw,
} from "../intents";
import type { RouterPlan } from "../router";
import {
  address,
  amount,
  borrowMode,
  id,
  type JsonSchema,
  object,
  payments,
  payNative,
  position,
  slippageBps,
  UNITS,
} from "./schema";

type Preparer = (client: BaseClient, args: never) => Promise<Prepared<unknown, RouterPlan | undefined>>;
const tool = <A>(
  name: string,
  description: string,
  inputSchema: JsonSchema,
  prepare: (client: BaseClient, args: A) => Promise<Prepared<unknown, RouterPlan | undefined>>,
) => ({
  name,
  description,
  inputSchema,
  prepare: prepare as Preparer,
});

export const tools = /*#__PURE__*/ (() =>
  [
    tool(
      "openPosition",
      "Prepare opening a leveraged liquidity position: margin from the wallet plus borrowed tokens become one concentrated-liquidity position. Returns the preview (size, debt, health, liquidation prices), warnings and missing approvals.",
      object(
        {
          pair: object(
            { token0: address("One token of the pair"), token1: address("The other token") },
            ["token0", "token1"],
            "The pair's two tokens, in any order",
          ),
          pool: object(
            {
              fee: {
                type: "integer",
                description: "The pool's fee in hundredths of a basis point (3000 = 0.30%). Uniswap v3 and v4",
              },
              tickSpacing: { type: "integer", description: "The pool's tick spacing. Uniswap v4 and Fables" },
              hooks: address(
                "Fables (required) and Uniswap v4: the pool's hooks contract (default: none on Uniswap v4)",
              ),
            },
            [],
            "Which of the DEX's pools for the pair",
          ),
          range: {
            description: "The price range, by ticks or by prices",
            oneOf: [
              object({ tickLower: { type: "integer" }, tickUpper: { type: "integer" } }, ["tickLower", "tickUpper"]),
              object(
                {
                  lowerPrice: { type: "number", exclusiveMinimum: 0, description: "Human price, e.g. 1800" },
                  upperPrice: { type: "number", exclusiveMinimum: 0 },
                  quote: address(
                    "The token the prices are quoted in, per unit of the other. Default: the pair's higher address",
                  ),
                },
                ["lowerPrice", "upperPrice"],
              ),
            ],
          },
          margin: payments("What the wallet puts in, in one of the pair's tokens or both"),
          leverage: {
            type: "number",
            minimum: 1,
            description: "Position size over margin: 1 borrows nothing, 3 borrows twice the margin's value. Default 1",
          },
          borrow: {
            description: 'What is borrowed. Default "pair"',
            oneOf: [
              borrowMode,
              object(
                {
                  token0Bps: {
                    type: "integer",
                    minimum: 0,
                    maximum: 10000,
                    description: "Share of the debt's value borrowed in token0, in basis points",
                  },
                },
                ["token0Bps"],
              ),
            ],
          },
          swap: { type: "boolean", description: "Swap margin and debt into the range's ratio (default true)" },
          slippageBps,
          account: address("The wallet that will send: checks its balance and approvals"),
          payNative,
        },
        ["pair", "pool", "range", "margin"],
      ),
      openPosition,
    ),
    tool(
      "closePosition",
      "Prepare closing a position entirely: redeems its liquidity, repays its debts by swapping what is needed, and pays the rest to the owner, with its rewards on Fables. Works even when the oracle has no fresh price.",
      object(
        {
          ...position,
          slippageBps,
          receiveNative: { type: "boolean", description: "Receive WETH proceeds as ETH (default true)" },
        },
        ["account", "id"],
      ),
      closePosition,
    ),
    tool(
      "addMargin",
      "Prepare adding margin from the wallet to a position: more liquidity, the same debt, lower leverage.",
      object(
        {
          ...position,
          margin: payments("What the wallet adds, in the position's tokens"),
          swap: { type: "boolean", description: "Swap the margin into the range's ratio (default true)" },
          slippageBps,
          payNative,
        },
        ["account", "id", "margin"],
      ),
      addMargin,
    ),
    tool(
      "removeMargin",
      "Prepare taking margin out of a position to the owner: less liquidity, the same debt, higher leverage. The preview has maxFraction, the most that stays safe.",
      object(
        {
          ...position,
          fraction: {
            type: "number",
            exclusiveMinimum: 0,
            maximum: 1,
            description: "Share of the position's liquidity to take out (0.25 = a quarter)",
          },
          slippageBps,
        },
        ["account", "id", "fraction"],
      ),
      removeMargin,
    ),
    tool(
      "repay",
      "Prepare repaying a position's debt from the wallet: the same liquidity, less debt.",
      object(
        {
          ...position,
          repay: {
            description: "What to repay",
            oneOf: [
              { type: "string", const: "all", description: "Every debt in the position's tokens" },
              payments("Amounts per debt token"),
            ],
          },
          gasReserve: amount(`ETH left in the wallet for gas when repaying in ETH, ${UNITS}`),
          payNative,
        },
        ["account", "id", "repay"],
      ),
      repay,
    ),
    tool(
      "setLeverage",
      "Prepare moving a position to a target leverage without touching the wallet: up borrows more and adds it as liquidity, down redeems liquidity and repays debt. With swap false, down repays each debt with its own token only (for a position out of range: stops the interest on the debt in the token it holds) and warns TARGET_NOT_REACHED where it stops short.",
      object(
        {
          ...position,
          leverage: { type: "number", minimum: 1, description: "The leverage to reach: size over margin" },
          borrow: borrowMode,
          swap: { type: "boolean", description: "Lowering: swap redeemed tokens into the debts (default true)" },
          slippageBps,
        },
        ["account", "id", "leverage"],
      ),
      setLeverage,
    ),
    tool(
      "switchDebt",
      "Prepare moving a position's debt from one of its two tokens into the other without touching the wallet: borrows the other token, sells it for the token owed and repays. The liquidity stays; the direction changes.",
      object(
        {
          ...position,
          from: address("The token owed now, one of the position's two: its debt moves into the other one"),
          amount: amount(`How much of that debt moves, ${UNITS} (default: all of it)`),
          slippageBps,
        },
        ["account", "id", "from"],
      ),
      switchDebt,
    ),
    tool(
      "collectFees",
      "Prepare paying a position's earned swap fees to its owner.",
      object(position, ["account", "id"]),
      collectFees,
    ),
    tool(
      "compound",
      "Prepare adding a position's earned swap fees to its own liquidity.",
      object({ ...position, slippageBps }, ["account", "id"]),
      compound,
    ),
    tool(
      "claimRewards",
      "Prepare claiming an account's FABLES from a Fables position, held or no longer held (after a liquidation). It first claims what Fables settled to the position (in the same router call where the router can). Fables deployments only.",
      object(
        {
          ...position,
          proofsUrl: {
            type: "string",
            description:
              "Fables only: URL serving the latest proofs file or proxy endpoint (defaults to Fables' S3 file)",
          },
        },
        ["account", "id"],
      ),
      claimRewards,
    ),
    tool(
      "collectLeftoverFees",
      "Prepare paying the swap fees an account is still owed from a position it no longer holds, after a liquidation took its units. List those positions with the indexer's liquidatedPositions.",
      object(position, ["account", "id"]),
      collectLeftoverFees,
    ),
    tool(
      "liquidate",
      "Prepare liquidating an unhealthy position (health under 1) with no capital: collateral is seized, sold for the debt, and what is left goes to the liquidator. Warns WOULD_REVERT when the position is healthy.",
      object(
        {
          borrower: address("The owner of the unhealthy position"),
          id,
          repay: address("Which of its debts to repay (default: the largest)"),
          account: address("The liquidator: the wallet that will send"),
          slippageBps,
        },
        ["borrower", "id"],
      ),
      liquidate,
    ),
    tool(
      "supply",
      "Prepare lending a token to its market to earn the interest borrowers pay.",
      object(
        {
          asset: address("The token to lend"),
          amount: amount(`How much, ${UNITS}`),
          account: address("The wallet that will send: checks its balance and approval"),
          payNative,
        },
        ["asset", "amount"],
      ),
      supply,
    ),
    tool(
      "withdraw",
      "Prepare withdrawing a lender's deposit, interest included. Warns LOW_MARKET_CASH when the market cannot pay it all now.",
      object(
        {
          account: address("The lender: the wallet that will send"),
          asset: address("The token lent"),
          amount: {
            description: "How much to take out",
            oneOf: [{ type: "string", const: "all" }, amount(`An amount, ${UNITS}`)],
          },
          receiveNative: { type: "boolean", description: "Receive WETH as ETH (default true)" },
        },
        ["account", "asset", "amount"],
      ),
      withdraw,
    ),
  ] as const)();

/** The name of an intent, as a tool */
export type IntentName = (typeof tools)[number]["name"];

/** One intent described for a model: its name, what it does, and the JSON Schema of its arguments */
export interface IntentTool {
  name: IntentName;
  description: string;
  inputSchema: JsonSchema;
}

/**
 * Every intent as a tool definition, for any agent framework: pass `name`, `description` and `inputSchema` as they
 * are (MCP), or as `input_schema` (Claude) or `parameters` (OpenAI). Run a call with `prepareIntent`.
 *
 * In the schemas, integers that can exceed 2^53 (token amounts, position ids) are decimal strings.
 *
 * @example
 * const response = await anthropic.messages.create({
 *   model,
 *   messages,
 *   tools: intentTools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema })),
 * });
 */
export const intentTools: readonly IntentTool[] = /*#__PURE__*/ tools.map(({ name, description, inputSchema }) => ({
  name,
  description,
  inputSchema,
}));
