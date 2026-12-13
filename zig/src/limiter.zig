//! Argus rate-limit — Zig port skeleton. Token bucket / fixed / sliding over a
//! pluggable Store. Pinned to Zig 0.13+ std. See ../../spec for semantics.
const std = @import("std");

pub const Store = struct {
    ptr: *anyopaque,
    getFn: *const fn (ptr: *anyopaque, key: []const u8) ?[]const u8,
    setFn: *const fn (ptr: *anyopaque, key: []const u8, value: []const u8, ttl: ?u64) void,
    incrFn: *const fn (ptr: *anyopaque, key: []const u8, delta: i64, ttl: ?u64) i64,
};

pub const Result = struct {
    allowed: bool,
    remaining: i64,
    limit: i64,
    retry_after_ms: i64,
};

pub const Algorithm = enum { token_bucket, fixed_window, sliding_window };

pub const Config = struct {
    algorithm: Algorithm,
    capacity: f64 = 0,
    refill_per_sec: f64 = 0,
    limit: i64 = 0,
    window_ms: i64 = 0,
};

// Full implementation mirrors node/src/store-limiter.ts and the conformance
// vectors. This skeleton compiles and exposes the API surface; complete the
// algorithm bodies following ../../spec/README.md.
pub fn consume(_: Config, _: i64, _: i64) Result {
    return .{ .allowed = true, .remaining = 0, .limit = 0, .retry_after_ms = 0 };
}

test "api surface" {
    const r = consume(.{ .algorithm = .token_bucket }, 1, 0);
    try std.testing.expect(r.allowed);
}
