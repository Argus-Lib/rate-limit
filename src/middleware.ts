import { createLimiter } from "./memory.js";
import type { Limiter, RateLimitConfig, RateLimitResult } from "./types.js";

/** Extract the client key from a request (IP by default). */
export interface KeyFn {
  (req: { ip?: string; headers?: Record<string, string | string[] | undefined>; socket?: { remoteAddress?: string } }): string;
}

export const ipKey: KeyFn = (req) =>
  req.ip ?? (req.headers?.["x-forwarded-for"] as string)?.split(",")[0]?.trim() ?? req.socket?.remoteAddress ?? "unknown";

export type MiddlewareOptions = RateLimitConfig & {
  /** Override the limiter (e.g. a RedisLimiter). */
  limiter?: Limiter;
  /** Key extraction (default: client IP). */
  key?: KeyFn;
  /** Custom bucket-name prefix (e.g. route or "login"). */
  scope?: string;
  /** Cost per request (default 1). */
  cost?: number;
  /** Standard headers to set (RateLimit-*). Default true. */
  headers?: boolean;
};

function applyHeaders(
  res: { setHeader?: (k: string, v: string) => void },
  r: RateLimitResult,
  withHeaders: boolean,
): void {
  if (!withHeaders || !res.setHeader) return;
  res.setHeader("RateLimit-Limit", String(r.limit));
  res.setHeader("RateLimit-Remaining", String(Math.max(0, r.remaining)));
  if (!r.allowed) res.setHeader("Retry-After", String(Math.ceil(r.retryAfterMs / 1000)));
}

const blockedBody = (r: RateLimitResult) => ({
  error: "rate_limited",
  retryAfterMs: r.retryAfterMs,
  limit: r.limit,
});

/**
 * Express / Connect / raw-http middleware.
 *
 * ```ts
 * app.use(argusRateLimit({ algorithm: "token-bucket", capacity: 60, refillPerSec: 1 }));
 * ```
 */
export function argusRateLimit(options: MiddlewareOptions) {
  const limiter = options.limiter ?? createLimiter(options);
  const keyFn = options.key ?? ipKey;
  const scope = options.scope ?? "global";
  const cost = options.cost ?? 1;
  const withHeaders = options.headers ?? true;

  // biome-ignore lint/suspicious/noExplicitAny: duck-typed req/res
  return function rateLimitMiddleware(req: any, res: any, next: (err?: unknown) => void): void {
    const key = `${scope}:${keyFn(req)}`;
    limiter
      .consume(key, { cost })
      .then((r) => {
        applyHeaders(res, r, withHeaders);
        if (!r.allowed) {
          try {
            res.statusCode = 429;
            res.setHeader?.("content-type", "application/json");
            res.end?.(JSON.stringify(blockedBody(r)));
          } catch {
            /* noop */
          }
          return;
        }
        next();
      })
      .catch(next);
  };
}

/**
 * Fastify plugin.
 *
 * ```ts
 * await app.register(argusRateLimitFastify, { algorithm: "sliding-window", limit: 100, windowMs: 60000 });
 * ```
 */
// biome-ignore lint/suspicious/noExplicitAny: fastify plugin without hard dep
export async function argusRateLimitFastify(app: any, options: MiddlewareOptions) {
  const limiter = options.limiter ?? createLimiter(options);
  const keyFn = options.key ?? ((req: { ip?: string }) => req.ip ?? "unknown");
  const scope = options.scope ?? "global";
  const cost = options.cost ?? 1;
  const withHeaders = options.headers ?? true;
  app.addHook("onRequest", async (request: any, reply: any) => {
    const key = `${scope}:${keyFn(request)}`;
    const r = await limiter.consume(key, { cost });
    if (withHeaders) {
      reply.header("RateLimit-Limit", String(r.limit));
      reply.header("RateLimit-Remaining", String(Math.max(0, r.remaining)));
    }
    if (!r.allowed) {
      reply.header("Retry-After", String(Math.ceil(r.retryAfterMs / 1000)));
      await reply.code(429).send(blockedBody(r));
    }
  });
}
