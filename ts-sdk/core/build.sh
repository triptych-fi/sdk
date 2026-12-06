#!/bin/sh
# Builds the WebAssembly package (pkg/) from rust-sdk/wasm. The package is committed and CI compares it byte for byte,
# so every path that differs between machines is written the same way: the home folder as "~", and the standard
# library's source as rustc itself names it (rustup's rust-src component keeps a copy under the toolchain's name,
# "stable-…" on one machine and "1.100.0-…" on another).
set -e
std_source="$(rustc --print sysroot)/lib/rustlib/src/rust"
std_commit="$(rustc -vV | sed -n 's/commit-hash: //p')"
RUSTFLAGS="--remap-path-prefix=$HOME=~ --remap-path-prefix=$std_source=/rustc/$std_commit" \
  wasm-pack build ../../rust-sdk/wasm --target web --release --out-dir ../../ts-sdk/core/pkg \
  --out-name triptych_sdk_core --no-pack
rm -f pkg/.gitignore
