# triptych-sdk-metrics

The numbers an app shows about Triptych markets and positions. Pure functions, no I/O. Not a contract port: what
every app must show the same way, so it lives here. Built on [`triptych-sdk-core`](../core) (the contracts' math)
and [`triptych-sdk-flows`](../flows).

```bash
cargo add triptych-sdk-metrics
```

API: [docs.rs/triptych-sdk-metrics](https://docs.rs/triptych-sdk-metrics). Guide: [docs.triptych.fi](https://docs.triptych.fi/integrate/rust).

| Module | What it gives |
|---|---|
| `position`, `pnl` | A position valued at the pool's prices, its profit (open: borrow fees left out; closed), against holding, impermanent loss |
| `rates`, `yields` | Borrow and supply rates, debt accrued since a read, APRs and projected earnings |
| `range_apr` | A range's APR from the pool's fee growth: the full-range APR (fees, and rewards to staked liquidity), a range's concentration, what a holder keeps |
| `rewards`, `swap_fees` | Staking rewards (Fables' budget), a live swap's LP fees |
| `portfolio`, `lending` | An account's positions added up and its net value, time in range; markets and a lender's supplies added up |
| `stats` | The protocol across accounts: a window's volume and fees earned, a leaderboard, open positions per market and direction |
| `payoff` | Payoff curves with carry, impermanent loss and return on margin, exposure and the neutral borrow split |
| `liquidity` | Liquidity bars, depth and an order book's levels |
| `swap` | A swap's price impact, a pool's spread, the amount to sell for an amount wanted |
| `prices` | Re-exported from the flows crate: the USD prices a pool implies |

`f64` where a number is only charted; exact integers where it comes from on-chain values. Features `serde` and `wasm`
as in the core crate. `benches/sdk.rs` times the hot paths of all three crates (`just bench`). Commands: `just check` from the repository root.
