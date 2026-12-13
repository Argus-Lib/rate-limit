package io.argus.ratelimit;

import java.util.HashMap;
import java.util.Map;

/** Default in-process store. Implement {@link Store} for Redis/DB. */
public final class MemoryStore implements Store {
    private final Map<String, String> data = new HashMap<>();

    @Override public String get(String key) { return data.get(key); }

    @Override public void set(String key, String value, Long ttlSec) { data.put(key, value); }

    @Override public long incrBy(String key, long delta, Long ttlSec) {
        long cur = data.containsKey(key) ? Long.parseLong(data.get(key)) : 0;
        long next = cur + delta;
        data.put(key, Long.toString(next));
        return next;
    }
}
