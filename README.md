# @argus/rate-limit — distributed rate limiting

> Part of the [Argus](../README.md) security family. Configurable storage by design; in-memory default, Redis or your own backend.

Three algorithms — **token bucket**, **fixed window**, **sliding window** — over a
**pluggable store**. Same semantics in every language (see [spec/](spec/)).

## Install & use

```ts
import { buildLimiter, argusRateLimit } from "@argus/rate-limit";

// 1. Build a limiter over ANY store (memory default, Redis optional)
const { limiter } = await buildLimiter(
  { algorithm: "token-bucket", capacity: 60, refillPerSec: 1 },
  { redisUrl: process.env.REDIS_URL },          // omit for in-memory
);

// 2. Apply as Express/Connect middleware
app.use(argusRateLimit({ algorithm: "token-bucket", capacity: 60, refillPerSec: 1, limiter }));
```

```ts
// Fastify
await app.register(argusRateLimitFastify, { algorithm: "sliding-window", limit: 100, windowMs: 60000 });
```

```ts
// Use directly
const r = await limiter.consume(`login:${ip}`, { cost: 1 });
if (!r.allowed) return reply.code(429).header("Retry-After", Math.ceil(r.retryAfterMs / 1000)).send({});
```

## Pluggable storage (the core design)

Storage is **never hard-wired**. Algorithm logic (`StoreLimiter`) runs over any
[`@argus/store`](../store/) `KeyValueStore`:

| You pass | You get |
|---|---|
| `{ store }` (a `KeyValueStore`) | your storage |
| `{ backend: "redis", redisUrl }` | distributed Redis |
| `{ backend: "memory" }` (or nothing) | in-process default |
| `{ limiter }` | your own limiter entirely |

Implement `KeyValueStore` (`get`/`set`/`del`/`has`/`incrBy`/`setNx`/`ttlMs`/`close`) to plug in Postgres, DynamoDB, Memcached, etc., or `registerBackend("postgres", factory)` in `@argus/store`.

## Algorithms

All times in ms; state keyed by `(scope, key)`.

- **token-bucket** — `capacity` burst, `refillPerSec` steady rate. Best general default.
- **fixed-window** — `limit` per aligned `windowMs`. Cheapest; allows edge bursts.
- **sliding-window** — `limit` over a moving `windowMs`. Smoothest; more memory.

Exact math in [`spec/README.md`](spec/README.md).

## Cross-language

| Language | Path | Status |
|---|---|---|
| Node | `src/` | ✅ 13 tests |
| Python | `bindings/python/` (zero deps) | ✅ passes vectors |

New ports: implement `consume(key, cost, now)` for the three algorithms per [spec](spec/README.md) and replay [`spec/vectors/ratelimit-v1.json`](spec/vectors/ratelimit-v1.json).

## What it does NOT do

- **IP-keyed limits are spoofable behind a trusted proxy** — configure your proxy to set `X-Forwarded-For` and your framework to trust it.
- **It is not a DDoS shield.** For volumetric attacks use [`ddos`](../ddos/) / edge scrubbing; rate-limit is for application-layer abuse.
- Limits are per-shared-store; multi-region deployments need a shared (e.g. Redis-cluster) backend.

## License

Apache-2.0.
