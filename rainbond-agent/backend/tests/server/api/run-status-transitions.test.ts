// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { createCopilotController } from "../../../src/server/controllers/copilot-controller";
import { createInMemoryRunStore } from "../../../src/server/stores/run-store";

const actor = {
  tenantId: "t_status",
  userId: "u_status",
  username: "alice",
  sourceSystem: "test",
  roles: [],
};

const stubAdapter = {
  getComponentStatus: vi.fn(async ({ name }: { name: string }) => ({
    name,
    status: "running",
    memory: 0,
  })),
  getComponentLogs: vi.fn(async ({ name }: { name: string }) => ({
    name,
    logs: [] as string[],
  })),
  restartComponent: vi.fn(async ({ name }: { name: string }) => ({
    name,
    status: "ok",
  })),
  scaleComponentMemory: vi.fn(
    async ({ name, memory, cpu }: { name: string; memory: number; cpu?: number }) => ({
      name,
      memory,
      cpu,
    })
  ),
};

async function waitForRunStatus(
  runStore: ReturnType<typeof createInMemoryRunStore>,
  runId: string,
  tenantId: string,
  predicate: (status: string) => boolean,
  maxAttempts = 40
): Promise<string | undefined> {
  for (let i = 0; i < maxAttempts; i++) {
    const r = await runStore.getById(runId, tenantId);
    if (r?.status && predicate(r.status)) return r.status;
    await new Promise((res) => setTimeout(res, 30));
  }
  const r = await runStore.getById(runId, tenantId);
  return r?.status;
}

describe("Run status persistence (P0-3 case 5 fix)", () => {
  it("transitions run.status to 'completed' after a successful LLM run", async () => {
    const stubLlm = {
      async chat() {
        return {
          content: "ok",
          finish_reason: "stop",
          tool_calls: undefined,
        } as any;
      },
    };
    const runStore = createInMemoryRunStore();
    const controller = createCopilotController({
      runStore,
      llmClient: stubLlm as any,
      actionAdapter: stubAdapter as any,
    });

    const session = await controller.createSession({ actor, body: {} });
    const sid = session.data.session_id;

    const runRes = await controller.createMessageRun({
      actor,
      params: { sessionId: sid },
      body: { message: "hi", stream: true },
    } as any);
    const runId =
      (runRes as any)?.body?.data?.run_id ?? (runRes as any)?.data?.run_id;
    expect(runId).toBeTruthy();

    const finalStatus = await waitForRunStatus(
      runStore,
      runId,
      actor.tenantId,
      (s) => s === "completed" || s === "failed"
    );
    expect(finalStatus).toBe("completed");
  });

  it("returns 409 when the latest run is still 'pending' (concurrent POST race)", async () => {
    let releaseLlm: () => void = () => undefined;
    const stubLlm = {
      async chat() {
        return new Promise<any>((resolve) => {
          releaseLlm = () =>
            resolve({
              content: "ok",
              finish_reason: "stop",
              tool_calls: undefined,
            });
        });
      },
    };
    const runStore = createInMemoryRunStore();
    const controller = createCopilotController({
      runStore,
      llmClient: stubLlm as any,
      actionAdapter: stubAdapter as any,
    });

    const session = await controller.createSession({ actor, body: {} });
    const sid = session.data.session_id;

    // First request — LLM hangs, run stays pending
    const first = await controller.createMessageRun({
      actor,
      params: { sessionId: sid },
      body: { message: "first", stream: true },
    } as any);
    const firstRunId =
      (first as any)?.body?.data?.run_id ?? (first as any)?.data?.run_id;
    expect(firstRunId).toBeTruthy();

    const r1 = await runStore.getById(firstRunId, actor.tenantId);
    expect(r1?.status).toMatch(/pending|running/);

    // Second request while first hangs — must get 409
    const second = await controller.createMessageRun({
      actor,
      params: { sessionId: sid },
      body: { message: "second", stream: true },
    } as any);

    expect((second as any).status).toBe(409);
    const body = (second as any).body;
    expect(body?.error).toBe("run_in_progress");
    expect(body?.current_run?.run_id).toBe(firstRunId);

    // Release the hanging stub so the test process exits cleanly
    releaseLlm();
  });
});
