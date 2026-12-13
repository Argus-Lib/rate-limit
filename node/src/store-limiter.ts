import type { KeyValueStore } from "@argus-lib/store";
import type { ConsumeOptions, Limiter, RateLimitConfig, RateLimitResult } from "./types.js";

/**
 * A limiter whose algorithm runs over ANY `@argus-lib/store` `KeyValueStore`.
 *
 * Storage is fully configurable: pass an in-memory store (default), a Redis
 * store, or your own implementation. The algorithm math (token bucket / fixed /
 * sliding window) lives here and is shared regardless of backend.
 */
export class StoreLimiter implements Limiter {
  constructor(
    private store: KeyValueStore,
    private config: RateLimitConfig,
    private scope = "rl",
  ) {}

  private key(k: string): string {
    return `${this.scope}:${k}`;
  }

  async consume(key: string, opts: ConsumeOptions = {}): Promise<RateLimitResult> {
    switch (this.config.algorithm) {
      case "token-bucket":
        return this.tokenBucket(key, opts);
      case "fixed-window":
        return this.fixedWindow(key, opts);
      case "sliding-window":
        return this.slidingWindow(key, opts);
    }
  }

  async peek(key: string, now?: number): Promise<RateLimitResult> {
    return this.consume(key, { cost: 0, now });
  }

  async reset(key: string): Promise<void> {
    await this.store.del(this.key(`${key}:bucket`));
    await this.store.del(this.key(`${key}:window`));
    await this.store.del(this.key(`${key}:sliding`));
  }

  // ---- token bucket (state: JSON {tokens, ts}) ----
  private async tokenBucket(key: string, opts: ConsumeOptions): Promise<RateLimitResult> {
    const cfg = this.config as Extract<RateLimitConfig, { algorithm: "token-bucket" }>;
    const now = opts.now ?? Date.now();
    const cost = opts.cost ?? 1;
    const k = this.key(`${key}:bucket`);
    const raw = await this.store.get(k);
    let tokens = cfg.capacity;
    let ts = now;
    if (raw) {
      const st = JSON.parse(raw) as { tokens: number; ts: number };
      tokens = st.tokens;
      ts = st.ts;
    }
    const elapsedSec = Math.max(0, (now - ts) / 1000);
    tokens = Math.min(cfg.capacity, tokens + elapsedSec * cfg.refillPerSec);

    let allowed = false;
    let retryAfterMs = 0;
    if (cost > 0 && tokens >= cost) {
      tokens -= cost;
      allowed = true;
    } else if (cost > 0) {
      retryAfterMs = Math.ceil(((cost - tokens) / cfg.refillPerSec) * 1000);
    } else {
      allowed = tokens >= 1;
    }
    // Persist with a TTL long enough to fully refill.
    const ttl = Math.ceil((cfg.capacity / cfg.refillPerSec) * 2) + 1;
    await this.store.set(k, JSON.stringify({ tokens, ts: now }), ttl);
    return { allowed, remaining: Math.floor(tokens), limit: cfg.capacity, retryAfterMs };
  }

  // ---- fixed window (state: counter via incrBy) ----
  private async fixedWindow(key: string, opts: ConsumeOptions): Promise<RateLimitResult> {
    const cfg = this.config as Extract<RateLimitConfig, { algorithm: "fixed-window" }>;
    const now = opts.now ?? Date.now();
    const cost = opts.cost ?? 1;
    const windowId = Math.floor(now / cfg.windowMs);
    const k = this.key(`${key}:window:${windowId}`);
    const ttlSec = Math.ceil(cfg.windowMs / 1000) + 1;
    if (cost === 0) {
      const raw = await this.store.get(k);
      const count = raw ? Number(raw) : 0;
      return {
        allowed: count < cfg.limit,
        remaining: Math.max(0, cfg.limit - count),
        limit: cfg.limit,
        retryAfterMs: 0,
      };
    }
    const count = await this.store.incrBy(k, cost, ttlSec);
    const allowed = count <= cfg.limit;
    const resetIn = (windowId + 1) * cfg.windowMs - now;
    return {
      allowed,
      remaining: Math.max(0, cfg.limit - count),
      limit: cfg.limit,
      retryAfterMs: allowed ? 0 : resetIn,
    };
  }

  // ---- sliding window (state: JSON array of timestamps) ----
  private async slidingWindow(key: string, opts: ConsumeOptions): Promise<RateLimitResult> {
    const cfg = this.config as Extract<RateLimitConfig, { algorithm: "sliding-window" }>;
    const now = opts.now ?? Date.now();
    const cost = opts.cost ?? 1;
    const k = this.key(`${key}:sliding`);
    const raw = await this.store.get(k);
    const list: number[] = raw ? (JSON.parse(raw) as number[]).filter((t) => t > now - cfg.windowMs) : [];
    const allowed = list.length + cost <= cfg.limit;
    if (cost > 0 && allowed) for (let i = 0; i < cost; i++) list.push(now);
    await this.store.set(k, JSON.stringify(list), Math.ceil(cfg.windowMs / 1000) + 1);
    const retryAfterMs = allowed ? 0 : Math.max(0, (list[0] ?? now) + cfg.windowMs - now);
    return {
      allowed,
      remaining: Math.max(0, cfg.limit - list.length),
      limit: cfg.limit,
      retryAfterMs,
    };
  }
}
