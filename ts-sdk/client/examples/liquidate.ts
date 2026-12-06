// Liquidate an unhealthy position with no capital: tsx examples/liquidate.ts <borrower> <id>
import type { Address } from "viem";
import { account, args, show, triptych } from "./setup";

const [borrower, id] = args;
if (!borrower || !id) throw new Error("usage: liquidate.ts <borrower> <id>");
await show("liquidate", triptych.liquidate({ borrower: borrower as Address, id: BigInt(id), account }));
