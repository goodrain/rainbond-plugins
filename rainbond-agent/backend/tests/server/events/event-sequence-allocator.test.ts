// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { BlockEventSequenceAllocator } from "../../../src/server/events/event-sequence-allocator";
import type { EventStore } from "../../../src/server/stores/event-store";

function createStore(): EventStore & {
  reserveSpy: ReturnType<typeof vi.fn>;
} {
  const lastByRun = new Map<string, number>();
  const reserveSpy = vi.fn(
    async (runId: string, tenantId: string, count: number) => {
      const key = `${tenantId}:${runId}`;
      const previous = lastByRun.get(key) ?? 0;
      const end = previous + count;
      lastByRun.set(key, end);
      return { start: previous + 1, end };
    }
  );

  return {
    reserveSpy,
    append: vi.fn(),
    listByRun: vi.fn(async () => []),
    deleteBySession: vi.fn(async () => 0),
    reserveSequences: reserveSpy,
  };
}

describe("BlockEventSequenceAllocator", () => {
  it("serves a block from one store reservation", async () => {
    const store = createStore();
    const allocator = new BlockEventSequenceAllocator(store, { blockSize: 4 });

    await expect(allocator.next("run_1", "t_1")).resolves.toBe(1);
    await expect(allocator.next("run_1", "t_1")).resolves.toBe(2);
    await expect(allocator.next("run_1", "t_1")).resolves.toBe(3);
    await expect(allocator.next("run_1", "t_1")).resolves.toBe(4);

    expect(store.reserveSpy).toHaveBeenCalledTimes(1);
    expect(store.reserveSpy).toHaveBeenCalledWith("run_1", "t_1", 4);
  });

  it("serializes concurrent cold starts for the same run", async () => {
    const store = createStore();
    const allocator = new BlockEventSequenceAllocator(store, { blockSize: 8 });

    const sequences = await Promise.all(
      Array.from({ length: 8 }, () => allocator.next("run_1", "t_1"))
    );

    expect(sequences.sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(store.reserveSpy).toHaveBeenCalledTimes(1);
  });

  it("reserves another block after the current block is exhausted", async () => {
    const store = createStore();
    const allocator = new BlockEventSequenceAllocator(store, { blockSize: 2 });

    await expect(allocator.next("run_1", "t_1")).resolves.toBe(1);
    await expect(allocator.next("run_1", "t_1")).resolves.toBe(2);
    await expect(allocator.next("run_1", "t_1")).resolves.toBe(3);

    expect(store.reserveSpy).toHaveBeenCalledTimes(2);
  });
});
