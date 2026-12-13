# Triptych SDK. `just check` runs everything CI should.

msrv := "1.88.0"

# Format, lint, test, docs, MSRV, wasm build, the committed wasm package, the benchmarks, vectors in sync with the
# contracts, and the TypeScript client
check: fmt-check lint test doc msrv wasm wasm-pkg-check bench-check vectors-check ts

# The TypeScript client (ts-sdk/client): Biome (format, sorted imports, lint), dependency rules and dead-code checks, types
# (examples included), every flow and intent offline, and the npm build
ts:
    cd ts-sdk/client && pnpm lint:ci && pnpm arch && pnpm knip && pnpm typecheck && pnpm test && pnpm build

fmt-check:
    cargo fmt --all --check

lint:
    cargo clippy --workspace --all-targets --all-features -- -D warnings
    cargo clippy -p triptych-sdk-wasm --target wasm32-unknown-unknown -- -D warnings

test:
    cargo test --workspace --all-features

doc:
    RUSTDOCFLAGS="-D warnings" cargo doc --workspace --no-deps --all-features

msrv:
    cargo +{{msrv}} check --workspace --all-features

wasm:
    cargo build -p triptych-sdk-wasm --target wasm32-unknown-unknown --release

# The WebAssembly package (ts-sdk/core/pkg) is committed, so apps build without Rust. Fails if the Rust crates
# changed without it being rebuilt (`just wasm-pkg`) and committed.
wasm-pkg-check: wasm-pkg
    git diff --exit-code -- ts-sdk/core/pkg

# Rebuild the committed WebAssembly package from the Rust crates
wasm-pkg:
    cd ts-sdk/core && pnpm build

# Time the hot paths: natively (Criterion) and as the app runs them (the WebAssembly package, in Node)
bench:
    cargo bench -p triptych-sdk-metrics --bench sdk
    node ts-sdk/core/bench.mjs

# Both benchmarks still run (Criterion's test mode runs each once, untimed): nothing else calls them, so a renamed
# field or a moved file would break them unseen
bench-check:
    cargo bench -p triptych-sdk-metrics --bench sdk -- --test
    node ts-sdk/core/bench.mjs > /dev/null

# Copy the differential vectors from the contracts (the `contracts/` submodule, triptych-fi/core), which generate
# them from the Solidity code (`script/SdkVectors.s.sol`) and keep them in `formal/vectors`
vectors:
    rm -rf rust-sdk/core/tests/vectors
    cp -r contracts/formal/vectors rust-sdk/core/tests/vectors

# Fails if the vectors here differ from the contracts' (and so the Rust port may have drifted)
vectors-check:
    diff -r contracts/formal/vectors rust-sdk/core/tests/vectors

# Both npm packages go through a dry-run publish, and the three crates are packed and built from the packed files.
# Commit first: cargo packages only committed files.
# Everything a release ships, checked without publishing
publish-check:
    pnpm -r publish --dry-run --access public --no-git-checks
    cargo package --workspace --exclude triptych-sdk-wasm

# At the versions in package.json and Cargo.toml: `@triptych-fi/sdk-core`, then `@triptych-fi/sdk`, then the three crates.
# Run on a clean main after `npm login` and `cargo login`, then tag that commit.
# Publish to npm and crates.io
publish: check publish-check
    pnpm -r publish --access public
    cargo publish --workspace --exclude triptych-sdk-wasm
