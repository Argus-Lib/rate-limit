package io.argus.ratelimit;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/** Token bucket / fixed / sliding window over a pluggable {@link Store}. */
public final class Limiter {
    public enum Algorithm { TOKEN_BUCKET, FIXED_WINDOW, SLIDING_WINDOW }

    public record Result(boolean allowed, long remaining, long limit, long retryAfterMs) {}

    public static final class Config {
        public Algorithm algorithm;
        public double capacity, refillPerSec;
        public long limit, windowMs;
    }

    private static final ObjectMapper JSON = new ObjectMapper();
    private final Store store;
    private final Config config;
    private final String scope;

    public Limiter(Store store, Config config) { this(store, config, "rl"); }
    public Limiter(Store store, Config config, String scope) {
        this.store = store; this.config = config; this.scope = scope;
    }

    private String key(String k) { return scope + ":" + k; }

    public Result consume(String key, long cost, long now) {
        switch (config.algorithm) {
            case TOKEN_BUCKET: return tokenBucket(key, cost, now);
            case FIXED_WINDOW: return fixedWindow(key, cost, now);
            default: return slidingWindow(key, cost, now);
        }
    }

    @SuppressWarnings("unchecked")
    private Result tokenBucket(String key, long cost, long now) {
        String k = key(key + ":bucket");
        double tokens = config.capacity;
        long ts = now;
        String raw = store.get(k);
        if (raw != null) {
            try {
                Map<String, Object> st = JSON.readValue(raw, Map.class);
                tokens = ((Number) st.get("tokens")).doubleValue();
                ts = ((Number) st.get("ts")).longValue();
            } catch (Exception ignored) { }
        }
        tokens = Math.min(config.capacity, tokens + Math.max(0, now - ts) / 1000.0 * config.refillPerSec);
        boolean allowed = false; long retry = 0;
        if (cost > 0 && tokens >= cost) { tokens -= cost; allowed = true; }
        else if (cost > 0) { retry = (long) Math.ceil((cost - tokens) / config.refillPerSec * 1000); }
        else { allowed = tokens >= 1; }
        try { store.set(k, JSON.writeValueAsString(Map.of("tokens", tokens, "ts", now)), null); } catch (Exception ignored) { }
        return new Result(allowed, (long) Math.floor(tokens), (long) config.capacity, retry);
    }

    private Result fixedWindow(String key, long cost, long now) {
        long wid = now / config.windowMs;
        String k = key(key + ":window:" + wid);
        if (cost == 0) {
            String raw = store.get(k);
            long count = raw == null ? 0 : Long.parseLong(raw);
            return new Result(count < config.limit, Math.max(0, config.limit - count), config.limit, 0);
        }
        long count = store.incrBy(k, cost, null);
        boolean allowed = count <= config.limit;
        long retry = allowed ? 0 : (wid + 1) * config.windowMs - now;
        return new Result(allowed, Math.max(0, config.limit - count), config.limit, retry);
    }

    @SuppressWarnings("unchecked")
    private Result slidingWindow(String key, long cost, long now) {
        String k = key(key + ":sliding");
        List<Long> list = new ArrayList<>();
        String raw = store.get(k);
        if (raw != null) {
            try { for (Object o : JSON.readValue(raw, List.class)) list.add(((Number) o).longValue()); }
            catch (Exception ignored) { }
        }
        list.removeIf(t -> t <= now - config.windowMs);
        boolean allowed = list.size() + cost <= config.limit;
        if (cost > 0 && allowed) for (int i = 0; i < cost; i++) list.add(now);
        try { store.set(k, JSON.writeValueAsString(list), null); } catch (Exception ignored) { }
        long retry = allowed ? 0 : Math.max(0, (list.isEmpty() ? now : list.get(0)) + config.windowMs - now);
        return new Result(allowed, Math.max(0, config.limit - list.size()), config.limit, retry);
    }
}
