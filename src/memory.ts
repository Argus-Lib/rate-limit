import type {
  ConsumeOptions,
  Limiter,
  RateLimitConfig,
  RateLimitResult,
} from "./types.js";

interface BucketState {
  tokens: number;
  updatedAt: number;
}

interface WindowState {
  count: number;
  windowStart: number;
}

/** In-memory limiter. Single process only (use Redis for distributed). */
export class MemoryLimiter implements Limiter {
  private buckets = new Map<string, BucketState>();
  private windows = new Map<string, WindowState>();
  private sliding = new Map<string, number[]>();

  constructor(private config: RateLimitConfig) {}

  private now(override?: number): number {
    return override ?? Date.now();
  }

  async consume(key: string, opts: ConsumeOptions = {}): Promise<RateLimitResult> {
    const now = this.now(opts.now);
    const cost = opts.cost ?? 1;
    switch (this.config.algorithm) {
      case "token-bucket":
        return this.tokenBucket(key, cost, now);
      case "fixed-window":
        return this.fixedWindow(key, cost, now, true);
      case "sliding-window":
        return this.slidingWindow(key, cost, now, true);
    }
  }

  async peek(key: string, now?: number): Promise<RateLimitResult> {
    const t = this.now(now);
    switch (this.config.algorithm) {
      case "token-bucket":
        return this.tokenBucket(key, 0, t);
      case "fixed-window":
        return this.fixedWindow(key, 0, t, false);
      case "sliding-window":
        return this.slidingWindow(key, 0, t, false);
    }
  }

  async reset(key: string): Promise<void> {
    this.buckets.delete(key);
    this.windows.delete(key);
    this.sliding.delete(key);
  }

  // ---- algorithms ----

  private tokenBucket(key: string, cost: number, now: number): RateLimitResult {
    const cfg = this.config as Extract<RateLimitConfig, { algorithm: "token-bucket" }>;
    let st = this.buckets.get(key);
    if (!st) st = { tokens: cfg.capacity, updatedAt: now };
    const elapsedSec = Math.max(0, (now - st.updatedAt) / 1000);
    st.tokens = Math.min(cfg.capacity, st.tokens + elapsedSec * cfg.refillPerSec);
    st.updatedAt = now;

    if (cost > 0 && st.tokens >= cost) {
      st.tokens -= cost;
      this.buckets.set(key, st);
      return { allowed: true, remaining: Math.floor(st.tokens), limit: cfg.capacity, retryAfterMs: 0 };
    }
    if (cost === 0) {
      return { allowed: st.tokens >= 1, remaining: Math.floor(st.tokens), limit: cfg.capacity, retryAfterMs: 0 };
    }
    // not enough tokens: time until `cost` is available
    const deficit = cost - st.tokens;
    const waitMs = Math.ceil((deficit / cfg.refillPerSec) * 1000);
    this.buckets.set(key, st);
    return { allowed: false, remaining: Math.floor(st.tokens), limit: cfg.capacity, retryAfterMs: waitMs };
  }

  private fixedWindow(key: string, cost: number, now: number, consume: boolean): RateLimitResult {
    const cfg = this.config as Extract<RateLimitConfig, { algorithm: "fixed-window" }>;
    let st = this.windows.get(key);
    const windowStart = Math.floor(now / cfg.windowMs) * cfg.windowMs;
    if (!st || st.windowStart !== windowStart) {
      st = { count: 0, windowStart };
    }
    const willBe = st.count + cost;
    const allowed = willBe <= cfg.limit;
    if (consume && allowed && cost > 0) st.count = willBe;
    this.windows.set(key, st);
    const resetIn = windowStart + cfg.windowMs - now;
    return {
      allowed,
      remaining: Math.max(0, cfg.limit - st.count),
      limit: cfg.limit,
      retryAfterMs: allowed ? 0 : resetIn,
    };
  }

  private slidingWindow(key: string, cost: number, now: number, consume: boolean): RateLimitResult {
    const cfg = this.config as Extract<RateLimitConfig, { algorithm: "sliding-window" }>;
    const start = now - cfg.windowMs;
    const list = (this.sliding.get(key) ?? []).filter((t) => t > start);
    const willBe = list.length + cost;
    const allowed = willBe <= cfg.limit;
    if (consume && allowed && cost > 0) {
      for (let i = 0; i < cost; i++) list.push(now);
    }
    this.sliding.set(key, list);
    const retryAfterMs = allowed ? 0 : Math.max(0, (list[0] ?? now) + cfg.windowMs - now);
    return {
      allowed,
      remaining: Math.max(0, cfg.limit - list.length),
      limit: cfg.limit,
      retryAfterMs,
    };
  }
}

/** Convenience factory. */
export function createLimiter(config: RateLimitConfig): Limiter {
  return new MemoryLimiter(config);
}
