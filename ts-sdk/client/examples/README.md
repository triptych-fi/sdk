# Examples

One script per thing a user does. Each prints what would happen and sends nothing unless you add `--send`.

```sh
export RPC_URL=...            # the chain's RPC (Robinhood Chain by default)
export DEPLOYMENT=uniswap-v3  # or uniswap-v4
export PRIVATE_KEY=0x...      # only for --send; use a throwaway wallet
export ACCOUNT=0x...          # without a key: the account to prepare for

pnpm tsx examples/markets.ts
pnpm tsx examples/open.ts              # preview a 3x position on 100 of the stable
pnpm tsx examples/open.ts --send
pnpm tsx examples/manage.ts add-margin <id> [--send]   # also: remove-margin, repay, leverage, collect, compound, close
pnpm tsx examples/lend.ts supply|withdraw [--send]
pnpm tsx examples/liquidate.ts <borrower> <id> [--send]
pnpm tsx examples/agent-tools.ts       # the intents as JSON tools, driven by a JSON call
pnpm tsx examples/session-key.ts       # a bot's session key on a user's smart account (TRIPTYCH_SESSION)
INDEXER_URL=... pnpm tsx examples/history.ts
```
