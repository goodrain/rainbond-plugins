// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { PersistedEventPublisher } from "../../../src/server/events/persisted-event-publisher";
import type { SseBroker } from "../../../src/server/events/sse-broker";

describe("PersistedEventPublisher sequence allocation", () => {
  it("allocates sequence when caller omits it", async () => {
    const published: unknown[] = [];
    const broker: SseBroker = {
      publish: vi.fn(async (event) => {
        published.push(event);
      }),
      replay: vi.fn(async () => []),
      subscribe: vi.fn(() => () => {}),
    };
    const allocator = {
      next: vi.fn(async () => 42),
    };
    const publisher = new PersistedEventPublisher(
      broker,
      undefined,
      undefined,
      allocator
    );

    const event = await publisher.publish({
      type: "run.status",
      tenantId: "t_1",
      sessionId: "s_1",
      runId: "run_1",
      data: { status: "done" },
    });

    expect(event.sequence).toBe(42);
    expect(allocator.next).toHaveBeenCalledWith("run_1", "t_1");
    expect(published).toHaveLength(1);
  });

  it("keeps explicit sequence for compatibility", async () => {
    const broker: SseBroker = {
      publish: vi.fn(async () => {}),
      replay: vi.fn(async () => []),
      subscribe: vi.fn(() => () => {}),
    };
    const allocator = {
      next: vi.fn(async () => 42),
    };
    const publisher = new PersistedEventPublisher(
      broker,
      undefined,
      undefined,
      allocator
    );

    const event = await publisher.publish({
      type: "run.status",
      tenantId: "t_1",
      sessionId: "s_1",
      runId: "run_1",
      sequence: 7,
      data: { status: "done" },
    });

    expect(event.sequence).toBe(7);
    expect(allocator.next).not.toHaveBeenCalled();
  });
});
