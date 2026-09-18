import { describe, expect, it } from "vitest";
import {
  createInMemoryOperationRecordStore,
  createOperationLogRecord,
  createOperationTraceRecord,
} from "./operation-record-store.js";

describe("OperationRecordStore", () => {
  it("lists logs with filters and returns detail traces in sequence order", async () => {
    const store = createInMemoryOperationRecordStore();
    const log = createOperationLogRecord({
      tenantId: "tenant-1",
      operationId: "op-1",
      sessionId: "cs-1",
      runId: "run-1",
      userId: "u-1",
      username: "admin",
      enterpriseId: "eid-1",
      source: "chat",
      operationType: "Kubernetes 查询",
      question: "查看节点",
      targetContext: { region_name: "rainbond" },
      status: "running",
      createdAt: "2026-07-08T01:00:00.000Z",
    });

    await store.createLog(log);
    await store.appendTrace(
      createOperationTraceRecord({
        tenantId: "tenant-1",
        traceId: "trace-2",
        operationId: "op-1",
        runId: "run-1",
        sequence: 2,
        eventType: "tool_call_finished",
        toolName: "rainbond_query_region_nodes",
        inputJson: { region_name: "rainbond" },
        outputSummary: "1 node",
      })
    );
    await store.appendTrace(
      createOperationTraceRecord({
        tenantId: "tenant-1",
        traceId: "trace-1",
        operationId: "op-1",
        runId: "run-1",
        sequence: 1,
        eventType: "run_created",
      })
    );

    const list = await store.listLogs("tenant-1", {
      source: "chat",
      page: 1,
      pageSize: 10,
    });
    expect(list.total).toBe(1);
    expect(list.items[0].operationId).toBe("op-1");
    expect(list.stats.sources.chat).toBe(1);
    expect(list.stats.approvals.total).toBe(0);
    expect(list.approvalSummaries["op-1"]).toEqual({
      total: 0,
      manual: 0,
      auto: 0,
    });

    const detail = await store.getDetail("tenant-1", "op-1");
    expect(detail?.traces.map((trace) => trace.traceId)).toEqual([
      "trace-1",
      "trace-2",
    ]);
  });

  it("imports external audit batches idempotently and isolates only RainSkills rows by enterprise", async () => {
    const store = createInMemoryOperationRecordStore();
    const external = createOperationLogRecord({
      tenantId: "shared", operationId: "rs-op", sessionId: "rs-session", runId: "rs-run",
      userId: "u-1", enterpriseId: "e1", source: "rainskills_cli",
      operationType: "rainbond_create_app", status: "completed",
    });
    const trace = createOperationTraceRecord({
      tenantId: "shared", traceId: "rs-trace", operationId: "rs-op", runId: "rs-run",
      sequence: 1, eventType: "skill_selected", skillId: "rainbond-fullstack-bootstrap",
      externalEventId: "event-1",
    });
    const batch = {
      tenantId: "shared", enterpriseId: "e1", source: "rainskills_cli" as const,
      logs: [external], traces: [trace], nextCursor: 2,
    };
    await store.importExternalAuditBatch(batch);
    await store.importExternalAuditBatch(batch);
    expect(await store.getExternalAuditCursor("shared", "e1")).toBe(2);
    await store.importExternalAuditBatch({ ...batch, nextCursor: 1 });
    expect(await store.getExternalAuditCursor("shared", "e1")).toBe(2);
    expect((await store.getDetail("shared", "rs-op"))?.traces).toHaveLength(1);

    await store.createLog(createOperationLogRecord({
      tenantId: "shared", operationId: "chat-op", sessionId: "chat-session", runId: "chat-run",
      userId: "u-2", enterpriseId: "e2", source: "chat", operationType: "chat", status: "completed",
    }));
    const list = await store.listLogs("shared", { externalEnterpriseId: "e2", pageSize: 100 });
    expect(list.items.map((item) => item.operationId)).toEqual(["chat-op"]);
  });
});
