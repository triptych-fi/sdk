// The intents as tools for a model: the definitions, then one JSON tool call run the way an agent loop would
import { intentTools, preparedToJson, prepareIntent, TriptychError } from "../src/index";
import { account, stable, triptych } from "./setup";

console.log(intentTools.map((t) => `${t.name}: ${t.description}`).join("\n"));

// What a model would send back: plain JSON, amounts as decimal strings
const call = { name: "supply", input: { asset: stable, amount: "100000000", account } };
try {
  const prepared = await prepareIntent(triptych, call.name, call.input);
  console.log(JSON.stringify(preparedToJson(prepared), null, 2)); // the tool result for the model
  // prepared.execute() stays here, with the code that holds the wallet
} catch (error) {
  console.log(JSON.stringify(error instanceof TriptychError ? error : String(error))); // errors are tool results too
}
