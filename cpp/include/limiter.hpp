#pragma once
#include <cstdint>
#include <map>
#include <optional>
#include <string>
#include <vector>

namespace argus {

struct Result {
    bool allowed;
    int64_t remaining;
    int64_t limit;
    int64_t retry_after_ms;
};

// Pluggable storage backend.
class Store {
public:
    virtual ~Store() = default;
    virtual std::optional<std::string> get(const std::string& key) = 0;
    virtual void set(const std::string& key, const std::string& value, std::optional<int64_t> ttl_sec) = 0;
    virtual int64_t incr_by(const std::string& key, int64_t delta, std::optional<int64_t> ttl_sec) = 0;
};

// Default in-process store.
class MemoryStore : public Store {
public:
    std::optional<std::string> get(const std::string& key) override;
    void set(const std::string& key, const std::string& value, std::optional<int64_t> ttl_sec) override;
    int64_t incr_by(const std::string& key, int64_t delta, std::optional<int64_t> ttl_sec) override;
private:
    std::map<std::string, std::string> data_;
};

enum class Algorithm { TokenBucket, FixedWindow, SlidingWindow };

struct Config {
    Algorithm algorithm;
    double capacity = 0;
    double refill_per_sec = 0;
    int64_t limit = 0;
    int64_t window_ms = 0;
};

class Limiter {
public:
    Limiter(Store& store, Config config, std::string scope = "rl");
    Result consume(const std::string& key, int64_t cost, int64_t now);
private:
    std::string key_(const std::string& k) const;
    Store& store_;
    Config config_;
    std::string scope_;
};

}  // namespace argus
