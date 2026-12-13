/** The result of a limiter check. */
export interface RateLimitResult {
  allowed: boolean;
  /** Requests/tokens remaining after this one (>= 0). */
  remaining: number;
  /** Total limit for the window/bucket. */
  limit: number;
  /** Unix ms when the caller may retry (0 if allowed). */
  retryAfterMs: number;
}

export interface ConsumeOptions {
  /** How much to consume (default 1). Token bucket: weight. */
  cost?: number;
  /** Current time override (ms) — required for deterministic tests. */
  now?: number;
}

/** A limiter backend (in-memory or Redis-backed). */
export interface Limiter {
  /** Consume `cost` for `key`; returns whether allowed. */
  consume(key: string, opts?: ConsumeOptions): Promise<RateLimitResult>;
  /** Read state without consuming. */
  peek(key: string, now?: number): Promise<RateLimitResult>;
  /** Reset a key. */
  reset(key: string): Promise<void>;
}

export interface TokenBucketConfig {
  /** Bucket capacity (max burst). */
  capacity: number;
  /** Tokens refilled per second. */
  refillPerSec: number;
}

export interface FixedWindowConfig {
  /** Max requests per window. */
  limit: number;
  /** Window size in ms. */
  windowMs: number;
}

export interface SlidingWindowConfig {
  /** Max requests per window. */
  limit: number;
  /** Window size in ms. */
  windowMs: number;
}

/** A generic rate-limit algorithm config. */
export type RateLimitConfig =
  | ({ algorithm: "token-bucket" } & TokenBucketConfig)
  | ({ algorithm: "fixed-window" } & FixedWindowConfig)
  | ({ algorithm: "sliding-window" } & SlidingWindowConfig);
