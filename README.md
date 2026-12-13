# Triptych SDK

[![CI][ci-badge]][ci-url]
[![License][license-badge]][license-url]

Build on [Triptych](https://docs.triptych.fi) in TypeScript or Rust. Triptych turns a DEX liquidity position into
collateral you can borrow against.

## Documentation

Visit [docs.triptych.fi](https://docs.triptych.fi/integrate/overview) for guides and the full API.

## Features

- Open, adjust and close leveraged positions on Triptych
- Lend to and withdraw from the lending markets
- See every action before you sign it: size, debt, health, liquidation prices
- Missing approvals sent for you, through Permit2
- The contracts' math in Rust, tested against the Solidity code itself

## Supported

| Chains | DEXes |
|---|---|
| Robinhood Chain | Uniswap v3, Uniswap v4, Fables |

## TypeScript quickstart

### 1. Install

```bash
pnpm add @triptych-fi/sdk viem
```

### 2. Create a client

```ts
import { createPublicClient, http } from "viem";
import { robinhood } from "viem/chains";
import { createTriptychClient } from "@triptych-fi/sdk";

const publicClient = createPublicClient({ chain: robinhood, transport: http() });
const triptych = createTriptychClient({ publicClient, wallet }); // wallet: a viem wallet client
```

### 3. Open a position

3x on ETH / USDG, with 1,000 USDG of margin. Preparing signs nothing.

```ts
const { weth, stable } = triptych.external;

const open = await triptych.openPosition({
  pair: { token0: weth, token1: stable },
  pool: { dex: "uniswap-v4", fee: 500, tickSpacing: 10 },
  range: { lowerPrice: 2700, upperPrice: 3300 },
  margin: { token: stable, amount: 1_000_000000n },
  leverage: 3,
});

open.preview; // size, debt, health, liquidation prices
await open.execute(); // the missing approvals, then the open
```

### 4. Lend

Lend 100 USDG to its market. It earns the interest borrowers pay.

```ts
const supply = await triptych.supply({ asset: stable, amount: 100_000000n });
await supply.execute(); // the missing approval, then the deposit
```

That's it. See the [docs](https://docs.triptych.fi/integrate/typescript) for every method.

## Rust quickstart

The crates are the contracts' math as pure functions: you read the state from the chain and pass it in.

```bash
cargo add triptych-sdk-core alloy-primitives
```

Check a position's health, exactly as the contracts do:

```rust
use alloy_primitives::{U256, uint};
use triptych_sdk_core::{Asset, CollateralInput, TokenInput, health, uniswap};

fn main() -> Result<(), triptych_sdk_core::Error> {
    // Each token's oracle price, decimals and stress factor (σ), as read from the chain
    let eth = TokenInput {
        price_wad: uint!(3000_000000000000000000_U256),
        decimals: 18,
        sigma_wad: uint!(1150000000000000000_U256),
    };
    let usdg = TokenInput {
        price_wad: uint!(1000000000000000000_U256),
        decimals: 6,
        sigma_wad: uint!(1020000000000000000_U256),
    };

    // A full-range ETH / USDG position that owes 100 USDG
    let collateral = CollateralInput {
        sqrt_pa_x96: uniswap::MIN_SQRT_PRICE,
        sqrt_pb_x96: uniswap::MAX_SQRT_PRICE,
        liquidity: 100_000_000_000_000,
        token0: eth,
        token1: usdg,
    };
    let debt = collateral.debt(&Asset::Token1, U256::from(100_000_000_u64))?;

    // The same four-corner health check the contracts run
    let token_penalty = uint!(1080000000000000000_U256); // 1.08: each token's liquidation penalty
    let penalty = health::position_penalty(token_penalty, token_penalty, &[]);
    let result = health::evaluate(&collateral, &[debt], penalty)?;
    assert!(result.passes());
    Ok(())
}
```

`triptych-sdk-flows` sizes a transaction and `triptych-sdk-metrics` computes what an app shows. See the
[docs](https://docs.triptych.fi/integrate/rust) and [docs.rs](https://docs.rs/triptych-sdk-core).

## Packages

| Package | Language | What it is |
|---|---|---|
| [`@triptych-fi/sdk`](ts-sdk/client) | TypeScript | The client: one call per user action |
| [`@triptych-fi/sdk-core`](ts-sdk/core) | TypeScript | The Rust crates as WebAssembly |
| [`triptych-sdk-core`](rust-sdk/core) | Rust | The contracts' math |
| [`triptych-sdk-flows`](rust-sdk/flows) | Rust | Sizing a transaction |
| [`triptych-sdk-metrics`](rust-sdk/metrics) | Rust | The numbers an app shows |
| [`triptych-sdk-wasm`](rust-sdk/wasm) | Rust | The JavaScript bindings |

A TypeScript app needs `@triptych-fi/sdk` only. In Rust, add the crate you call.

## Build from source

Needs Rust stable with the `wasm32-unknown-unknown` target, [just](https://just.systems), Node 22.12+ and pnpm 10.

```bash
git clone https://github.com/triptych-fi/sdk
cd sdk
git submodule update --init
pnpm install
just check
```

`just check` runs everything CI does. The contracts are [triptych-fi/core](https://github.com/triptych-fi/core), here
as the `contracts/` submodule.

## License

MIT, see [LICENSE](LICENSE).

[ci-badge]: https://github.com/triptych-fi/sdk/actions/workflows/check.yml/badge.svg
[ci-url]: https://github.com/triptych-fi/sdk/actions/workflows/check.yml
[license-badge]: https://img.shields.io/badge/license-MIT-blue
[license-url]: LICENSE
