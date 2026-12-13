import { describe, expect, it } from "vitest";
import { createLimiter } from "../src/memory.js";

const T0 = 1_700_000_000_000;

describe("token bucket", () => {
  const cfg = { algorithm: "token-bucket" as const, capacity: 5, refillPerSec: 1 };

  it("allows up to capacity, then blocks", async () => {
    const l = createLimiter(cfg);
    for (let i = 0; i < 5; i++) {
      const r = await l.consume("k", { now: T0 });
      expect(r.allowed).toBe(true);
      expect(r.remaining).toBe(4 - i);
    }
    const blocked = await l.consume("k", { now: T0 });
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterMs).toBeGreaterThan(0);
  });

  it("refills over time", async () => {
    const l = createLimiter(cfg);
    for (let i = 0; i < 5; i++) await l.consume("k", { now: T0 });
    const r = await l.consume("k", { now: T0 + 2000 }); // 2 tokens refilled
    expect(r.allowed).toBe(true);
  });

  it("caps at capacity after long idle", async () => {
    const l = createLimiter(cfg);
    await l.consume("k", { now: T0, cost: 5 });
    const r = await l.peek("k", T0 + 100_000);
    expect(r.remaining).toBe(5); // capped, not overflowed
  });

  it("supports weighted cost", async () => {
    const l = createLimiter(cfg);
    const r = await l.consume("k", { now: T0, cost: 3 });
    expect(r.allowed).toBe(true);
    expect(r.remaining).toBe(2);
    const r2 = await l.consume("k", { now: T0, cost: 3 });
    expect(r2.allowed).toBe(false);
  });
});

describe("fixed window", () => {
  const cfg = { algorithm: "fixed-window" as const, limit: 3, windowMs: 1000 };

  it("allows limit per window, resets next window", async () => {
    const l = createLimiter(cfg);
    for (let i = 0; i < 3; i++) expect((await l.consume("k", { now: T0 })).allowed).toBe(true);
    expect((await l.consume("k", { now: T0 })).allowed).toBe(false);
    expect((await l.consume("k", { now: T0 + 1000 })).allowed).toBe(true);
  });

  it("reports remaining", async () => {
    const l = createLimiter(cfg);
    await l.consume("k", { now: T0 });
    expect((await l.peek("k", T0)).remaining).toBe(2);
  });
});

describe("sliding window", () => {
  const cfg = { algorithm: "sliding-window" as const, limit: 2, windowMs: 1000 };

  it("counts within the moving window", async () => {
    const l = createLimiter(cfg);
    expect((await l.consume("k", { now: T0 })).allowed).toBe(true);
    expect((await l.consume("k", { now: T0 + 100 })).allowed).toBe(true);
    expect((await l.consume("k", { now: T0 + 200 })).allowed).toBe(false);
    // after the first two age out
    expect((await l.consume("k", { now: T0 + 1200 })).allowed).toBe(true);
  });
});

describe("isolation & reset", () => {
  it("keys are independent", async () => {
    const l = createLimiter({ algorithm: "fixed-window", limit: 1, windowMs: 1000 });
    expect((await l.consume("a", { now: T0 })).allowed).toBe(true);
    expect((await l.consume("b", { now: T0 })).allowed).toBe(true);
  });
  it("reset clears state", async () => {
    const l = createLimiter({ algorithm: "fixed-window", limit: 1, windowMs: 1000 });
    await l.consume("a", { now: T0 });
    await l.reset("a");
    expect((await l.consume("a", { now: T0 })).allowed).toBe(true);
  });
});

import { MemoryStore } from "@argus-lib/store";
import { StoreLimiter } from "../src/store-limiter.js";
import { buildLimiter } from "../src/build.js";

describe("StoreLimiter over an injected store (pluggable storage)", () => {
  const cfg = { algorithm: "fixed-window" as const, limit: 2, windowMs: 1000 };

  it("uses whatever KeyValueStore it is given", async () => {
    const store = new MemoryStore();
    const l = new StoreLimiter(store, cfg);
    expect((await l.consume("k", { now: T0 })).allowed).toBe(true);
    expect((await l.consume("k", { now: T0 })).allowed).toBe(true);
    expect((await l.consume("k", { now: T0 })).allowed).toBe(false);
  });

  it("buildLimiter defaults to memory backend", async () => {
    const { limiter, distributed } = await buildLimiter(cfg);
    expect(distributed).toBe(false);
    expect((await limiter.consume("x", { now: T0 })).allowed).toBe(true);
  });

  it("buildLimiter honors an injected store", async () => {
    const store = new MemoryStore();
    const { limiter } = await buildLimiter(cfg, { store });
    expect((await limiter.consume("y", { now: T0 })).allowed).toBe(true);
  });

  it("token-bucket over store", async () => {
    const store = new MemoryStore();
    const l = new StoreLimiter(store, { algorithm: "token-bucket", capacity: 3, refillPerSec: 1 });
    for (let i = 0; i < 3; i++) expect((await l.consume("tb", { now: T0 })).allowed).toBe(true);
    expect((await l.consume("tb", { now: T0 })).allowed).toBe(false);
    expect((await l.consume("tb", { now: T0 + 1100 })).allowed).toBe(true);
  });
});
