import init, { initSync } from "@triptych-fi/sdk-core";

let loading: Promise<void> | undefined;

/**
 * Loads the WebAssembly core (`@triptych-fi/sdk-core`) once. Every intent calls it, so call it yourself only before using
 * the pure flows (`buildOpenPlan`, `previewState`, …) directly.
 *
 * Works in browsers and bundlers (fetches the `.wasm` next to the package) and in Node (reads it from disk).
 */
export function loadCore(): Promise<void> {
  if (!loading) {
    const promise = (async () => {
      const runtime = globalThis as { process?: { versions?: { node?: string } }; window?: unknown };
      if (runtime.process?.versions?.node === undefined || runtime.window !== undefined) {
        await init();
        return;
      }
      // Named through variables so browser bundles and their type checks never look for Node's modules
      const fs: string = "node:fs/promises";
      const url: string = "node:url";
      const { readFile }: { readFile: (path: string) => Promise<Uint8Array> } = await import(/* @vite-ignore */ fs);
      const { fileURLToPath }: { fileURLToPath: (url: URL) => string } = await import(/* @vite-ignore */ url);
      initSync({
        module: await readFile(
          fileURLToPath(new URL("triptych_sdk_core_bg.wasm", import.meta.resolve("@triptych-fi/sdk-core"))),
        ),
      });
    })();
    loading = promise;
    promise.catch(() => {
      if (loading === promise) loading = undefined;
    });
  }
  return loading;
}
