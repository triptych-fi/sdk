# @triptych-fi/sdk-core

The SDK's Rust crates compiled to WebAssembly with `wasm-pack --target web`, through their bindings crate
(`rust-sdk/wasm`): the contracts' math, bit-exact (`core`: health checks, liquidation prices, max borrow and
leverage, the swap into a range, previews), the numbers behind a transaction (`flows`) and what an app shows
(`metrics`).

```ts
import init, { evaluateHealth, maxLeverage } from "@triptych-fi/sdk-core";

await init(); // once, loads the .wasm
const leverage = maxLeverage({ collateral, borrow: "pairRatio", params, borrowFeeWad: "0x0" });
```

Integers wider than `u8` are strings (hex on output); `BigInt(value)` reads them. `pnpm build` regenerates `pkg/`
from the Rust crates.
