# triptych-sdk-flows

The numbers behind every Triptych transaction: how much to swap, borrow, repay and redeem, and the minimums each step
carries. Pure functions, no I/O. Not a contract port: no contract computes these, but every client must compute them
the same way, so they live here. Built on [`triptych-sdk-core`](../core), the contracts' math.

```bash
cargo add triptych-sdk-flows
```

API: [docs.rs/triptych-sdk-flows](https://docs.rs/triptych-sdk-flows). Guide: [docs.triptych.fi](https://docs.triptych.fi/integrate/rust).

| Module | What it gives |
|---|---|
| `open`, `edit`, `close`, `lend`, `liquidate` | Sizing for each action: swaps, borrows, repays, redeems and their minimums. A step that needs a swap quote is split in two: one function sizes the swap, the client quotes it, a second turns the quote into a minimum |
| `range` | Tick alignment, the widest range, in-range and full-range checks, liquidation prices as pool prices, and the `f64` prices shown for ticks (display only, never for sizing) |
| `slippage` | The minimums and maximums a router plan carries for a slippage (exact integer square roots); a quote read back from its minimum; the input a wanted output takes |
| `approval` | How much to approve and when an allowance is too low (headroom for amounts that move before the block) |
| `prices` | The USD prices a pool implies for its two tokens |

Features `serde` and `wasm` as in the core crate. Commands: `just check` from the repository root.
