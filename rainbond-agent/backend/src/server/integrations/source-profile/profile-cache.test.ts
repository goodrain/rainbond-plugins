import { describe, expect, it } from "vitest";
import { Semaphore, TtlCache } from "./profile-cache.js";

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("TtlCache", () => {
  it("caches a loaded value and does not reload within TTL", async () => {
    const cache = new TtlCache<number>(1000);
    let calls = 0;
    const load = async () => {
      calls++;
      return 42;
    };
    expect(await cache.getOrLoad("k", load)).toBe(42);
    expect(await cache.getOrLoad("k", load)).toBe(42);
    expect(calls).toBe(1);
  });

  it("reloads after TTL expiry (injected clock)", async () => {
    let t = 0;
    const cache = new TtlCache<number>(100, () => t);
    let calls = 0;
    const load = async () => {
      calls++;
      return calls;
    };
    await cache.getOrLoad("k", load); // expireAt = 100
    t = 50;
    await cache.getOrLoad("k", load); // still valid
    expect(calls).toBe(1);
    t = 150;
    await cache.getOrLoad("k", load); // expired → reload
    expect(calls).toBe(2);
  });

  it("dedupes concurrent in-flight loads for the same key", async () => {
    const cache = new TtlCache<number>(1000);
    let calls = 0;
    const load = async () => {
      await delay(10);
      calls++;
      return 7;
    };
    const [a, b] = await Promise.all([
      cache.getOrLoad("k", load),
      cache.getOrLoad("k", load),
    ]);
    expect(a).toBe(7);
    expect(b).toBe(7);
    expect(calls).toBe(1);
  });

  it("does not cache a rejected load (allows retry)", async () => {
    const cache = new TtlCache<number>(1000);
    let calls = 0;
    const load = async () => {
      calls++;
      if (calls === 1) throw new Error("boom");
      return 5;
    };
    await expect(cache.getOrLoad("k", load)).rejects.toThrow("boom");
    expect(await cache.getOrLoad("k", load)).toBe(5);
    expect(calls).toBe(2);
  });
});

describe("Semaphore", () => {
  it("never exceeds the concurrency cap", async () => {
    const sem = new Semaphore(2);
    let active = 0;
    let maxActive = 0;
    const task = () =>
      sem.run(async () => {
        active++;
        maxActive = Math.max(maxActive, active);
        await delay(10);
        active--;
      });
    await Promise.all(Array.from({ length: 6 }, task));
    expect(maxActive).toBeLessThanOrEqual(2);
    expect(active).toBe(0);
  });
});
