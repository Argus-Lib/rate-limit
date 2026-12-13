package io.argus.ratelimit;

/** Pluggable storage backend for the limiter. */
public interface Store {
    String get(String key);
    void set(String key, String value, Long ttlSec);
    long incrBy(String key, long delta, Long ttlSec);
}
