#include "limiter.hpp"
#include <cmath>
#include <sstream>

namespace argus {

std::optional<std::string> MemoryStore::get(const std::string& key) {
    auto it = data_.find(key);
    if (it == data_.end()) return std::nullopt;
    return it->second;
}
void MemoryStore::set(const std::string& key, const std::string& value, std::optional<int64_t>) {
    data_[key] = value;
}
int64_t MemoryStore::incr_by(const std::string& key, int64_t delta, std::optional<int64_t>) {
    int64_t cur = 0;
    auto it = data_.find(key);
    if (it != data_.end()) cur = std::stoll(it->second);
    cur += delta;
    data_[key] = std::to_string(cur);
    return cur;
}

Limiter::Limiter(Store& store, Config config, std::string scope)
    : store_(store), config_(config), scope_(std::move(scope)) {}

std::string Limiter::key_(const std::string& k) const { return scope_ + ":" + k; }

static std::string fmt_double(double d) {
    std::ostringstream os; os.precision(17); os << d; return os.str();
}

Result Limiter::consume(const std::string& key, int64_t cost, int64_t now) {
    if (config_.algorithm == Algorithm::TokenBucket) {
        const std::string k = key_(key + ":bucket");
        double tokens = config_.capacity;
        int64_t ts = now;
        auto raw = store_.get(k);
        if (raw) {
            // stored as "tokens|ts"
            auto bar = raw->find('|');
            tokens = std::stod(raw->substr(0, bar));
            ts = std::stoll(raw->substr(bar + 1));
        }
        double elapsed = std::max(0.0, double(now - ts) / 1000.0);
        tokens = std::min(config_.capacity, tokens + elapsed * config_.refill_per_sec);
        bool allowed = false; int64_t retry = 0;
        if (cost > 0 && tokens >= double(cost)) { tokens -= double(cost); allowed = true; }
        else if (cost > 0) { retry = int64_t(std::ceil((double(cost) - tokens) / config_.refill_per_sec * 1000.0)); }
        else { allowed = tokens >= 1.0; }
        store_.set(k, fmt_double(tokens) + "|" + std::to_string(now), std::nullopt);
        return {allowed, int64_t(std::floor(tokens)), int64_t(config_.capacity), retry};
    }
    if (config_.algorithm == Algorithm::FixedWindow) {
        int64_t wid = now / config_.window_ms;
        const std::string k = key_(key + ":window:" + std::to_string(wid));
        if (cost == 0) {
            int64_t count = 0; auto raw = store_.get(k); if (raw) count = std::stoll(*raw);
            return {count < config_.limit, std::max<int64_t>(0, config_.limit - count), config_.limit, 0};
        }
        int64_t count = store_.incr_by(k, cost, std::nullopt);
        bool allowed = count <= config_.limit;
        int64_t retry = allowed ? 0 : (wid + 1) * config_.window_ms - now;
        return {allowed, std::max<int64_t>(0, config_.limit - count), config_.limit, retry};
    }
    // sliding window: stored as "t1,t2,..."
    const std::string k = key_(key + ":sliding");
    std::vector<int64_t> list;
    if (auto raw = store_.get(k)) {
        std::stringstream ss(*raw); std::string item;
        while (std::getline(ss, item, ',')) { if (!item.empty()) list.push_back(std::stoll(item)); }
    }
    std::vector<int64_t> kept;
    for (auto t : list) if (t > now - config_.window_ms) kept.push_back(t);
    list = kept;
    bool allowed = int64_t(list.size()) + cost <= config_.limit;
    if (cost > 0 && allowed) for (int64_t i = 0; i < cost; i++) list.push_back(now);
    std::string serialized;
    for (size_t i = 0; i < list.size(); i++) { if (i) serialized += ","; serialized += std::to_string(list[i]); }
    store_.set(k, serialized, std::nullopt);
    int64_t retry = allowed ? 0 : (list.empty() ? now : list.front()) + config_.window_ms - now;
    return {allowed, std::max<int64_t>(0, config_.limit - int64_t(list.size())), config_.limit, retry};
}

}  // namespace argus
