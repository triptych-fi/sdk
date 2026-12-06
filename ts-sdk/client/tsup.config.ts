import { defineConfig } from "tsup";

// What npm gets: one ES module and its types. Inside this repo the package is used from source (package.json
// `exports`); `publishConfig` swaps in `dist` when it is packed
export default defineConfig({
  entry: { index: "src/index.ts", proxy: "src/aggregators/proxy.ts", session: "src/session/index.ts" },
  format: "esm",
  target: "es2022",
  dts: true,
  sourcemap: true,
  clean: true,
  treeshake: true,
});
