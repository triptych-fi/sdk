# triptych-sdk-core

Triptych's contract math in Rust, bit-exact with the Solidity code of the contracts
([triptych-fi/core](https://github.com/triptych-fi/core), the `contracts/` submodule).
Pure functions, no I/O, one dependency that matters (`alloy-primitives`). It holds the contracts' math and nothing
else: every module is a port, proven by vectors generated from the Solidity code.

```bash
cargo add triptych-sdk-core alloy-primitives
```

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

What no contract computes is in the two crates built on this one, so the TypeScript and Rust clients can never
disagree on a number:

| Crate | What it holds |
|---|---|
| [`triptych-sdk-flows`](../flows) | The numbers behind a transaction: sizing, minimums, ranges, approvals |
| [`triptych-sdk-metrics`](../metrics) | What an app shows: values, profit, rates, charts, totals |
| [`triptych-sdk-wasm`](../wasm) | The JavaScript bindings for all three, built into the TypeScript core package |

| Module | Port of | What it gives an app and a keeper |
|---|---|---|
| `health` | `HealthMath`, `HealthLogic.position` | Four-corner health check, collateral value, oracle sqrt price, a position's liquidation penalty |
| `lens` | `TriptychLens` + `TriptychPreviews` searches | Liquidation prices, max borrow, max leverage, swap into a range, open preview |
| `liquidation` | `LiquidationLogic` | Repay cap, seized units |
| `market` | `Market`, `BorrowLogic` (market part) | Shares, accrual, rates, borrow, repay and liquidation repay amounts |
| `irm` | `Market` adaptive curve (`adaptiveRate`, `rateAtTargetArea`, `expMinusOne`, `curve`), Solady `expWad`, `lnWad` | Borrow rate per second, its exact integral over a period, the rate at target over time |
| `fees` | `FeeLogic` | Pending LP fees per holder |
| `position_id` | `PositionId` | A position id from its adapter's index and count, and back |
| `calendar` | `MarketCalendar` | Whether US stock prices are live at a timestamp; when they next are (for a countdown: no contract computes it) |
| `uniswap` | vendored v4-core `TickMath`, `SqrtPriceMath`, `FullMath`, `BitMath`; `LiquidityAmounts` | Tick and liquidity math |

Callers supply on-chain state (oracle prices, σ, market totals, debts). Positions are described by
`CollateralInput` (range, the account's liquidity, and each token's price, decimals and σ); debts by `DebtInput`,
usually built with `CollateralInput::debt`.

## Bit-exactness

Every function returns exactly what its contract counterpart returns, and an `Error` exactly where the contract
reverts. That is proven, not assumed:

- The contracts' `script/SdkVectors.s.sol` runs ~20,000 inputs (random, log-uniform magnitudes, edge values) through
  the real Solidity code, including `TriptychPreviews` (the lens and its previews) and `LiquidationLogic` against a stub deployment, and writes
  `formal/vectors/*.txt`, which this crate keeps as `tests/vectors/*.txt`.
- `tests/vectors.rs` replays every vector and requires identical output or an error. `write_off.txt` (the real
  `TriptychMarketManager._writeOff`, through `script/sdk/WriteOffHarness.sol`) is replayed by the contracts' Lean
  proofs (`formal/`) instead. `position_id.txt` is replayed by both.
- `just vectors-check` fails if they differ from the contracts' (`contracts/formal/vectors`), so a contract change
  can't silently drift from the port.

`tests/properties.rs` adds proptest properties (rounding favors the protocol, searches return what they claim,
liquidations never take more than the balance).

Every Solidity operation that can revert is a checked operation here; clippy's `arithmetic_side_effects`, cast
and panic lints are `deny`, and the crate forbids `unsafe`.

## Not included

- Position-level borrow limits that need other state (max debts per position, pair debt caps, pair collateral
  caps) and the slot0 deviation guard: the client crate checks them with the chain's values.

## Wire format (`serde` / `wasm`)

Both features are off by default. `serde` adds `Serialize` / `Deserialize` to the public types; `wasm` adds their
TypeScript types, for the bindings crate.

Every integer wider than `u8` is a string: `U256` and `U160` as `0x` hex, `I256`, `u64` and `u128` as decimal.
Inputs accept decimal or hex. JavaScript's `BigInt(value)` reads all of them.

## Commands

From the repository root:

```
just check     # the whole workspace: fmt, clippy (host and wasm32), tests, docs, MSRV, wasm build, vectors in sync
just vectors   # copy the contracts' vectors into tests/vectors
```
