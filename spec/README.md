# Rate-limit specification

The algorithm semantics that every language port MUST match, plus conformance vectors.

## Algorithms

All times are **milliseconds**. All consumers share one state keyed by `(scope, key)`.

### token-bucket
State `{tokens: float, ts: ms}`, initialized `{capacity, now}` on first use.
On `consume(cost, now)`:
1. `elapsed = max(0, now - ts) / 1000`
2. `tokens = min(capacity, tokens + elapsed * refillPerSec)`
3. if `cost > 0 and tokens >= cost`: `tokens -= cost`, `allowed = true`
4. else if `cost > 0`: `allowed = false`, `retryAfterMs = ceil((cost - tokens)/refillPerSec * 1000)`
5. else (`cost == 0`, peek): `allowed = tokens >= 1`
6. persist `{tokens, now}` with TTL `ceil(capacity/refillPerSec * 2) + 1` seconds.
Return `{allowed, remaining: floor(tokens), limit: capacity, retryAfterMs}`.

### fixed-window
`windowId = floor(now / windowMs)`. Key counter at `(scope,key,windowId)` with TTL `ceil(windowMs/1000)+1`s.
- `cost == 0`: peek count.
- else: `count = incrBy(cost)`; `allowed = count <= limit`; `retryAfterMs = (windowId+1)*windowMs - now` when blocked.

### sliding-window
State: sorted list of timestamps within `(now - windowMs, now]`.
1. drop `t <= now - windowMs`
2. `allowed = list.length + cost <= limit`
3. if allowed & cost>0: append `now` × cost
4. persist with TTL `ceil(windowMs/1000)+1`s.
`retryAfterMs = list[0] + windowMs - now` when blocked.

## Conformance vectors

`vectors/ratelimit-v1.json` gives a sequence of `{now, cost}` calls with expected `{allowed, remaining}` per algorithm. A conformant port replays them with a fresh store and matches every result.
