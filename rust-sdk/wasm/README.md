# triptych-sdk-wasm

The JavaScript bindings for [`triptych-sdk-core`](../core), [`triptych-sdk-flows`](../flows) and
[`triptych-sdk-metrics`](../metrics). `wasm-pack` builds this crate into the TypeScript core package
(`ts-sdk/core/pkg`, `@triptych-fi/sdk-core`): run `pnpm build` in `ts-sdk/core`.

No math lives here. Each export takes one request object, calls one function of the three crates, and returns one
result object typed by `tsify`. Integers wider than `u8` cross as strings; errors throw a JS `Error`.

| File | Binds |
|---|---|
| `lib.rs` | The core crate: health, lens, liquidation, market, rates, fees, Uniswap math |
| `flows.rs` | The flows crate |
| `metrics.rs`, `charts.rs` | The metrics crate (long series cross as flat `Float64Array`s) |
