// @vitest-environment node
import { beforeEach, describe, expect, it } from "vitest";
import {
  RunAbortRegistry,
  __resetRunAbortRegistryForTests,
  getRunAbortRegistry,
  initRunAbortRegistry,
} from "../../../src/server/runtime/run-abort-registry";
import { createInMemoryRunStore } from "../../../src/server/stores/run-store";

function makeRun(runId: string, tenantId: string) {
  return {
    runId,
    tenantId,
    sessionId: "cs_1",
    messageText: "hi",
    status: "running" as const,
    startedAt: new Date().toISOString(),
  };
}

describe("RunAbortRegistry", () => {
  beforeEach(() => {
    __resetRunAbortRegistryForTests();
  });

  it("register returns a fresh AbortController per run", () => {
    const registry = new RunAbortRegistry(createInMemoryRunStore());
    const a = registry.register("r1", "t1");
    const b = registry.register("r2", "t1");
    expect(a).not.toBe(b);
    expect(a.signal.aborted).toBe(false);
  });

  it("requestAbort triggers the local controller and persists cancel_requested", async () => {
    const store = createInMemoryRunStore();
    await store.create(makeRun("r1", "t1"));
    const registry = new RunAbortRegistry(store);
    const ac = registry.register("r1", "t1");
    expect(ac.signal.aborted).toBe(false);
    await registry.requestAbort("r1", "t1");
    expect(ac.signal.aborted).toBe(true);
    expect(await store.getCancelRequested("r1", "t1")).toBe(true);
  });

  it("checkAborted db fallback aborts the local controller transparently", async () => {
    const store = createInMemoryRunStore();
    await store.create(makeRun("r1", "t1"));
    const registry = new RunAbortRegistry(store);
    const ac = registry.register("r1", "t1");
    // Simulate cross-process signal: db gets set without local triggering.
    await store.setCancelRequested("r1", "t1", true);
    expect(ac.signal.aborted).toBe(false);
    const aborted = await registry.checkAborted("r1", "t1");
    expect(aborted).toBe(true);
    // After checkAborted, the local controller should be aborted too.
    expect(ac.signal.aborted).toBe(true);
  });

  it("checkAborted returns false when nothing is aborted", async () => {
    const store = createInMemoryRunStore();
    await store.create(makeRun("r1", "t1"));
    const registry = new RunAbortRegistry(store);
    registry.register("r1", "t1");
    const aborted = await registry.checkAborted("r1", "t1");
    expect(aborted).toBe(false);
  });

  it("repeated requestAbort is idempotent", async () => {
    const store = createInMemoryRunStore();
    await store.create(makeRun("r1", "t1"));
    const registry = new RunAbortRegistry(store);
    const ac = registry.register("r1", "t1");
    await registry.requestAbort("r1", "t1");
    await registry.requestAbort("r1", "t1");
    expect(ac.signal.aborted).toBe(true);
  });

  it("requestAbort against unknown run returns false but does not throw", async () => {
    const store = createInMemoryRunStore();
    const registry = new RunAbortRegistry(store);
    const persisted = await registry.requestAbort("missing", "t1");
    expect(persisted).toBe(false);
  });

  it("unregister releases the local controller without aborting", () => {
    const registry = new RunAbortRegistry(createInMemoryRunStore());
    const ac = registry.register("r1", "t1");
    registry.unregister("r1", "t1");
    expect(ac.signal.aborted).toBe(false);
    expect(registry.getLocalController("r1", "t1")).toBeUndefined();
  });

  it("singleton getter throws before init and returns same instance after", () => {
    expect(() => getRunAbortRegistry()).toThrow();
    const r = initRunAbortRegistry(createInMemoryRunStore());
    expect(getRunAbortRegistry()).toBe(r);
  });
});
