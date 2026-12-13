# frozen_string_literal: true
require "json"
require_relative "argus_ratelimit"

v = JSON.parse(File.read(ARGV[0]))
fails = 0
v["cases"].each do |name, c|
  cfg = ArgusRateLimit::Config.new(
    algorithm: c["config"]["algorithm"], capacity: c["config"]["capacity"] || 0,
    refill_per_sec: c["config"]["refillPerSec"] || 0, limit: c["config"]["limit"] || 0,
    window_ms: c["config"]["windowMs"] || 0,
  )
  lim = ArgusRateLimit::StoreLimiter.new(ArgusRateLimit::MemoryStore.new, cfg)
  c["steps"].each_with_index do |s, i|
    r = lim.consume("k", cost: s["cost"], now: s["now"])
    if r.allowed != s["allowed"] || r.remaining != s["remaining"]
      puts "  FAIL #{name} step #{i}"; fails += 1
    end
  end
  puts "  PASS #{name}" if fails.zero?
end
puts fails.zero? ? "RATE-LIMIT (ruby): all cases passed" : "RATE-LIMIT (ruby): #{fails} failures"
exit(fails.zero? ? 0 : 1)
