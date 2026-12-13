import type { ConsumeOptions, Limiter, RateLimitConfig, RateLimitResult } from "./types.js";

/**
 * Redis-backed limiter for distributed deployments. Uses Lua scripts for
 * atomicity:
 *   - token-bucket: GET/SET with refill math in Lua
 *   - fixed-window: INCR + EXPIRE NX
 *   - sliding-window: ZADD/ZREMRANGEBYSCORE/ZCARD
 *
 * `ioredis` is an optional dependency. All state is namespaced by `prefix`.
 */
// biome-ignore lint/suspicious/noExplicitAny: ioredis client is loaded dynamically
type Redis = any;

const TOKEN_BUCKET_LUA = `
local key = KEYS[1]
local capacity = tonumber(ARGV[1])
local refill = tonumber(ARGV[2])
local now = tonumber(ARGV[3])
local cost = tonumber(ARGV[4])
local ttl = tonumber(ARGV[5])
local data = redis.call('HMGET', key, 'tokens', 'ts')
local tokens = tonumber(data[1])
local ts = tonumber(data[2])
if tokens == nil then tokens = capacity; ts = now end
local elapsed = math.max(0, (now - ts) / 1000)
tokens = math.min(capacity, tokens + elapsed * refill)
local allowed = 0
if tokens >= cost and cost > 0 then tokens = tokens - cost; allowed = 1 end
redis.call('HMSET', key, 'tokens', tokens, 'ts', now)
redis.call('PEXPIRE', key, ttl)
local retry = 0
if allowed == 0 and cost > 0 then retry = math.ceil((cost - tokens) / refill * 1000) end
return { allowed, math.floor(tokens), capacity, retry }
`;

const FIXED_WINDOW_LUA = `
local key = KEYS[1]
local limit = tonumber(ARGV[1])
local windowMs = tonumber(ARGV[2])
local now = tonumber(ARGV[3])
local cost = tonumber(ARGV[4])
local current = redis.call('INCRBY', key, cost)
if current == cost then redis.call('PEXPIRE', key, windowMs) end
local ttl = redis.call('PTTL', key)
local allowed = 0
if current <= limit then allowed = 1 end
local retry = 0
if allowed == 0 then retry = ttl end
return { allowed, math.max(0, limit - current), limit, retry }
`;

const SLIDING_WINDOW_LUA = `
local key = KEYS[1]
local limit = tonumber(ARGV[1])
local windowMs = tonumber(ARGV[2])
local now = tonumber(ARGV[3])
local cost = tonumber(ARGV[4])
local member = ARGV[5]
redis.call('ZREMRANGEBYSCORE', key, 0, now - windowMs)
local count = redis.call('ZCARD', key)
local allowed = 0
if count + cost <= limit and cost > 0 then
  for i = 1, cost do redis.call('ZADD', key, now, member .. ':' .. i) end
  redis.call('PEXPIRE', key, windowMs)
  count = count + cost
  allowed = 1
end
local retry = 0
if allowed == 0 then
  local first = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  if first[2] then retry = math.max(0, tonumber(first[2]) + windowMs - now) end
end
return { allowed, math.max(0, limit - count), limit, retry }
`;

export class RedisLimiter implements Limiter {
  private constructor(
    private client: Redis,
    private config: RateLimitConfig,
    private prefix: string,
  ) {}

  static async create(
    redisUrl: string,
    config: RateLimitConfig,
    prefix = "argus:rl:",
  ): Promise<RedisLimiter> {
    let RedisCtor: new (url: string, opts?: Record<string, unknown>) => unknown;
    try {
      const mod = (await import("ioredis")) as unknown as {
        default: new (url: string, opts?: Record<string, unknown>) => unknown;
      };
      RedisCtor = mod.default;
    } catch {
      throw new Error("RedisLimiter requires `ioredis` to be installed");
    }
    const client = new RedisCtor(redisUrl, { maxRetriesPerRequest: 2 });
    return new RedisLimiter(client, config, prefix);
  }

  async consume(key: string, opts: ConsumeOptions = {}): Promise<RateLimitResult> {
    const now = opts.now ?? Date.now();
    const cost = opts.cost ?? 1;
    const fullKey = this.prefix + key;
    let res: [number, number, number, number];
    switch (this.config.algorithm) {
      case "token-bucket": {
        const ttl = Math.ceil((1000 / this.config.refillPerSec) * this.config.capacity) + 1000;
        res = await this.eval(TOKEN_BUCKET_LUA, [fullKey], [
          this.config.capacity, this.config.refillPerSec, now, cost, ttl,
        ]);
        break;
      }
      case "fixed-window":
        res = await this.eval(FIXED_WINDOW_LUA, [fullKey], [
          this.config.limit, this.config.windowMs, now, cost,
        ]);
        break;
      case "sliding-window":
        res = await this.eval(SLIDING_WINDOW_LUA, [fullKey], [
          this.config.limit, this.config.windowMs, now, cost, `${key}:${now}`,
        ]);
        break;
    }
    return { allowed: res[0] === 1, remaining: res[1], limit: res[2], retryAfterMs: res[3] };
  }

  async peek(key: string, now?: number): Promise<RateLimitResult> {
    return this.consume(key, { cost: 0, now });
  }

  async reset(key: string): Promise<void> {
    await this.client.del(this.prefix + key);
  }

  private async eval(script: string, keys: string[], args: unknown[]): Promise<[number, number, number, number]> {
    return (await this.client.eval(script, keys.length, ...keys, ...args)) as [number, number, number, number];
  }

  async close(): Promise<void> {
    await this.client.quit();
  }
}
