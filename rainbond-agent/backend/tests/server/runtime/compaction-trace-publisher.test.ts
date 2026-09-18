// F11 — createTracePublisher historically published every trace event with
// `sequence: 0`. eventStore PK is (tenantId, runId, sequence), so the second
// trace event on the same run (e.g. compaction.completed after
// compaction.started) collided and was silently dropped. Each trace publish
// must allocate a unique sequence per (tenant, run) so the persisted-event
// store and the SSE broker can deliver them all.
import { describe, expect, it } from "vitest";
import {
  TRACE_SEQUENCE_BASE,
  createTracePublisher,
} from "../../../src/server/runtime/compaction.js";

interface FakeEventInput {
  type: string;
  tenantId: string;
  sessionId: string;
  runId: string;
  sequence: number;
  data: Record<string, unknown>;
}

function fakePublisher() {
  const calls: FakeEventInput[] = [];
  return {
    calls,
    async publish(input: FakeEventInput) {
      calls.push(input);
      return input as any;
    },
  };
}

describe("createTracePublisher (F11) — sequence collision regression", () => {
  it("assigns a unique sequence to each trace event on the same run", async () => {
    const pub = fakePublisher();
    const trace = createTracePublisher(pub as any, async () => "run_x");

    await trace!({
      tenantId: "t",
      sessionId: "s",
      type: "compaction.started",
      data: {},
    });
    await trace!({
      tenantId: "t",
      sessionId: "s",
      type: "compaction.completed",
      data: { count: 1 },
    });

    expect(pub.calls.length).toBe(2);
    expect(pub.calls[0].sequence).not.toBe(
      pub.calls[1].sequence
    );
  });

  it("keeps the trace sequence space disjoint from run.status sequences (1, 2, 3, ...) so the broker doesn't collide on PK", async () => {
    const pub = fakePublisher();
    const trace = createTracePublisher(pub as any, async () => "run_x");

    await trace!({
      tenantId: "t",
      sessionId: "s",
      type: "compaction.started",
      data: {},
    });

    // Trace events live in a high band so they cannot collide with the
    // executor's monotonically increasing run.status / chat.message
    // sequences (1, 2, 3, ...). The publicCopilotEventSchema requires
    // nonneg int sequences, so we cannot use negative space.
    expect(pub.calls[0].sequence).toBeGreaterThanOrEqual(TRACE_SEQUENCE_BASE);
  });

  it("issues independent counters per run so two concurrent runs in the same publisher don't share state", async () => {
    const pub = fakePublisher();
    const trace = createTracePublisher(pub as any, async (sessionId) =>
      sessionId === "s_a" ? "run_a" : "run_b"
    );

    await trace!({
      tenantId: "t",
      sessionId: "s_a",
      type: "compaction.started",
      data: {},
    });
    await trace!({
      tenantId: "t",
      sessionId: "s_b",
      type: "compaction.started",
      data: {},
    });
    await trace!({
      tenantId: "t",
      sessionId: "s_a",
      type: "compaction.completed",
      data: {},
    });

    const aSeqs = pub.calls
      .filter((c) => c.runId === "run_a")
      .map((c) => c.sequence);
    const bSeqs = pub.calls
      .filter((c) => c.runId === "run_b")
      .map((c) => c.sequence);

    expect(new Set(aSeqs).size).toBe(aSeqs.length);
    expect(new Set(bSeqs).size).toBe(bSeqs.length);
  });

  it("uses the shared run sequence allocator when one is provided", async () => {
    const pub = fakePublisher();
    let next = 41;
    const trace = createTracePublisher(
      pub as any,
      async () => "run_x",
      async () => next++
    );

    await trace!({
      tenantId: "t",
      sessionId: "s",
      type: "compaction.started",
      data: {},
    });
    await trace!({
      tenantId: "t",
      sessionId: "s",
      type: "compaction.completed",
      data: {},
    });

    expect(pub.calls.map((call) => call.sequence)).toEqual([41, 42]);
  });
});
