//! Argus rate limiting over a pluggable Store. Matches spec/vectors.
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// Pluggable storage backend. Implement for Redis/DB; `MemoryStore` is the default.
pub trait Store {
    fn get(&self, key: &str) -> Option<String>;
    fn set(&mut self, key: &str, value: String, ttl_sec: Option<u64>);
    fn incr_by(&mut self, key: &str, delta: i64, ttl_sec: Option<u64>) -> i64;
}

/// Default in-process store.
#[derive(Default)]
pub struct MemoryStore {
    data: HashMap<String, String>,
}

impl MemoryStore {
    pub fn new() -> Self {
        Self::default()
    }
}

impl Store for MemoryStore {
    fn get(&self, key: &str) -> Option<String> {
        self.data.get(key).cloned()
    }
    fn set(&mut self, key: &str, value: String, _ttl: Option<u64>) {
        self.data.insert(key.to_string(), value);
    }
    fn incr_by(&mut self, key: &str, delta: i64, _ttl: Option<u64>) -> i64 {
        let cur = self.data.get(key).and_then(|v| v.parse::<i64>().ok()).unwrap_or(0);
        let next = cur + delta;
        self.data.insert(key.to_string(), next.to_string());
        next
    }
}

#[derive(Clone, Debug)]
pub enum Config {
    TokenBucket { capacity: f64, refill_per_sec: f64 },
    FixedWindow { limit: i64, window_ms: i64 },
    SlidingWindow { limit: i64, window_ms: i64 },
}

#[derive(Debug, Clone, PartialEq)]
pub struct Result {
    pub allowed: bool,
    pub remaining: i64,
    pub limit: i64,
    pub retry_after_ms: i64,
}

pub struct Limiter<S: Store> {
    store: S,
    config: Config,
    scope: String,
}

#[derive(Serialize, Deserialize)]
struct Bucket {
    tokens: f64,
    ts: i64,
}

impl<S: Store> Limiter<S> {
    pub fn new(store: S, config: Config) -> Self {
        Self { store, config, scope: "rl".into() }
    }

    fn key(&self, k: &str) -> String {
        format!("{}:{}", self.scope, k)
    }

    pub fn consume(&mut self, key: &str, cost: i64, now: i64) -> Result {
        match self.config {
            Config::TokenBucket { capacity, refill_per_sec } => self.token_bucket(key, cost, now, capacity, refill_per_sec),
            Config::FixedWindow { limit, window_ms } => self.fixed_window(key, cost, now, limit, window_ms),
            Config::SlidingWindow { limit, window_ms } => self.sliding_window(key, cost, now, limit, window_ms),
        }
    }

    fn token_bucket(&mut self, key: &str, cost: i64, now: i64, capacity: f64, refill: f64) -> Result {
        let k = self.key(&format!("{key}:bucket"));
        let (mut tokens, ts) = match self.store.get(&k).and_then(|s| serde_json::from_str::<Bucket>(&s).ok()) {
            Some(b) => (b.tokens, b.ts),
            None => (capacity, now),
        };
        let elapsed = ((now - ts) as f64 / 1000.0).max(0.0);
        tokens = (tokens + elapsed * refill).min(capacity);
        let mut allowed = false;
        let mut retry = 0i64;
        if cost > 0 && tokens >= cost as f64 {
            tokens -= cost as f64;
            allowed = true;
        } else if cost > 0 {
            retry = (((cost as f64 - tokens) / refill) * 1000.0).ceil() as i64;
        } else {
            allowed = tokens >= 1.0;
        }
        let ttl = (capacity / refill * 2.0).ceil() as u64 + 1;
        let body = serde_json::to_string(&Bucket { tokens, ts: now }).unwrap();
        self.store.set(&k, body, Some(ttl));
        Result { allowed, remaining: tokens.floor() as i64, limit: capacity as i64, retry_after_ms: retry }
    }

    fn fixed_window(&mut self, key: &str, cost: i64, now: i64, limit: i64, wms: i64) -> Result {
        let wid = now / wms;
        let k = self.key(&format!("{key}:window:{wid}"));
        let ttl = (wms as f64 / 1000.0).ceil() as u64 + 1;
        if cost == 0 {
            let count = self.store.get(&k).and_then(|v| v.parse::<i64>().ok()).unwrap_or(0);
            return Result { allowed: count < limit, remaining: (limit - count).max(0), limit, retry_after_ms: 0 };
        }
        let count = self.store.incr_by(&k, cost, Some(ttl));
        let allowed = count <= limit;
        let retry = if allowed { 0 } else { (wid + 1) * wms - now };
        Result { allowed, remaining: (limit - count).max(0), limit, retry_after_ms: retry }
    }

    fn sliding_window(&mut self, key: &str, cost: i64, now: i64, limit: i64, wms: i64) -> Result {
        let k = self.key(&format!("{key}:sliding"));
        let mut list: Vec<i64> = self.store.get(&k).and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
        list.retain(|&t| t > now - wms);
        let allowed = list.len() as i64 + cost <= limit;
        if cost > 0 && allowed {
            for _ in 0..cost {
                list.push(now);
            }
        }
        let ttl = (wms as f64 / 1000.0).ceil() as u64 + 1;
        self.store.set(&k, serde_json::to_string(&list).unwrap(), Some(ttl));
        let retry = if allowed { 0 } else { list.first().copied().unwrap_or(now) + wms - now };
        Result { allowed, remaining: (limit - list.len() as i64).max(0), limit, retry_after_ms: retry }
    }
}
