// Replays spec/vectors/ratelimit-v1.csv against the C++ limiter.
#include "limiter.hpp"
#include <fstream>
#include <iostream>
#include <map>
#include <sstream>
#include <string>
#include <vector>

static std::vector<std::string> split(const std::string& s, char d) {
    std::vector<std::string> out; std::stringstream ss(s); std::string x;
    while (std::getline(ss, x, d)) out.push_back(x);
    return out;
}

int main(int argc, char** argv) {
    if (argc < 2) { std::cerr << "usage: conformance <ratelimit-v1.csv>\n"; return 2; }
    std::ifstream f(argv[1]);
    std::string line;
    std::getline(f, line); // header
    // group rows by case; one limiter per case
    struct Row { int64_t now, cost, remaining; bool allowed; };
    std::map<std::string, std::vector<Row>> rows;
    std::map<std::string, argus::Config> cfgs;
    while (std::getline(f, line)) {
        auto c = split(line, ',');
        if (c.size() < 10) continue;
        const std::string& name = c[0];
        argus::Config cfg;
        cfg.algorithm = c[1] == "token-bucket" ? argus::Algorithm::TokenBucket
                      : c[1] == "fixed-window" ? argus::Algorithm::FixedWindow
                      : argus::Algorithm::SlidingWindow;
        if (!c[2].empty()) cfg.capacity = std::stod(c[2]);
        if (!c[3].empty()) cfg.refill_per_sec = std::stod(c[3]);
        if (!c[4].empty()) cfg.limit = std::stoll(c[4]);
        if (!c[5].empty()) cfg.window_ms = std::stoll(c[5]);
        cfgs[name] = cfg;
        rows[name].push_back({std::stoll(c[6]), std::stoll(c[7]), std::stoll(c[9]), c[8] == "1"});
    }
    int fails = 0;
    for (auto& [name, steps] : rows) {
        argus::MemoryStore store;
        argus::Limiter limiter(store, cfgs[name]);
        for (size_t i = 0; i < steps.size(); i++) {
            auto r = limiter.consume("k", steps[i].cost, steps[i].now);
            if (r.allowed != steps[i].allowed || r.remaining != steps[i].remaining) {
                std::cout << "  FAIL " << name << " step " << i << "\n"; fails++;
            }
        }
        std::cout << "  PASS " << name << "\n";
    }
    std::cout << (fails == 0 ? "RATE-LIMIT (cpp): all cases passed\n" : "RATE-LIMIT (cpp): failures\n");
    return fails == 0 ? 0 : 1;
}
