// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PublicCopilotEvent } from "../../../shared/contracts.js";
import { createInMemoryFeishuStore, type FeishuStore } from "../../stores/feishu-store.js";
import { FeishuCardProjector, projectFeishuEventSafely } from "./card-projector.js";
import { vi } from "vitest";

const key = { tenantKey: "tenant-1", openId: "ou_1", chatId: "oc_1" };
const base = {
  tenantId: "shared",
  sessionId: "session-1",
  runId: "run-1",
  timestamp: "2026-07-21T08:00:00.000Z",
};

function event(type: string, sequence: number, data: Record<string, unknown>): PublicCopilotEvent {
  return { ...base, type, sequence, data };
}

describe("FeishuCardProjector", () => {
  let store: FeishuStore;
  let projector: FeishuCardProjector;

  beforeEach(async () => {
    store = createInMemoryFeishuStore();
    await store.createConversation({
      ...key,
      sessionId: base.sessionId,
      activeRunId: base.runId,
      cardSequence: 0,
      lastEventSequence: 0,
      createdAt: base.timestamp,
      updatedAt: base.timestamp,
    });
    projector = new FeishuCardProjector({ store, cardUpdateIntervalMs: 500 });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("ignores web sessions, stale runs, duplicate events and every reasoning event", async () => {
    await projector.project({ ...event("chat.message.delta", 1, { delta: "web" }), sessionId: "web-session" });
    await projector.project({ ...event("chat.message.delta", 1, { delta: "stale" }), runId: "old-run" });
    await projector.project(event("chat.message.reasoning.delta", 1, { delta: "private thought" }));
    await projector.project(event("chat.message.reasoning.completed", 2, { content: "private thought" }));

    expect(await store.getLatestCardOutbox(base.sessionId, base.runId)).toBeNull();
    expect((await store.getConversation(key))?.lastEventSequence).toBe(0);
  });

  it("atomically claims an unassigned Feishu conversation on the early thinking event", async () => {
    const fresh = createInMemoryFeishuStore();
    await fresh.createConversation({
      ...key,
      sessionId: base.sessionId,
      cardSequence: 0,
      lastEventSequence: 0,
      createdAt: base.timestamp,
      updatedAt: base.timestamp,
    });
    const early = new FeishuCardProjector({ store: fresh, cardUpdateIntervalMs: 500 });

    await early.project(event("run.status", 2, { status: "thinking" }));

    expect(await fresh.getConversation(key)).toMatchObject({
      activeRunId: base.runId,
      lastEventSequence: 2,
    });
    expect(await fresh.getLatestCardOutbox(base.sessionId, base.runId)).toMatchObject({
      operation: "create_card",
      payload: { status: "thinking", terminal: false },
    });
  });

  it("accumulates deltas, treats completed content as authoritative and persists a terminal snapshot", async () => {
    await projector.project(event("chat.message.delta", 1, { message_id: "m1", delta: "第一段" }));
    await projector.project(event("chat.message.delta", 2, { message_id: "m1", delta: "第二段" }));
    await projector.project(event("chat.message.completed", 3, { message_id: "m1", content: "权威最终答案" }));
    await projector.project(event("run.status", 4, { status: "done" }));

    const latest = await store.getLatestCardOutbox(base.sessionId, base.runId);
    expect(latest).toMatchObject({ operation: "update_card", sequence: 4 });
    expect(latest?.payload).toMatchObject({
      answer: "权威最终答案",
      terminal: true,
      status: "done",
    });
    expect(String(latest?.payload.content)).toContain("权威最终答案");
    expect((await store.getConversation(key))?.lastEventSequence).toBe(4);
  });

  it("renders compaction progress immediately and preserves it in the terminal card", async () => {
    const batched = new FeishuCardProjector({
      store,
      cardUpdateIntervalMs: 500,
      deferNonTerminal: true,
    });

    await batched.project(event("chat.message.completed", 1, {
      content: "这是最终回答。",
    }));
    await batched.project(event("compaction.started", 2, {
      input_chars: 64_000,
    }));

    let latest = await store.getLatestCardOutbox(base.sessionId, base.runId);
    expect(latest?.payload).toMatchObject({
      status: "compacting",
      compaction: { status: "started", input_chars: 64_000 },
    });
    expect(String(latest?.payload.content)).toContain("正在压缩会话上下文");
    expect(String(latest?.payload.content)).toContain("这是最终回答。");

    await batched.project(event("compaction.completed", 3, {
      output_chars: 8_000,
    }));
    await batched.project(event("run.status", 4, { status: "done" }));

    latest = await store.getLatestCardOutbox(base.sessionId, base.runId);
    expect(latest?.payload).toMatchObject({
      status: "done",
      terminal: true,
      compaction: { status: "completed", output_chars: 8_000 },
    });
    expect(String(latest?.payload.content)).toContain("会话上下文压缩完成");
    expect(String(latest?.payload.content)).toContain("这是最终回答。");
  });

  it("renders compaction failure without turning a successful run into an error", async () => {
    await projector.project(event("chat.message.completed", 1, {
      content: "操作已经完成。",
    }));
    await projector.project(event("compaction.started", 2, {
      input_chars: 64_000,
    }));
    await projector.project(event("compaction.failed", 3, {
      reason: "provider secret must not be rendered",
    }));
    await projector.project(event("run.status", 4, { status: "done" }));

    const latest = await store.getLatestCardOutbox(base.sessionId, base.runId);
    expect(latest?.payload).toMatchObject({
      status: "done",
      terminal: true,
      compaction: { status: "failed" },
    });
    expect(String(latest?.payload.content)).toContain("会话上下文压缩失败");
    expect(String(latest?.payload.content)).toContain("已保留原始上下文");
    expect(String(latest?.payload.content)).not.toContain("provider secret");
  });

  it("removes structured suggested-action blocks from completed Feishu content", async () => {
    await projector.project(event("chat.message.completed", 1, {
      content: [
        "请先确认目标组件。",
        "<RB_SUGGESTED_ACTIONS>",
        JSON.stringify({
          summary: "选择操作",
          actions: [
            { optionKey: "A", label: "查看", description: "查看组件详情" },
          ],
        }),
        "</RB_SUGGESTED_ACTIONS>",
      ].join("\n"),
    }));

    const latest = await store.getLatestCardOutbox(base.sessionId, base.runId);
    expect(latest?.payload.answer).toBe("请先确认目标组件。");
    expect(String(latest?.payload.content)).not.toContain("RB_SUGGESTED_ACTIONS");
    expect(String(latest?.payload.content)).not.toContain("optionKey");
  });

  it("hides a suggested-action block while its tags arrive across streaming deltas", async () => {
    await projector.project(event("chat.message.delta", 1, {
      delta: "正在整理可选操作。\n<RB_SUG",
    }));
    let latest = await store.getLatestCardOutbox(base.sessionId, base.runId);
    expect(latest?.payload.answer).toBe("正在整理可选操作。");
    expect(String(latest?.payload.content)).not.toContain("<RB_SUG");

    await projector.project(event("chat.message.delta", 2, {
      delta: "GESTED_ACTIONS>\n{\"summary\":\"选择操作\"}",
    }));
    latest = await store.getLatestCardOutbox(base.sessionId, base.runId);
    expect(latest?.payload.answer).toBe("正在整理可选操作。");
    expect(String(latest?.payload.content)).not.toContain("summary");

    await projector.project(event("chat.message.delta", 3, {
      delta: "\n</RB_SUGGESTED_ACTIONS>",
    }));
    latest = await store.getLatestCardOutbox(base.sessionId, base.runId);
    expect(latest?.payload.answer).toBe("正在整理可选操作。");
    expect(String(latest?.payload.content)).not.toContain("RB_SUGGESTED_ACTIONS");
  });

  it("keeps an unfinished suggested-action block hidden after projector restart", async () => {
    await projector.project(event("chat.message.delta", 1, {
      delta: "正文\n<RB_SUG",
    }));

    projector = new FeishuCardProjector({ store, cardUpdateIntervalMs: 500 });
    await projector.project(event("chat.message.delta", 2, {
      delta: "GESTED_ACTIONS>{\"summary\":\"内部结构\"}",
    }));

    const latest = await store.getLatestCardOutbox(base.sessionId, base.runId);
    expect(latest?.payload.answer).toBe("正文");
    expect(String(latest?.payload.content)).not.toContain("RB_SUGGESTED_ACTIONS");
    expect(String(latest?.payload.content)).not.toContain("内部结构");
  });

  it("exposes only sanitized structural tool summaries and never raw traces", async () => {
    await projector.project(event("chat.trace", 1, {
      tool_name: "rainbond_query_apps",
      input: { token: "secret-token", query: "private user question" },
      output: { items: [{ name: "app-a" }], kubeconfig: "private-kubeconfig" },
    }));

    const latest = await store.getLatestCardOutbox(base.sessionId, base.runId);
    const rendered = String(latest?.payload.content);
    const persisted = JSON.stringify(latest);
    expect(rendered).toContain("🔧 工具调用");
    expect(rendered).toContain("查询应用列表");
    expect(rendered).not.toContain("rainbond_query_apps");
    expect(rendered).not.toContain("success");
    expect(persisted).not.toContain("secret-token");
    expect(persisted).not.toContain("private user question");
    expect(persisted).not.toContain("private-kubeconfig");
    expect(persisted).not.toContain('"input"');
    expect(persisted).not.toContain('"output"');
  });

  it("updates one tool entry from running to success for the same trace", async () => {
    await projector.project(event("chat.trace", 1, {
      trace_id: "trace-create-1",
      tool_call_id: "call-create-1",
      tool_name: "rainbond_create_component_from_image",
      input: { image: "nginx:latest" },
    }));

    let latest = await store.getLatestCardOutbox(base.sessionId, base.runId);
    expect(latest?.payload.tools).toEqual([
      expect.objectContaining({
        id: "trace-create-1",
        name: "rainbond_create_component_from_image",
        summary: expect.objectContaining({ status: "running" }),
      }),
    ]);

    await projector.project(event("chat.trace", 2, {
      trace_id: "trace-create-1",
      tool_call_id: "call-create-1",
      tool_name: "rainbond_create_component_from_image",
      input: { image: "nginx:latest" },
      output: { isError: false, structuredContent: { service_id: "svc-1" } },
    }));

    latest = await store.getLatestCardOutbox(base.sessionId, base.runId);
    expect(latest?.payload.tools).toEqual([
      expect.objectContaining({
        id: "trace-create-1",
        name: "rainbond_create_component_from_image",
        summary: expect.objectContaining({ status: "success" }),
      }),
    ]);
    expect(
      String(latest?.payload.content).match(/从镜像创建组件/g)
    ).toHaveLength(1);
    expect(String(latest?.payload.content)).not.toContain(": success");
  });

  it("keeps separate entries for distinct calls to the same tool", async () => {
    await projector.project(event("chat.trace", 1, {
      trace_id: "trace-summary-1",
      tool_name: "rainbond_get_component_summary",
      output: { isError: false },
    }));
    await projector.project(event("chat.trace", 2, {
      trace_id: "trace-summary-2",
      tool_name: "rainbond_get_component_summary",
      output: { isError: false },
    }));

    const latest = await store.getLatestCardOutbox(base.sessionId, base.runId);
    expect(latest?.payload.tools).toEqual([
      expect.objectContaining({ id: "trace-summary-1", name: "rainbond_get_component_summary" }),
      expect.objectContaining({ id: "trace-summary-2", name: "rainbond_get_component_summary" }),
    ]);
  });

  it("projects approval metadata for interactive full-card replacement", async () => {
    await projector.project(
      event("approval.requested", 1, {
        approval_id: "ap_1",
        description: "更新组件副本数",
        risk: "medium",
      })
    );
    const pending = await store.getLatestCardOutbox(base.sessionId, base.runId);
    expect(pending?.payload).toMatchObject({
      status: "waiting_approval",
      summary: "Rainbond 助手等待审批",
      replace_card: true,
      approval: { approval_id: "ap_1", risk: "medium" },
    });

    await projector.project(
      event("approval.resolved", 2, {
        approval_id: "ap_1",
        status: "approved",
      })
    );
    const resolved = await store.getLatestCardOutbox(base.sessionId, base.runId);
    expect(resolved?.payload).toMatchObject({
      rotate_card: true,
      replace_card: false,
      approval: null,
      settled_approval: {
        approval_id: "ap_1",
        description: "更新组件副本数",
        risk: "medium",
        status: "approved",
      },
    });
    expect(String(resolved?.payload.settled_card_content)).toContain("审批已通过");
    expect(String(resolved?.payload.settled_card_content)).toContain("更新组件副本数");
  });

  it("persists approval resolution immediately and preserves card rotation through a fast failure", async () => {
    vi.useFakeTimers();
    const batched = new FeishuCardProjector({
      store,
      cardUpdateIntervalMs: 500,
      deferNonTerminal: true,
    });

    await batched.project(event("approval.requested", 1, {
      approval_id: "ap_1",
      description: "修改 Pod 标签",
      risk: "medium",
    }));
    await vi.advanceTimersByTimeAsync(500);
    await batched.project(event("approval.resolved", 2, {
      approval_id: "ap_1",
      status: "approved",
    }));

    expect(await store.getLatestCardOutbox(base.sessionId, base.runId)).toMatchObject({
      payload: { rotate_card: true, status: "running" },
    });

    await batched.project(event("chat.trace", 3, {
      tool_name: "rainbond_kube_patch_resource",
      output: { isError: true },
    }));
    await batched.project(event("run.status", 4, { status: "error" }));

    const failed = await store.getLatestCardOutbox(base.sessionId, base.runId);
    expect(failed?.payload).toMatchObject({
      rotate_card: true,
      terminal: true,
      status: "error",
    });
    expect(String(failed?.payload.content)).toContain("执行失败");
    expect(String(failed?.payload.content)).toContain("修改 Kubernetes 资源");
    expect(String(failed?.payload.content)).not.toContain("rainbond_kube_patch_resource");
    expect(String(failed?.payload.content)).not.toContain(": error");
  });

  it("preserves card rotation when rejection is immediately followed by cancellation", async () => {
    await projector.project(event("approval.requested", 1, {
      approval_id: "ap_1",
      description: "删除组件",
      risk: "high",
    }));
    await projector.project(event("approval.resolved", 2, {
      approval_id: "ap_1",
      status: "rejected",
    }));
    await projector.project(event("run.status", 3, { status: "cancelled" }));

    const cancelled = await store.getLatestCardOutbox(base.sessionId, base.runId);
    expect(cancelled?.payload).toMatchObject({
      rotate_card: true,
      terminal: true,
      status: "cancelled",
    });
    expect(String(cancelled?.payload.content)).toContain("已取消");
    expect(String(cancelled?.payload.settled_card_content)).toContain("已拒绝");
    expect(String(cancelled?.payload.settled_card_content)).toContain("删除组件");
  });

  it("preserves the next approval while rotating the completed approval card", async () => {
    await projector.project(event("approval.requested", 1, {
      approval_id: "ap_1",
      description: "修改第一个组件",
      risk: "medium",
    }));
    await projector.project(event("approval.resolved", 2, {
      approval_id: "ap_1",
      status: "approved",
    }));
    await projector.project(event("approval.requested", 3, {
      approval_id: "ap_2",
      description: "修改第二个组件",
      risk: "high",
    }));

    const nextApproval = await store.getLatestCardOutbox(base.sessionId, base.runId);
    expect(nextApproval?.payload).toMatchObject({
      rotate_card: true,
      replace_card: true,
      status: "waiting_approval",
      terminal: false,
      approval: {
        approval_id: "ap_2",
        risk: "high",
        description: "修改第二个组件",
      },
    });
  });

  it("restores cumulative state from durable outbox and rejects repeated sequences", async () => {
    await projector.project(event("chat.message.delta", 1, { delta: "A" }));
    projector = new FeishuCardProjector({ store, cardUpdateIntervalMs: 500 });
    await projector.project(event("chat.message.delta", 1, { delta: "duplicate" }));
    await projector.project(event("chat.message.delta", 2, { delta: "B" }));

    const latest = await store.getLatestCardOutbox(base.sessionId, base.runId);
    expect(latest?.payload).toMatchObject({ answer: "AB" });
  });

  it("terminal errors supersede pending deltas and cannot be followed by stale content", async () => {
    await projector.project(event("chat.message.delta", 1, { delta: "partial" }));
    await projector.project(event("run.status", 2, { status: "error" }));
    await projector.project(event("chat.message.delta", 1, { delta: "stale" }));

    const latest = await store.getLatestCardOutbox(base.sessionId, base.runId);
    expect(latest?.payload).toMatchObject({ terminal: true, status: "error", answer: "partial" });
    expect(latest?.availableAt).toBe(base.timestamp);
  });

  it("renders an explicit failure when a run ends before producing text", async () => {
    await projector.project(event("run.status", 1, { status: "error" }));

    const latest = await store.getLatestCardOutbox(base.sessionId, base.runId);
    expect(String(latest?.payload.content)).toContain("本次执行失败，请稍后重试");
    expect(String(latest?.payload.content)).not.toContain("未返回文本结果");
  });

  it("contains projector failures without exposing event payloads", async () => {
    const onError = vi.fn();
    await expect(projectFeishuEventSafely(
      { project: vi.fn(async () => { throw new Error("private chat text"); }) },
      event("chat.message.delta", 1, { delta: "private chat text" }),
      onError
    )).resolves.toBeUndefined();
    expect(onError).toHaveBeenCalledOnce();
    expect(JSON.stringify(onError.mock.calls)).not.toContain("private chat text");
  });

  it("coalesces token events into one durable snapshot per interval", async () => {
    vi.useFakeTimers();
    const batched = new FeishuCardProjector({
      store,
      cardUpdateIntervalMs: 500,
      deferNonTerminal: true,
    });

    await batched.project(event("chat.message.delta", 1, { delta: "A" }));
    await batched.project(event("chat.message.delta", 2, { delta: "B" }));
    await batched.project(event("chat.message.delta", 3, { delta: "C" }));
    expect(await store.getLatestCardOutbox(base.sessionId, base.runId)).toBeNull();

    await vi.advanceTimersByTimeAsync(500);
    expect(await store.getLatestCardOutbox(base.sessionId, base.runId)).toMatchObject({
      payload: { answer: "ABC" },
    });
    expect((await store.getConversation(key))?.lastEventSequence).toBe(3);
  });

  it("resumes deferred card projection after a runtime configuration restart", async () => {
    vi.useFakeTimers();
    const batched = new FeishuCardProjector({
      store,
      cardUpdateIntervalMs: 500,
      deferNonTerminal: true,
    });

    batched.stop();
    batched.start();
    await batched.project(event("chat.message.delta", 1, { delta: "A" }));
    await vi.advanceTimersByTimeAsync(500);

    expect(await store.getLatestCardOutbox(base.sessionId, base.runId)).toMatchObject({
      payload: { answer: "A" },
    });
  });

  it("caches non-Feishu session misses instead of querying on every token", async () => {
    const lookup = vi.spyOn(store, "getConversationBySessionId");
    const web = { ...base, sessionId: "web-session", runId: "web-run" };
    await projector.project({ ...web, type: "chat.message.delta", sequence: 1, data: { delta: "A" } });
    await projector.project({ ...web, type: "chat.message.delta", sequence: 2, data: { delta: "B" } });
    await projector.project({ ...web, type: "chat.message.delta", sequence: 3, data: { delta: "C" } });
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it("keeps long diagnostic markdown tables unchanged in a persistent collapsible panel", async () => {
    const table = [
      "| 检查项 | 诊断详情 |",
      "| --- | --- |",
      `| 工作负载 | ${"容器启动失败，正在检查事件和日志。".repeat(35)} |`,
    ].join("\n");

    await projector.project(event("chat.trace", 1, {
      tool_name: "rainbond_get_component_summary",
      output: { status: "success" },
    }));
    await projector.project(event("chat.message.completed", 2, { content: table }));
    await projector.project(event("run.status", 3, { status: "done" }));

    const latest = await store.getLatestCardOutbox(base.sessionId, base.runId);
    expect(latest?.payload).toMatchObject({
      answer: table,
      collapsible: true,
      replace_card: true,
      terminal: true,
    });
    expect(String(latest?.payload.content)).toContain(table);
    expect(String(latest?.payload.content)).toContain("| --- | --- |");
  });

  it("does not use a collapsible panel for long answers without diagnostic tools", async () => {
    await projector.project(event("chat.message.completed", 1, {
      content: "普通说明".repeat(200),
    }));

    expect(await store.getLatestCardOutbox(base.sessionId, base.runId)).toMatchObject({
      payload: { collapsible: false, replace_card: false },
    });
  });

  it("keeps rendered markdown below the CardKit element limit", async () => {
    await projector.project(event("chat.message.completed", 1, {
      content: "x".repeat(40_000),
    }));
    const latest = await store.getLatestCardOutbox(base.sessionId, base.runId);
    expect(String(latest?.payload.content).length).toBeLessThanOrEqual(29_000);
    expect(String(latest?.payload.content)).toContain("内容过长");
  });
});
