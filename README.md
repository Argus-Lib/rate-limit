# rate-limit — distributed rate limiting

> Part of the [Argus](https://github.com/Argus-Lib) security family.

Three algorithms — **token bucket**, **fixed window**, **sliding window** — over a
**pluggable store**. Every language lives in its own directory and passes the same
[`spec/vectors`](spec/vectors).

## Layout

```
rate-limit/
├── spec/            # language-neutral semantics + conformance vectors (JSON + CSV)
├── node/            # Node/TypeScript reference (13 tests, Express/Fastify middleware)
├── python/          # zero-dependency port
├── go/              # zero-dependency port
├── rust/            # serde port
├── php/             # zero-dependency port
├── ruby/            # zero-dependency port
├── cpp/             # OpenSSL-free, CMake port
├── java/            # skeleton (JDK17 + Jackson)
└── zig/             # skeleton
```

## Storage is configurable, with defaults

Algorithm logic runs over any `KeyValueStore` (`@argus/store`):

| You provide | Backend |
|---|---|
| `{ store }` | your own `KeyValueStore` |
| `{ backend: "redis", redisUrl }` | distributed Redis |
| `{ backend: "memory" }` (default) | in-process |
| a custom backend via `registerBackend` | Postgres/DynamoDB/… |

Each language port defines its own `Store` interface + `MemoryStore` default; swap
for Redis/DB by implementing the interface.

## Node quick start

```ts
import { buildLimiter, argusRateLimit } from "@argus/rate-limit";

const { limiter } = await buildLimiter(
  { algorithm: "token-bucket", capacity: 60, refillPerSec: 1 },
  { redisUrl: process.env.REDIS_URL },        // omit => in-memory
);
app.use(argusRateLimit({ algorithm: "token-bucket", capacity: 60, refillPerSec: 1, limiter }));
```

## Conformance (all languages)

```bash
make conformance      # runs every installed port against the shared vectors
make gen-vectors      # regenerate vectors from the Node reference
```

Verified ports: **Node · Python · Go · Rust · PHP · Ruby · C++**. Java/Zig build
with their toolchains. Each port: `{ allowed, remaining, limit, retryAfterMs }` must
match `spec/vectors/ratelimit-v1.json`.

## License

Apache-2.0.
