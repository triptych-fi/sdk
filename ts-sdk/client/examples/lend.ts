// Lend the stable, or take it back: tsx examples/lend.ts supply|withdraw
import { account, args, show, stable, triptych } from "./setup";

if (args[0] === "withdraw") await show("withdraw", triptych.withdraw({ account, asset: stable, amount: "all" }));
else await show("supply", triptych.supply({ asset: stable, amount: 100_000000n, account }));
