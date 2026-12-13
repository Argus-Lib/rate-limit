# frozen_string_literal: true
# Argus rate-limit — Ruby port (zero deps). Matches spec/vectors.
require "json"

module ArgusRateLimit
  class MemoryStore
    def initialize
      @data = {}
    end
    def get(key)
      @data[key]
    end
    def set(key, value, _ttl = nil)
      @data[key] = value
    end
    def incr_by(key, delta, _ttl = nil)
      n = (@data[key] || "0").to_i + delta
      @data[key] = n.to_s
      n
    end
  end

  Config = Struct.new(:algorithm, :capacity, :refill_per_sec, :limit, :window_ms, keyword_init: true)
  Result = Struct.new(:allowed, :remaining, :limit, :retry_after_ms, keyword_init: true)

  class StoreLimiter
    def initialize(store, config, scope: "rl")
      @store = store
      @config = config
      @scope = scope
    end

    def consume(key, cost: 1, now: nil)
      now ||= (Time.now.to_f * 1000).round
      case @config.algorithm
      when "token-bucket" then token_bucket(key, cost, now)
      when "fixed-window" then fixed_window(key, cost, now)
      else sliding_window(key, cost, now)
      end
    end

    private

    def k(key)
      "#{@scope}:#{key}"
    end

    def token_bucket(key, cost, now)
      c = @config
      key = k("#{key}:bucket")
      raw = @store.get(key)
      if raw
        st = JSON.parse(raw)
        tokens = st["tokens"].to_f
        ts = st["ts"]
      else
        tokens = c.capacity.to_f
        ts = now
      end
      tokens = [c.capacity.to_f, tokens + [0, now - ts].max / 1000.0 * c.refill_per_sec].min
      allowed = false
      retry_ms = 0
      if cost.positive? && tokens >= cost
        tokens -= cost
        allowed = true
      elsif cost.positive?
        retry_ms = ((cost - tokens) / c.refill_per_sec * 1000).ceil
      else
        allowed = tokens >= 1
      end
      ttl = (c.capacity / c.refill_per_sec * 2).ceil + 1
      @store.set(key, JSON.generate("tokens" => tokens, "ts" => now), ttl)
      Result.new(allowed: allowed, remaining: tokens.floor, limit: c.capacity.to_i, retry_after_ms: retry_ms)
    end

    def fixed_window(key, cost, now)
      c = @config
      wid = now / c.window_ms
      key = k("#{key}:window:#{wid}")
      ttl = (c.window_ms / 1000.0).ceil + 1
      if cost.zero?
        count = (@store.get(key) || "0").to_i
        return Result.new(allowed: count < c.limit, remaining: [c.limit - count, 0].max, limit: c.limit, retry_after_ms: 0)
      end
      count = @store.incr_by(key, cost, ttl)
      allowed = count <= c.limit
      retry_ms = allowed ? 0 : (wid + 1) * c.window_ms - now
      Result.new(allowed: allowed, remaining: [c.limit - count, 0].max, limit: c.limit, retry_after_ms: retry_ms)
    end

    def sliding_window(key, cost, now)
      c = @config
      key = k("#{key}:sliding")
      raw = @store.get(key)
      lst = (raw ? JSON.parse(raw) : []).select { |t| t > now - c.window_ms }
      allowed = lst.length + cost <= c.limit
      cost.times { lst << now } if cost.positive? && allowed
      @store.set(key, JSON.generate(lst), (c.window_ms / 1000.0).ceil + 1)
      retry_ms = allowed ? 0 : [((lst.first || now) + c.window_ms - now), 0].max
      Result.new(allowed: allowed, remaining: [c.limit - lst.length, 0].max, limit: c.limit, retry_after_ms: retry_ms)
    end
  end
end
