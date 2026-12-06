// Everything an owner does with an open position: tsx examples/manage.ts <action> <id>
import { account, args, show, stable, triptych } from "./setup";

const [action, idText] = args;
if (!action || !idText)
  throw new Error("usage: manage.ts add-margin|remove-margin|repay|leverage|collect|compound|close <id>");
const position = { account, id: BigInt(idText) };

const actions = {
  "add-margin": () => triptych.addMargin({ ...position, margin: { token: stable, amount: 50_000000n } }),
  "remove-margin": () => triptych.removeMargin({ ...position, fraction: 0.1 }),
  repay: () => triptych.repay({ ...position, repay: "all" }),
  leverage: () => triptych.setLeverage({ ...position, leverage: 2 }),
  collect: () => triptych.collectFees(position),
  compound: () => triptych.compound(position),
  close: () => triptych.closePosition(position),
};
const run = actions[action as keyof typeof actions];
if (!run) throw new Error(`unknown action ${action}`);
await show(action, run());
