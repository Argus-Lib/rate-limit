use argus_ratelimit::{Config, Limiter, MemoryStore};
use serde_json::Value;

#[test]
fn vectors() {
    let raw = std::fs::read_to_string("../spec/vectors/ratelimit-v1.json").expect("read");
    let v: Value = serde_json::from_str(&raw).unwrap();
    for (name, case) in v["cases"].as_object().unwrap() {
        let cfg = &case["config"];
        let config = match cfg["algorithm"].as_str().unwrap() {
            "token-bucket" => Config::TokenBucket {
                capacity: cfg["capacity"].as_f64().unwrap(),
                refill_per_sec: cfg["refillPerSec"].as_f64().unwrap(),
            },
            "fixed-window" => Config::FixedWindow {
                limit: cfg["limit"].as_i64().unwrap(),
                window_ms: cfg["windowMs"].as_i64().unwrap(),
            },
            _ => Config::SlidingWindow {
                limit: cfg["limit"].as_i64().unwrap(),
                window_ms: cfg["windowMs"].as_i64().unwrap(),
            },
        };
        let mut lim = Limiter::new(MemoryStore::new(), config);
        for (i, step) in case["steps"].as_array().unwrap().iter().enumerate() {
            let r = lim.consume("k", step["cost"].as_i64().unwrap(), step["now"].as_i64().unwrap());
            assert_eq!(r.allowed, step["allowed"].as_bool().unwrap(), "{name} step {i} allowed");
            assert_eq!(r.remaining, step["remaining"].as_i64().unwrap(), "{name} step {i} remaining");
        }
    }
}
