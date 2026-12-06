/** A JSON Schema node, as far as the tool definitions use it. `format: "bigint"` marks an integer sent as a decimal string */
export interface JsonSchema {
  type?: "object" | "array" | "string" | "number" | "integer" | "boolean";
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: readonly string[];
  additionalProperties?: boolean;
  items?: JsonSchema;
  oneOf?: readonly JsonSchema[];
  enum?: readonly string[];
  const?: string;
  pattern?: string;
  format?: "bigint";
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
}

export const address = (description: string): JsonSchema => ({
  type: "string",
  pattern: "^0x[0-9a-fA-F]{40}$",
  description,
});
export const amount = (description: string): JsonSchema => ({
  type: "string",
  pattern: "^[0-9]+$",
  format: "bigint",
  description,
});
export const object = (
  properties: Record<string, JsonSchema>,
  required: readonly string[],
  description?: string,
): JsonSchema => ({
  type: "object",
  ...(description && { description }),
  properties,
  required,
  additionalProperties: false,
});

export const UNITS = 'in the token\'s smallest units as a decimal string (1 USDG with 6 decimals = "1000000")';
export const payments = (what: string): JsonSchema => ({
  type: "array",
  description: `${what}: one entry per token`,
  items: object({ token: address("The token"), amount: amount(`How much, ${UNITS}`) }, ["token", "amount"]),
});
const account = /*#__PURE__*/ address("The position's owner: the wallet that will send");
export const id = /*#__PURE__*/ amount("The position id, a decimal string");
export const slippageBps: JsonSchema = {
  type: "integer",
  format: "bigint",
  minimum: 0,
  maximum: 2000,
  description: "Slippage tolerance in basis points. Default 50 (0.5%)",
};
export const payNative: JsonSchema = {
  type: "boolean",
  description: "Pay WETH amounts as ETH with the call (default true). False pulls WETH like any token",
};
export const borrowMode: JsonSchema = {
  type: "string",
  enum: ["pair", "token0", "token1"],
  description:
    "What is borrowed: both tokens in the range's ratio (\"pair\", the default), or one of the sorted pair's tokens",
};
export const position = { account, id };
