# Triptych SDK

Build on [Triptych](https://docs.triptych.fi) in TypeScript or Rust.

Triptych is a lending protocol. A DEX liquidity position (Uniswap v3, Uniswap v4, Fables) is collateral, and it
borrows from lending markets.

```ts
import { createTriptychClient, getDeployment } from "@triptych/sdk";
import { createPublicClient, http } from "viem";
import { robinhood } from "viem/chains";

const publicClient = createPublicClient({ chain: robinhood, transport: http() });
const triptych = createTriptychClient({
  publicClient,
  wallet, // a viem wallet client
  deployment: getDeployment(robinhood.id, "uniswap-v4")!,
});
const { weth, stable } = triptych.deployment.external;

const open = await triptych.openPosition({
  pair: { token0: weth, token1: stable },
  pool: { fee: 500, tickSpacing: 10 },
  range: { lowerPrice: 2700, upperPrice: 3300 },
  margin: { token: stable, amount: 1_000_000000n },
  leverage: 3,
});

open.preview; // size, debt, health, liquidation prices
await open.execute(); // the missing approvals, then the open
```

## Packages

| Package | Language | What it is |
|---|---|---|
| [`@triptych/sdk`](ts-sdk/client) | TypeScript | The client: one call per user action |
| [`@triptych/sdk-core`](ts-sdk/core) | TypeScript | The Rust crates as WebAssembly |
| [`triptych-sdk-core`](rust-sdk/core) | Rust | The contracts' math, bit-exact |
| [`triptych-sdk-flows`](rust-sdk/flows) | Rust | Sizing a transaction |
| [`triptych-sdk-metrics`](rust-sdk/metrics) | Rust | The numbers an app shows |
| [`triptych-sdk-wasm`](rust-sdk/wasm) | Rust | The JavaScript bindings |
| `rust-sdk/client` | Rust | TODO: the client on [alloy](https://alloy.rs) |

Which one you need:

- **A TypeScript app or bot:** [`@triptych/sdk`](ts-sdk/client) alone. It brings `@triptych/sdk-core` with it.
- **Rust:** only the crate you call. `flows` is built on `core`, and `metrics` on both, so Cargo brings in what
  each one needs. Add `triptych-sdk-core` beside it when your code names its types, such as its errors.
- `triptych-sdk-wasm` is how the Rust crates reach JavaScript. Nothing depends on it directly.
- **A Rust app or bot:** the Rust client isn't written yet. It will offer the same calls as `@triptych/sdk`.

Each package has its own README.

## Same numbers as the contracts

- `triptych-sdk-core` is tested against vectors made by running the Solidity code itself.
- The same vectors tie the contracts' Lean proofs to that code.
- The TypeScript client computes no number of its own: each one comes from the Rust crates.

The contracts are [triptych-fi/core](https://github.com/triptych-fi/core), here as the `contracts/` submodule.

## Build and test

```
git submodule update --init
pnpm install
just check
```

| Command | What it does |
|---|---|
| `just check` | Everything CI checks, Rust and TypeScript |
| `just wasm-pkg` | Rebuilds `ts-sdk/core/pkg` after a Rust change |
| `just vectors` | Copies the contracts' vectors after a contract change |
| `pnpm generate` | In `ts-sdk/client`: regenerates the ABIs and addresses |

Needs Rust stable with the `wasm32-unknown-unknown` target (and 1.88 for the MSRV check),
[just](https://just.systems), Node 22.12+ and pnpm 10.

## License

MIT, see [LICENSE](LICENSE).
