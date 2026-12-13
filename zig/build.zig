const std = @import("std");
pub fn build(b: *std.Build) void {
    const target = b.standardTargetOptions(.{});
    const optimize = b.standardOptimizeOption(.{});
    const lib = b.addStaticLibrary(.{ .name = "argus_ratelimit", .root_source_file = b.path("src/limiter.zig"), .target = target, .optimize = optimize });
    b.installArtifact(lib);
    const t = b.addTest(.{ .root_source_file = b.path("src/limiter.zig"), .target = target, .optimize = optimize });
    b.step("test", "Run tests").dependOn(&b.addRunArtifact(t).step);
}
