import { createPublicClient, custom, type PublicClient } from "viem";

/**
 * `publicClient` with Multicall3 batching on: reads made in the same tick travel as one `eth_call`. An intent's dozen
 * reads become two or three requests, which keeps the SDK usable on a rate-limited public RPC.
 *
 * Returns the client unchanged when it already batches, or when its chain names no Multicall3 contract.
 */
export function batched(publicClient: PublicClient): PublicClient {
  if (publicClient.batch?.multicall || !publicClient.chain?.contracts?.multicall3) return publicClient;
  return createPublicClient({
    chain: publicClient.chain,
    transport: custom(publicClient),
    batch: { multicall: { batchSize: 16_384 } },
    cacheTime: publicClient.cacheTime,
    pollingInterval: publicClient.pollingInterval,
    ccipRead: publicClient.ccipRead,
  }) as PublicClient;
}

const flights = new WeakMap<object, Map<string, Promise<unknown>>>();

/** A read shared by every caller who asks while it is in flight; nothing is kept once it answers */
export function shared<T>(owner: object, key: string, read: () => Promise<T>): Promise<T> {
  let inFlight = flights.get(owner);
  if (!inFlight) {
    inFlight = new Map<string, Promise<unknown>>();
    flights.set(owner, inFlight);
  }
  const flying = inFlight;
  let value = flying.get(key) as Promise<T> | undefined;
  if (!value) {
    value = read().finally(() => flying.delete(key));
    flying.set(key, value);
  }
  return value;
}

const MAX_ONCE_ENTRIES = 1_024;
const caches = new WeakMap<object, Map<string, Promise<unknown>>>();

/** A read whose answer never changes (an immutable address, a pool's tick spacing), made once per client; a failure is not kept */
export function once<T>(owner: object, key: string, read: () => Promise<T>): Promise<T> {
  let cache = caches.get(owner);
  if (!cache) {
    cache = new Map<string, Promise<unknown>>();
    caches.set(owner, cache);
  }
  let value = cache.get(key) as Promise<T> | undefined;
  if (!value) {
    if (cache.size >= MAX_ONCE_ENTRIES) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    value = read();
    cache.set(key, value);
    value.catch(() => cache.delete(key));
  }
  return value;
}
