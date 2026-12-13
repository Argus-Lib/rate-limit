import { createStore, type KeyValueStore, type StoreFactoryOptions } from "@argus-lib/store";
import { StoreLimiter } from "./store-limiter.js";
import type { Limiter, RateLimitConfig } from "./types.js";

export * from "./types.js";
export { MemoryLimiter, createLimiter } from "./memory.js";
export { StoreLimiter } from "./store-limiter.js";

export interface BuildLimiterOptions extends StoreFactoryOptions {
  /** An explicit limiter wins over store-based construction. */
  limiter?: Limiter;
}

/**
 * Build a limiter with **configurable storage**. Storage selection is fully
 * pluggable:
 *   - `{ limiter }` — use a ready limiter
 *   - `{ store }` — run the algorithm over any `@argus-lib/store` KeyValueStore
 *   - `{ backend: "redis", redisUrl }` — distributed
 *   - `{ backend: "memory" }` — in-process default
 */
export async function buildLimiter(
  config: RateLimitConfig,
  options: BuildLimiterOptions = {},
): Promise<{ limiter: Limiter; store: KeyValueStore | null; distributed: boolean }> {
  if (options.limiter) {
    return { limiter: options.limiter, store: options.store ?? null, distributed: options.backend === "redis" };
  }
  const { store, info } = await createStore(options);
  return { limiter: new StoreLimiter(store, config), store, distributed: info.distributed };
}

