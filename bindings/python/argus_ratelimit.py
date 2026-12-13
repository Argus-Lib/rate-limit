"""Argus rate-limit — Python port (zero deps). Matches spec/vectors.

Pluggable storage: implement `Store` (get/set/incr_by) for memory/redis/etc.
A `MemoryStore` default is included.
"""
from __future__ import annotations

import json
import math
import time
from dataclasses import dataclass


class Store:
    def get(self, key: str) -> str | None: ...
    def set(self, key: str, value: str, ttl_sec: int | None = None) -> None: ...
    def incr_by(self, key: str, delta: int, ttl_sec: int | None = None) -> int: ...


class MemoryStore(Store):
    """Default in-process store. Replace with a Redis/DB-backed Store."""

    def __init__(self):
        self._data: dict[str, tuple[str, float]] = {}

    def _expired(self, entry) -> bool:
        return entry[1] != 0 and entry[1] <= time.time() * 1000

    def get(self, key):
        e = self._data.get(key)
        if e is None:
            return None
        if self._expired(e):
            del self._data[key]
            return None
        return e[0]

    def set(self, key, value, ttl_sec=None):
        exp = (time.time() * 1000 + ttl_sec * 1000) if ttl_sec else 0
        self._data[key] = (value, exp)

    def incr_by(self, key, delta, ttl_sec=None):
        raw = self.get(key)
        nxt = (int(raw) if raw is not None else 0) + delta
        e = self._data.get(key)
        exp = e[1] if e else ((time.time() * 1000 + ttl_sec * 1000) if ttl_sec else 0)
        self._data[key] = (str(nxt), exp)
        return nxt


@dataclass
class Result:
    allowed: bool
    remaining: int
    limit: int
    retry_after_ms: int


class StoreLimiter:
    def __init__(self, store: Store, config: dict, scope: str = "rl"):
        self.store = store
        self.config = config
        self.scope = scope

    def _key(self, k: str) -> str:
        return f"{self.scope}:{k}"

    def consume(self, key: str, cost: int = 1, now: int | None = None) -> Result:
        now = now if now is not None else int(time.time() * 1000)
        algo = self.config["algorithm"]
        if algo == "token-bucket":
            return self._token_bucket(key, cost, now)
        if algo == "fixed-window":
            return self._fixed_window(key, cost, now)
        if algo == "sliding-window":
            return self._sliding_window(key, cost, now)
        raise ValueError(f"unknown algorithm {algo}")

    def _token_bucket(self, key, cost, now):
        cap = self.config["capacity"]
        refill = self.config["refillPerSec"]
        k = self._key(f"{key}:bucket")
        raw = self.store.get(k)
        if raw:
            st = json.loads(raw)
            tokens, ts = st["tokens"], st["ts"]
        else:
            tokens, ts = float(cap), now
        tokens = min(cap, tokens + max(0, now - ts) / 1000 * refill)
        allowed, retry = False, 0
        if cost > 0 and tokens >= cost:
            tokens -= cost
            allowed = True
        elif cost > 0:
            retry = math.ceil((cost - tokens) / refill * 1000)
        else:
            allowed = tokens >= 1
        ttl = math.ceil(cap / refill * 2) + 1
        self.store.set(k, json.dumps({"tokens": tokens, "ts": now}), ttl)
        return Result(allowed, int(math.floor(tokens)), cap, retry)

    def _fixed_window(self, key, cost, now):
        limit = self.config["limit"]
        wms = self.config["windowMs"]
        wid = now // wms
        k = self._key(f"{key}:window:{wid}")
        ttl = math.ceil(wms / 1000) + 1
        if cost == 0:
            raw = self.store.get(k)
            count = int(raw) if raw is not None else 0
            return Result(count < limit, max(0, limit - count), limit, 0)
        count = self.store.incr_by(k, cost, ttl)
        allowed = count <= limit
        retry = 0 if allowed else (wid + 1) * wms - now
        return Result(allowed, max(0, limit - count), limit, retry)

    def _sliding_window(self, key, cost, now):
        limit = self.config["limit"]
        wms = self.config["windowMs"]
        k = self._key(f"{key}:sliding")
        raw = self.store.get(k)
        lst = [t for t in (json.loads(raw) if raw else []) if t > now - wms]
        allowed = len(lst) + cost <= limit
        if cost > 0 and allowed:
            lst.extend([now] * cost)
        self.store.set(k, json.dumps(lst), math.ceil(wms / 1000) + 1)
        retry = 0 if allowed else max(0, (lst[0] if lst else now) + wms - now)
        return Result(allowed, max(0, limit - len(lst)), limit, retry)
