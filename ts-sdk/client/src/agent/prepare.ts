import { TriptychError } from "../errors";
import type { Prepared } from "../intents";
import type { RouterPlan } from "../router";
import type { TriptychClient } from "../triptych";
import { tools } from "./tools";
import { fromJson } from "./validate";

/**
 * Prepares the intent a model asked for: `args` is the tool call's JSON input, checked against the intent's schema
 * as far as shapes go (the intent itself validates the values). Nothing is signed or sent: the result's `send` is for
 * the code that holds the wallet, after whatever confirmation it wants.
 *
 * @example
 * const prepared = await prepareIntent(triptych, call.name, call.input);
 * const result = preparedToJson(prepared); // back to the model as the tool result
 *
 * @throws TriptychError `INVALID_INPUT` for an unknown intent or malformed arguments, and whatever the intent throws
 */
export async function prepareIntent(
  triptych: TriptychClient,
  name: string,
  args: unknown,
): Promise<Prepared<unknown, RouterPlan | undefined>> {
  const found = tools.find((t) => t.name === name);
  if (!found) throw new TriptychError("INVALID_INPUT", `There is no intent named ${name}`, { name });
  // Each tool is named after the client's own method
  const prepare = triptych[found.name] as (args: never) => Promise<Prepared<unknown, RouterPlan | undefined>>;
  return prepare(fromJson(found.inputSchema, args ?? {}, name) as never);
}
