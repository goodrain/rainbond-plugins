// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { createCopilotController } from "../../../src/server/controllers/copilot-controller";
import { createInMemoryScheduledTaskStore } from "../../../src/server/stores/scheduled-task-store";

const actor = {
  tenantId: "default",
  userId: "admin-1",
  username: "admin",
  sourceSystem: "rainbond-ui",
  roles: ["enterprise_admin"],
  enterpriseId: "ent-scheduled",
};

const manualAssertion = {
  assertion_id: "manual-component-status",
  subject: "component",
  field: "component.status",
  metric_key: "component.status",
  quantifier: "single",
  operator: "in",
  expected: ["running", "ready", "healthy"],
  severity: "high",
  confidence: "high",
  description: "组件应处于运行状态",
};

function controllerWithStore(options: {
  llmContent?: unknown;
  notificationReadiness?: {
    notification_ready: boolean;
    notification_reason: string | null;
    group?: {
      policyId: string;
      chatId: string;
      status: "pending" | "active" | "disabled" | "revoked";
    };
  };
} = {}) {
  const scheduledTaskStore = createInMemoryScheduledTaskStore();
  const chat = vi.fn(async () => ({
    content: JSON.stringify(options.llmContent ?? { assertions: [] }),
    finish_reason: "stop" as const,
  }));
  const controller = createCopilotController({
    scheduledTaskStore,
    llmClient: { chat } as any,
    scheduledTaskNotificationReadiness: options.notificationReadiness
      ? vi.fn(async () => options.notificationReadiness!)
      : undefined,
  });
  return { controller, scheduledTaskStore, chat };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function llmAssertionContent(field = "component.status") {
  return {
    content: JSON.stringify({
      assertions: [
        {
          field,
          ...(field === "pod.phase" ? { quantifier: "all" } : {}),
          operator: "in",
          expected:
            field === "pod.phase"
              ? ["Running", "Succeeded"]
              : ["running", "ready", "healthy"],
        },
      ],
    }),
    finish_reason: "stop" as const,
  };
}

async function waitForTaskCompilation(
  store: ReturnType<typeof createInMemoryScheduledTaskStore>,
  taskId: string
) {
  let task = await store.getTask(actor.tenantId, taskId);
  await vi.waitFor(async () => {
    task = await store.getTask(actor.tenantId, taskId);
    expect(task?.assertionExtraction?.status).not.toBe("compiling");
  });
  return task;
}

describe("scheduled task assertion create/update API", () => {
  it("persists a compiling custom assertion task before the LLM resolves", async () => {
    const scheduledTaskStore = createInMemoryScheduledTaskStore();
    const pendingChat = deferred<ReturnType<typeof llmAssertionContent>>();
    const controller = createCopilotController({
      scheduledTaskStore,
      llmClient: { chat: vi.fn(() => pendingChat.promise) } as any,
    });

    const created = await controller.createScheduledTask({
      actor: actor as any,
      body: {
        name: "async-custom-check",
        prompt: "检查组件是否运行正常",
        target_context: { component_id: "component-a" },
        result_mode: "assertion",
        enabled: true,
      },
    });

    expect(created.data).toMatchObject({
      enabled: true,
      assertions: [],
      assertion_extraction: {
        status: "compiling",
        compile_request_id: expect.any(String),
        requested_enabled: true,
      },
    });

    pendingChat.resolve(llmAssertionContent());
    await vi.waitFor(async () => {
      const stored = await scheduledTaskStore.getTask(
        actor.tenantId,
        created.data.task_id
      );
      expect(stored).toMatchObject({
        enabled: true,
        assertionExtraction: { status: "resolved" },
      });
    });
  });

  it("keeps a custom assertion task enabled when background compilation is unresolved", async () => {
    const scheduledTaskStore = createInMemoryScheduledTaskStore();
    const pendingChat = deferred<{ content: string; finish_reason: "stop" }>();
    const controller = createCopilotController({
      scheduledTaskStore,
      llmClient: { chat: vi.fn(() => pendingChat.promise) } as any,
    });
    const created = await controller.createScheduledTask({
      actor: actor as any,
      body: {
        name: "async-unresolved-check",
        prompt: "检查未知业务规则",
        result_mode: "assertion",
        enabled: true,
      },
    });

    pendingChat.resolve({
      content: JSON.stringify({ assertions: [] }),
      finish_reason: "stop",
    });
    await vi.waitFor(async () => {
      const stored = await scheduledTaskStore.getTask(
        actor.tenantId,
        created.data.task_id
      );
      expect(stored).toMatchObject({
        enabled: true,
        assertionExtraction: { status: "unresolved" },
      });
    });
  });

  it("does not invalidate a compiling task when the scheduler scans it", async () => {
    const scheduledTaskStore = createInMemoryScheduledTaskStore();
    const pendingChat = deferred<ReturnType<typeof llmAssertionContent>>();
    const controller = createCopilotController({
      scheduledTaskStore,
      llmClient: { chat: vi.fn(() => pendingChat.promise) } as any,
    });
    const scheduledActor = { ...actor, tenantId: "shared" };
    const created = await controller.createScheduledTask({
      actor: scheduledActor as any,
      body: {
        name: "compiling-schedule-check",
        prompt: "检查组件是否运行正常",
        cron_expr: "* * * * *",
        target_context: { component_id: "component-a" },
        enabled: true,
      },
    });

    const triggered = await controller.runDueScheduledTasks({
      now: new Date("2026-08-03T09:00:00Z"),
    });
    const runs = await scheduledTaskStore.listRuns(scheduledActor.tenantId, {
      taskId: created.data.task_id,
    });
    expect(triggered.data.triggered).toBe(1);
    expect(runs.items[0]).toMatchObject({ resultMode: "report" });
    expect(
      await scheduledTaskStore.getTask(scheduledActor.tenantId, created.data.task_id)
    ).toMatchObject({
      enabled: true,
      assertionExtraction: { status: "compiling" },
    });

    pendingChat.resolve(llmAssertionContent());
    await vi.waitFor(async () => {
      expect(
        await scheduledTaskStore.getTask(scheduledActor.tenantId, created.data.task_id)
      ).toMatchObject({
        enabled: true,
        assertionExtraction: { status: "resolved" },
      });
    });
  });

  it("records a background compiler failure as unresolved", async () => {
    const scheduledTaskStore = createInMemoryScheduledTaskStore();
    const controller = createCopilotController({
      scheduledTaskStore,
      llmClient: {
        chat: vi.fn(async () => {
          throw new Error("LLM unavailable");
        }),
      } as any,
    });

    const created = await controller.createScheduledTask({
      actor: actor as any,
      body: {
        name: "async-compiler-failure",
        prompt: "检查未知业务规则",
        result_mode: "assertion",
        enabled: true,
      },
    });
    const stored = await waitForTaskCompilation(
      scheduledTaskStore,
      created.data.task_id
    );

    expect(stored).toMatchObject({
      enabled: true,
      assertionExtraction: {
        status: "unresolved",
        warnings: expect.arrayContaining(["no_assertions_compiled"]),
      },
    });
  });

  it("honors a disable request made while assertion compilation is running", async () => {
    const scheduledTaskStore = createInMemoryScheduledTaskStore();
    const pendingChat = deferred<ReturnType<typeof llmAssertionContent>>();
    const controller = createCopilotController({
      scheduledTaskStore,
      llmClient: { chat: vi.fn(() => pendingChat.promise) } as any,
    });
    const created = await controller.createScheduledTask({
      actor: actor as any,
      body: {
        name: "disable-during-compile",
        prompt: "检查组件是否运行正常",
        target_context: { component_id: "component-a" },
        enabled: true,
      },
    });

    await controller.setScheduledTaskEnabled({
      actor: actor as any,
      params: { taskId: created.data.task_id },
      enabled: false,
    });
    pendingChat.resolve(llmAssertionContent());
    const stored = await waitForTaskCompilation(
      scheduledTaskStore,
      created.data.task_id
    );

    expect(stored).toMatchObject({
      enabled: false,
      assertionExtraction: { status: "resolved" },
    });
  });

  it("discards stale background results after consecutive semantic updates", async () => {
    const scheduledTaskStore = createInMemoryScheduledTaskStore();
    const firstChat = deferred<ReturnType<typeof llmAssertionContent>>();
    const secondChat = deferred<ReturnType<typeof llmAssertionContent>>();
    const chat = vi
      .fn()
      .mockImplementationOnce(() => firstChat.promise)
      .mockImplementationOnce(() => secondChat.promise);
    const controller = createCopilotController({
      scheduledTaskStore,
      llmClient: { chat } as any,
    });
    const created = await controller.createScheduledTask({
      actor: actor as any,
      body: {
        name: "consecutive-update-check",
        prompt: "检查原始状态",
        result_mode: "assertion",
      },
    });
    const firstRequestId = created.data.assertion_extraction.compile_request_id;
    await vi.waitFor(() => expect(chat).toHaveBeenCalledTimes(1));

    const updated = await controller.updateScheduledTask({
      actor: actor as any,
      params: { taskId: created.data.task_id },
      body: { prompt: "检查最新状态" },
    });
    expect(updated.data.assertion_extraction).toMatchObject({
      status: "compiling",
      compile_request_id: expect.not.stringMatching(firstRequestId),
    });
    await vi.waitFor(() => expect(chat).toHaveBeenCalledTimes(2));

    firstChat.resolve(llmAssertionContent("component.status"));
    await Promise.resolve();
    const afterStaleResult = await scheduledTaskStore.getTask(
      actor.tenantId,
      created.data.task_id
    );
    expect(afterStaleResult?.assertionExtraction?.status).toBe("compiling");

    secondChat.resolve(llmAssertionContent("pod.phase"));
    await vi.waitFor(async () => {
      const stored = await scheduledTaskStore.getTask(
        actor.tenantId,
        created.data.task_id
      );
      expect(stored?.assertions).toEqual([
        expect.objectContaining({ metric_key: "pod.phase" }),
      ]);
    });
  });

  it("does not restore a task deleted while assertion compilation is running", async () => {
    const scheduledTaskStore = createInMemoryScheduledTaskStore();
    const pendingChat = deferred<ReturnType<typeof llmAssertionContent>>();
    const controller = createCopilotController({
      scheduledTaskStore,
      llmClient: { chat: vi.fn(() => pendingChat.promise) } as any,
    });
    const created = await controller.createScheduledTask({
      actor: actor as any,
      body: {
        name: "delete-during-compile",
        prompt: "检查组件是否运行正常",
        target_context: { component_id: "component-a" },
      },
    });
    await controller.deleteScheduledTask({
      actor: actor as any,
      params: { taskId: created.data.task_id },
    });

    pendingChat.resolve(llmAssertionContent());
    await vi.waitFor(async () => {
      await expect(
        scheduledTaskStore.getTask(actor.tenantId, created.data.task_id)
      ).resolves.toBeNull();
    });
  });

  it("does not resolve an LLM client when create and update submit explicit assertions", async () => {
    const scheduledTaskStore = createInMemoryScheduledTaskStore();
    const llmConfigProvider = vi.fn();
    const controller = createCopilotController({
      scheduledTaskStore,
      llmConfigProvider,
    });
    const assertions = [
      {
        assertion_id: "k8s-nodes-ready",
        field: "node.ready",
        quantifier: "all",
        operator: "equals",
        expected: true,
        description: "所有 Kubernetes 节点应处于 Ready 状态",
      },
      {
        assertion_id: "kube-system-pod-phase",
        field: "pod.phase",
        quantifier: "all",
        operator: "in",
        expected: ["Running", "Succeeded"],
        selector: { namespace: "kube-system" },
        description: "kube-system Pod 不应处于异常阶段",
      },
      {
        assertion_id: "rbd-system-pod-phase",
        field: "pod.phase",
        quantifier: "all",
        operator: "in",
        expected: ["Running", "Succeeded"],
        selector: { namespace: "rbd-system" },
        description: "rbd-system Pod 不应处于异常阶段",
      },
    ];

    const created = await controller.createScheduledTask({
      actor: actor as any,
      body: {
        name: "Kubernetes 基础稳定性每日巡检",
        prompt: "检查 Kubernetes 基础稳定性",
        result_mode: "assertion",
        target_context: { region_name: "rainbond" },
        notification_policy: "record_only",
        enabled: true,
        assertions,
      },
    });
    const updated = await controller.updateScheduledTask({
      actor: actor as any,
      params: { taskId: created.data.task_id },
      body: {
        cron_expr: "0 10 * * *",
        assertions,
      },
    });

    expect(llmConfigProvider).not.toHaveBeenCalled();
    expect(created.data.assertions).toHaveLength(3);
    expect(updated.data.assertions).toHaveLength(3);
    expect(updated.data.assertion_extraction).toMatchObject({
      status: "resolved",
      source: "manual",
    });
  });

  it("persists and serializes the scheduled task notification policy", async () => {
    const { controller, scheduledTaskStore } = controllerWithStore({
      notificationReadiness: {
        notification_ready: true,
        notification_reason: null,
        group: {
          policyId: "group-policy-1",
          chatId: "oc_group_1",
          status: "active",
        },
      },
    });
    const created = await controller.createScheduledTask({
      actor: actor as any,
      body: {
        name: "notify-check",
        prompt: "生成巡检报告",
        result_mode: "report",
        notification_policy: "always",
        enabled: true,
      },
    });
    const updated = await controller.updateScheduledTask({
      actor: actor as any,
      params: { taskId: created.data.task_id },
      body: { notification_policy: "attention_required" },
    });
    const stored = await waitForTaskCompilation(
      scheduledTaskStore,
      created.data.task_id
    );

    expect(created.data.notification_policy).toBe("always");
    expect(updated.data.notification_policy).toBe("attention_required");
    expect(stored?.notificationPolicy).toBe("attention_required");
  });

  it("rejects an unknown scheduled task notification policy", async () => {
    const { controller } = controllerWithStore();
    await expect(
      controller.createScheduledTask({
        actor: actor as any,
        body: {
          name: "invalid-notify-check",
          prompt: "生成巡检报告",
          result_mode: "report",
          notification_policy: "abnormal",
        },
      })
    ).rejects.toMatchObject({
      statusCode: 400,
      code: "invalid_notification_policy",
    });
  });

  it("blocks enabled notification tasks when the enterprise group is not ready", async () => {
    const { controller } = controllerWithStore({
      notificationReadiness: {
        notification_ready: false,
        notification_reason: "feishu_group_missing",
      },
    });
    await expect(
      controller.createScheduledTask({
        actor: actor as any,
        body: {
          name: "missing-group",
          prompt: "生成巡检报告",
          result_mode: "report",
          notification_policy: "always",
          enabled: true,
        },
      })
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "feishu_group_notification_not_ready",
      reason: "feishu_group_missing",
    });
  });

  it("creates a compiling notification task before checking notification readiness", async () => {
    const scheduledTaskStore = createInMemoryScheduledTaskStore();
    const pendingChat = deferred<ReturnType<typeof llmAssertionContent>>();
    const readiness = vi.fn(async () => ({
      notification_ready: false,
      notification_reason: "feishu_group_missing",
    }));
    const controller = createCopilotController({
      scheduledTaskStore,
      llmClient: { chat: vi.fn(() => pendingChat.promise) } as any,
      scheduledTaskNotificationReadiness: readiness,
    });

    const created = await controller.createScheduledTask({
      actor: actor as any,
      body: {
        name: "async-notification-check",
        prompt: "检查组件是否运行正常",
        target_context: { component_id: "component-a" },
        notification_policy: "always",
        enabled: true,
      },
    });

    expect(created.data).toMatchObject({
      enabled: true,
      assertion_extraction: { status: "compiling" },
    });
    expect(readiness).not.toHaveBeenCalled();
    pendingChat.resolve(llmAssertionContent());
    await waitForTaskCompilation(scheduledTaskStore, created.data.task_id);
  });

  it("resolves readiness for an existing task by enterprise", async () => {
    const readinessResolver = vi.fn(async () => ({
      notification_ready: true,
      notification_reason: null,
      group: {
        policyId: "group-policy-1",
        chatId: "oc_group_1",
        status: "active" as const,
      },
    }));
    const scheduledTaskStore = createInMemoryScheduledTaskStore();
    const controller = createCopilotController({
      scheduledTaskStore,
      llmClient: { chat: vi.fn() } as any,
      scheduledTaskNotificationReadiness: readinessResolver,
    });
    const task = await scheduledTaskStore.createTask({
      tenantId: actor.tenantId,
      enterpriseId: actor.enterpriseId,
      name: "owner-readiness",
      cronExpr: "0 9 * * *",
      taskType: "kubernetes",
      prompt: "生成巡检报告",
      notificationPolicy: "always",
      createdBy: "original-owner",
    });

    await expect(
      controller.getScheduledTaskNotificationReadiness({
        actor: actor as any,
        params: { taskId: task.taskId },
      })
    ).resolves.toMatchObject({
      data: {
        task_id: task.taskId,
        notification_policy: "always",
        notification_ready: true,
        group: { policy_id: "group-policy-1", chat_id: "oc_group_1" },
      },
    });
    expect(readinessResolver).toHaveBeenCalledWith({
      enterpriseId: actor.enterpriseId,
    });
  });
  it("saves an unresolved assertion task without changing its enabled state", async () => {
    const { controller, scheduledTaskStore } = controllerWithStore();

    const created = await controller.createScheduledTask({
      actor: actor as any,
      body: {
        name: "unresolved-check",
        prompt: "检查未知业务规则",
        result_mode: "assertion",
      },
    });
    const stored = await waitForTaskCompilation(
      scheduledTaskStore,
      created.data.task_id
    );

    expect(created.data).toMatchObject({
      enabled: true,
      assertions: [],
      assertion_extraction: expect.objectContaining({ status: "compiling" }),
    });
    expect(stored?.enabled).toBe(true);
    expect(stored?.assertionExtraction?.status).toBe("unresolved");
  });

  it("allows enabling and tests an unresolved assertion task in report mode", async () => {
    const { controller, scheduledTaskStore } = controllerWithStore();
    const created = await controller.createScheduledTask({
      actor: actor as any,
      body: {
        name: "unresolved-check",
        prompt: "检查未知业务规则",
        result_mode: "assertion",
      },
    });
    await waitForTaskCompilation(scheduledTaskStore, created.data.task_id);

    await expect(
      controller.setScheduledTaskEnabled({
        actor: actor as any,
        params: { taskId: created.data.task_id },
        enabled: true,
      })
    ).resolves.toMatchObject({ data: { enabled: true } });
    await expect(
      controller.testScheduledTask({
        actor: actor as any,
        params: { taskId: created.data.task_id },
      })
    ).resolves.toMatchObject({
      data: {
        result_mode: "report",
        assertions: [],
      },
    });
  });

  it("keeps an enabled custom task enabled when compilation is unresolved", async () => {
    const { controller, scheduledTaskStore } = controllerWithStore();

    const created = await controller.createScheduledTask({
      actor: actor as any,
      body: {
        name: "invalid-enabled-check",
        prompt: "检查未知业务规则",
        result_mode: "assertion",
        enabled: true,
      },
    });
    const stored = await waitForTaskCompilation(
      scheduledTaskStore,
      created.data.task_id
    );

    expect(created.data.assertion_extraction.status).toBe("compiling");
    expect(stored).toMatchObject({
      enabled: true,
      assertionExtraction: { status: "unresolved" },
    });
  });

  it("recompiles an unresolved task contract without changing its enabled state", async () => {
    const { controller, scheduledTaskStore } = controllerWithStore({
      llmContent: {
        assertions: [
          {
            field: "component.status",
            operator: "in",
            expected: ["running", "ready", "healthy"],
          },
        ],
      },
    });
    const created = await controller.createScheduledTask({
      actor: actor as any,
      body: {
        name: "legacy-unresolved",
        prompt: "检查组件是否运行正常",
        result_mode: "assertion",
        target_context: { component_id: "component-a" },
        assertions: [],
      },
    });

    const recompiled = await controller.recompileScheduledTaskAssertions({
      actor: actor as any,
      params: { taskId: created.data.task_id },
    });
    const stored = await waitForTaskCompilation(
      scheduledTaskStore,
      created.data.task_id
    );

    expect(recompiled.data).toMatchObject({
      enabled: true,
      assertions: [expect.objectContaining({ metric_key: "component.status" })],
      assertion_extraction: expect.objectContaining({
        status: "resolved",
        contract_hash: expect.any(String),
      }),
    });
    expect(stored?.enabled).toBe(true);
  });

  it("preserves manual assertions when update omits the assertions field", async () => {
    const { controller, chat } = controllerWithStore();
    const created = await controller.createScheduledTask({
      actor: actor as any,
      body: {
        name: "component-check",
        prompt: "检查组件状态",
        result_mode: "assertion",
        target_context: { component_id: "component-a" },
        assertions: [manualAssertion],
      },
    });
    chat.mockClear();

    const updated = await controller.updateScheduledTask({
      actor: actor as any,
      params: { taskId: created.data.task_id },
      body: { name: "renamed-component-check" },
    });

    expect(updated.data.assertions).toEqual([
      expect.objectContaining({
        assertion_id: "manual-component-status",
        source: "manual",
      }),
    ]);
    expect(chat).not.toHaveBeenCalled();
  });

  it("honors an explicitly empty assertions array", async () => {
    const { controller } = controllerWithStore();
    const created = await controller.createScheduledTask({
      actor: actor as any,
      body: {
        name: "component-check",
        prompt: "检查组件状态",
        result_mode: "assertion",
        target_context: { component_id: "component-a" },
        assertions: [manualAssertion],
      },
    });

    const updated = await controller.updateScheduledTask({
      actor: actor as any,
      params: { taskId: created.data.task_id },
      body: { assertions: [] },
    });

    expect(updated.data.assertions).toEqual([]);
  });

  it("preserves manual assertions and marks confirmation when prompt changes without assertions", async () => {
    const { controller, scheduledTaskStore } = controllerWithStore();
    const created = await controller.createScheduledTask({
      actor: actor as any,
      body: {
        name: "component-check",
        prompt: "检查组件状态",
        result_mode: "assertion",
        target_context: { component_id: "component-a" },
        assertions: [manualAssertion],
      },
    });

    await controller.updateScheduledTask({
      actor: actor as any,
      params: { taskId: created.data.task_id },
      body: { prompt: "检查组件关闭状态" },
    });
    const stored = await waitForTaskCompilation(
      scheduledTaskStore,
      created.data.task_id
    );

    expect(stored?.assertions).toEqual([
      expect.objectContaining({
        assertion_id: "manual-component-status",
        source: "manual",
      }),
    ]);
    expect(stored?.assertionExtraction).toMatchObject({
      status: "manual_confirmation_required",
      compiler_version: expect.any(String),
      catalog_snapshot_id: expect.any(String),
      warnings: expect.arrayContaining(["prompt_or_target_changed"]),
    });
  });

  it("uses semantic compiler output through the create API", async () => {
    const { controller, scheduledTaskStore, chat } = controllerWithStore({
      llmContent: {
        assertions: [
          {
            field: "component.status",
            operator: "in",
            expected: ["running", "ready", "healthy"],
            description: "组件应处于运行状态",
          },
        ],
      },
    });

    const created = await controller.createScheduledTask({
      actor: actor as any,
      body: {
        name: "component-check",
        prompt: "组件是否运行正常",
        target_context: { component_id: "component-a" },
      },
    });

    const stored = await waitForTaskCompilation(
      scheduledTaskStore,
      created.data.task_id
    );
    expect(chat).toHaveBeenCalledTimes(1);
    expect(created.data.result_mode).toBe("assertion");
    expect(stored?.assertions).toEqual([
      expect.objectContaining({
        metric_key: "component.status",
        source: "llm",
      }),
    ]);
  });

  it("does not infer report mode when a report prompt contains a deterministic threshold", async () => {
    const { controller, scheduledTaskStore } = controllerWithStore();

    const created = await controller.createScheduledTask({
      actor: actor as any,
      body: {
        name: "disk-report",
        prompt: "生成节点磁盘占用是否超过 80% 的巡检报告",
        target_context: { region_name: "region-a" },
      },
    });

    const stored = await waitForTaskCompilation(
      scheduledTaskStore,
      created.data.task_id
    );
    expect(created.data.result_mode).toBe("assertion");
    expect(stored?.assertions).toEqual([
      expect.objectContaining({
        metric_key: "node.disk.usage_percent",
        expected: 80,
      }),
    ]);
  });

  it("infers assertion mode from an explicit threshold without target context or LLM assertions", async () => {
    const { controller, scheduledTaskStore, chat } = controllerWithStore({
      llmContent: { assertions: [] },
    });

    const created = await controller.createScheduledTask({
      actor: actor as any,
      body: {
        name: "disk-threshold-report",
        prompt: "生成节点磁盘占用是否超过 80% 的巡检报告",
      },
    });

    expect(created.data.result_mode).toBe("assertion");
    expect(created.data.assertions).toEqual([]);
    expect(chat).toHaveBeenCalledTimes(1);
  });

  it("keeps explicit report mode even when the LLM would invent an assertion", async () => {
    const { controller, scheduledTaskStore, chat } = controllerWithStore({
      llmContent: {
        assertions: [
          {
            field: "component.status",
            operator: "in",
            expected: ["running", "ready", "healthy"],
          },
        ],
      },
    });

    const created = await controller.createScheduledTask({
      actor: actor as any,
      body: {
        name: "daily-report",
        prompt: "生成集群日报",
        result_mode: "report",
      },
    });

    expect(created.data.result_mode).toBe("report");
    expect(created.data.assertions).toEqual([]);
    expect(chat).not.toHaveBeenCalled();
  });

  it("does not invoke the assertion compiler for an explicit inspection report", async () => {
    const { controller, scheduledTaskStore, chat } = controllerWithStore({
      llmContent: {
        assertions: [{ field: "pod.ready", operator: "equals", expected: true }],
      },
    });

    const created = await controller.createScheduledTask({
      actor: actor as any,
      body: {
        name: "inspection-report",
        prompt: "生成集群巡检报告",
        result_mode: "report",
      },
    });

    expect(created.data.result_mode).toBe("report");
    expect(created.data.assertions).toEqual([]);
    expect(chat).not.toHaveBeenCalled();
  });

  it("treats a numeric strong policy inside a report prompt as assertion mode", async () => {
    const { controller, scheduledTaskStore, chat } = controllerWithStore({
      llmContent: { assertions: [] },
    });

    const created = await controller.createScheduledTask({
      actor: actor as any,
      body: {
        name: "cpu-policy-report",
        prompt: "生成 CPU 使用率必须低于 80% 的报告",
        target_context: { region_name: "region-a" },
      },
    });

    const stored = await waitForTaskCompilation(
      scheduledTaskStore,
      created.data.task_id
    );
    expect(created.data.result_mode).toBe("assertion");
    expect(stored?.assertions).toEqual([
      expect.objectContaining({
        metric_key: "node.cpu.usage_percent",
        operator: "lt",
        expected: 80,
      }),
    ]);
    expect(chat).toHaveBeenCalledTimes(1);
  });

  it("treats a report-prefixed structured health question as assertion mode", async () => {
    const { controller, scheduledTaskStore, chat } = controllerWithStore({
      llmContent: {
        assertions: [{
          field: "component.status",
          operator: "in",
          expected: ["running", "ready", "healthy"],
        }],
      },
    });

    const created = await controller.createScheduledTask({
      actor: actor as any,
      body: {
        name: "component-health-report",
        prompt: "请报告组件是否正常",
        target_context: { component_id: "component-a" },
      },
    });

    const stored = await waitForTaskCompilation(
      scheduledTaskStore,
      created.data.task_id
    );
    expect(created.data.result_mode).toBe("assertion");
    expect(stored?.assertions).toEqual([
      expect.objectContaining({ metric_key: "component.status" }),
    ]);
    expect(chat).toHaveBeenCalledTimes(1);
  });

  it("uses assertion mode when nonempty assertions are explicit even for a report prompt", async () => {
    const { controller } = controllerWithStore();

    const created = await controller.createScheduledTask({
      actor: actor as any,
      body: {
        name: "daily-with-standard",
        prompt: "生成集群日报",
        assertions: [manualAssertion],
      },
    });

    expect(created.data.result_mode).toBe("assertion");
    expect(created.data.assertions).toEqual([
      expect.objectContaining({ source: "manual" }),
    ]);
  });

  it("keeps explicit report mode above explicit assertions", async () => {
    const { controller } = controllerWithStore();

    const created = await controller.createScheduledTask({
      actor: actor as any,
      body: {
        name: "forced-report",
        prompt: "检查组件是否正常",
        result_mode: "report",
        assertions: [manualAssertion],
      },
    });

    expect(created.data.result_mode).toBe("report");
    expect(created.data.assertions).toEqual([]);
  });

  it.each([
    "列出 CPU 大于 80% 的节点",
    "列出 CPU 高于 80% 的节点",
    "列出是否开启监控的组件",
    "汇总异常事件",
    "报告必须包含最近 10 条事件",
    "报告应该包含节点详情",
  ])("keeps explicit query/report task '%s' in report mode", async (prompt) => {
    const { controller, chat } = controllerWithStore({
      llmContent: {
        assertions: [
          { field: "node.cpu.usage_percent", operator: "lte", expected: 80 },
        ],
      },
    });

    const created = await controller.createScheduledTask({
      actor: actor as any,
      body: { name: "query-report", prompt, result_mode: "report" },
    });

    expect(created.data.result_mode).toBe("report");
    expect(created.data.assertions).toEqual([]);
    expect(chat).not.toHaveBeenCalled();
  });

  it.each([
    ["unknown metric", [{ ...manualAssertion, metric_key: "unknown.metric", field: "unknown.metric" }]],
    ["missing id", [{ ...manualAssertion, assertion_id: "" }]],
    ["duplicate id", [manualAssertion, { ...manualAssertion, field: "pod.ready", metric_key: "pod.ready", subject: "pod", operator: "equals", expected: true }]],
    ["invalid operator", [{ ...manualAssertion, operator: "gt" }]],
    ["invalid quantifier", [{ ...manualAssertion, quantifier: "max" }]],
    ["wrong expected type", [{ ...manualAssertion, expected: "running" }]],
    ["wrong in element type", [{ ...manualAssertion, expected: ["running", 1] }]],
    ["wrong unit", [{ ...manualAssertion, unit: "bytes" }]],
    ["invalid selector", [{ ...manualAssertion, selector: { labels: { app: 1 } } }]],
    ["unsupported selector key", [{ ...manualAssertion, selector: { cluster: "region-a" } }]],
    ["empty selector string", [{ ...manualAssertion, selector: { kind: " " } }]],
    ["empty selector map", [{ ...manualAssertion, selector: { labels: {} } }]],
    ["null namespace", [{ ...manualAssertion, selector: { namespace: null } }]],
    ["empty selector", [{ ...manualAssertion, selector: {} }]],
    ["negative count", [{ ...manualAssertion, quantifier: "count", operator: "gte", expected: -1 }]],
    ["fractional count", [{ ...manualAssertion, quantifier: "count", operator: "gte", expected: 1.5 }]],
  ])("rejects manual assertions with %s as bad requests", async (_name, assertions) => {
    const { controller } = controllerWithStore();

    await expect(
      controller.createScheduledTask({
        actor: actor as any,
        body: {
          name: "invalid-manual",
          prompt: "检查组件",
          result_mode: "assertion",
          assertions,
        },
      })
    ).rejects.toMatchObject({ statusCode: 400, code: "invalid_request" });
  });

  it("canonicalizes evaluator-supported manual selectors and derives catalog-owned fields", async () => {
    const { controller } = controllerWithStore();

    const created = await controller.createScheduledTask({
      actor: actor as any,
      body: {
        name: "selector-check",
        prompt: "检查组件",
        result_mode: "assertion",
        assertions: [
          {
            ...manualAssertion,
            source: "rule",
            value_type: "number",
            unit: undefined,
            selector: {
              kind: " component ",
              namespace: " team-a ",
              name: " demo ",
            },
          },
        ],
      },
    });

    expect(created.data.assertions).toEqual([
      expect.objectContaining({
        source: "manual",
        value_type: "string",
        selector: { kind: "component", namespace: "team-a", name: "demo" },
      }),
    ]);
  });

  it("treats assertions returned by the API and submitted on update as manual platform policy", async () => {
    const { controller, scheduledTaskStore } = controllerWithStore({
      llmContent: {
        assertions: [
          {
            field: "component.status",
            operator: "in",
            expected: ["running", "ready", "healthy"],
          },
        ],
      },
    });
    const created = await controller.createScheduledTask({
      actor: actor as any,
      body: {
        name: "submitted-assertion",
        prompt: "组件是否运行正常",
        result_mode: "assertion",
        target_context: { component_id: "component-a" },
      },
    });
    const compiledTask = await waitForTaskCompilation(
      scheduledTaskStore,
      created.data.task_id
    );
    expect(compiledTask?.assertions).toEqual([
      expect.objectContaining({ source: "llm" }),
    ]);

    const updated = await controller.updateScheduledTask({
      actor: actor as any,
      params: { taskId: created.data.task_id },
      body: {
        assertions: [
          {
            ...compiledTask?.assertions?.[0],
            source: "llm",
            severity: "low",
            severity_policy: "warning",
            confidence: "low",
          },
        ],
      },
    });

    expect(updated.data.assertions).toEqual([
      expect.objectContaining({
        source: "manual",
        severity: "high",
        severity_policy: "critical",
      }),
    ]);
  });

  it("marks only preserved manual assertions for confirmation after prompt changes", async () => {
    const { controller, scheduledTaskStore } = controllerWithStore({
      llmContent: {
        assertions: [
          {
            field: "pod.ready",
            quantifier: "all",
            operator: "equals",
            expected: true,
          },
        ],
      },
    });
    const created = await controller.createScheduledTask({
      actor: actor as any,
      body: {
        name: "mixed-check",
        prompt: "检查组件状态",
        result_mode: "assertion",
        target_context: { component_id: "component-a", region_name: "region-a" },
        assertions: [manualAssertion],
      },
    });

    await controller.updateScheduledTask({
      actor: actor as any,
      params: { taskId: created.data.task_id },
      body: { prompt: "检查磁盘是否超过 80%，并确认所有 Pod Ready" },
    });
    const stored = await waitForTaskCompilation(
      scheduledTaskStore,
      created.data.task_id
    );

    expect(stored?.assertionExtraction?.status).toBe(
      "manual_confirmation_required"
    );
    expect(stored?.assertions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: "manual",
          extraction_status: "manual_confirmation_required",
        }),
        expect.objectContaining({
          source: "rule",
          extraction_status: "resolved",
        }),
        expect.objectContaining({
          source: "llm",
          extraction_status: "resolved",
        }),
      ])
    );
  });

  it("inherits the existing result mode when update omits result_mode", async () => {
    const { controller, scheduledTaskStore } = controllerWithStore();
    const created = await controller.createScheduledTask({
      actor: actor as any,
      body: {
        name: "daily-report",
        prompt: "生成集群日报",
        result_mode: "report",
      },
    });

    const updated = await controller.updateScheduledTask({
      actor: actor as any,
      params: { taskId: created.data.task_id },
      body: { prompt: "检查磁盘是否超过 80%" },
    });

    expect(updated.data.result_mode).toBe("report");
    expect(updated.data.assertions).toEqual([]);
    await expect(
      scheduledTaskStore.getTask(actor.tenantId, created.data.task_id)
    ).resolves.toMatchObject({
      assertionExtraction: expect.objectContaining({
        status: "resolved",
        warnings: ["result_mode_report"],
      }),
    });
  });

  it("recompiles assertions when an update explicitly switches report to assertion mode", async () => {
    const { controller, scheduledTaskStore } = controllerWithStore();
    const created = await controller.createScheduledTask({
      actor: actor as any,
      body: {
        name: "disk-report",
        prompt: "生成磁盘占用是否超过 80% 的报告",
        result_mode: "report",
        target_context: { region_name: "region-a" },
      },
    });

    const updated = await controller.updateScheduledTask({
      actor: actor as any,
      params: { taskId: created.data.task_id },
      body: { result_mode: "assertion" },
    });

    const stored = await waitForTaskCompilation(
      scheduledTaskStore,
      created.data.task_id
    );
    expect(updated.data.result_mode).toBe("assertion");
    expect(stored?.assertions).toEqual([
      expect.objectContaining({
        metric_key: "node.disk.usage_percent",
        expected: 80,
      }),
    ]);
  });

  it("switches all inspection contract versions to current when a legacy task is recompiled", async () => {
    const { controller, scheduledTaskStore } = controllerWithStore({
      llmContent: { assertions: [] },
    });
    const legacy = await scheduledTaskStore.createTask({
      tenantId: actor.tenantId,
      enterpriseId: actor.enterpriseId,
      name: "legacy-version",
      cronExpr: "0 9 * * *",
      taskType: "kubernetes",
      prompt: "检查磁盘是否超过 90%",
      resultMode: "assertion",
      fieldCatalogVersion: "legacy-catalog",
      fieldCatalogSnapshot: {
        snapshot_id: "legacy-snapshot",
        catalog_version: "legacy-catalog",
        fields: [],
      },
      assertionExtraction: {
        status: "resolved",
        compiler_version: "legacy-compiler",
        catalog_snapshot_id: "legacy-snapshot",
      },
      inspectionEngineVersion: "legacy-engine",
      assertions: [],
      concurrencyPolicy: "forbid",
      createdBy: actor.userId,
    });

    await controller.updateScheduledTask({
      actor: actor as any,
      params: { taskId: legacy.taskId },
      body: { prompt: "检查磁盘是否超过 80%" },
    });
    const stored = await waitForTaskCompilation(scheduledTaskStore, legacy.taskId);

    expect(stored).toMatchObject({
      fieldCatalogVersion: "2026-07-17",
      inspectionEngineVersion: "2.0.0",
      fieldCatalogSnapshot: expect.objectContaining({
        catalog_version: "2026-07-17",
      }),
      assertionExtraction: expect.objectContaining({
        compiler_version: "2.0.0",
      }),
    });
  });

  it("renormalizes a supported preserved manual assertion to the current contract", async () => {
    const { controller, scheduledTaskStore } = controllerWithStore({
      llmContent: { assertions: [] },
    });
    const legacy = await scheduledTaskStore.createTask({
      tenantId: actor.tenantId,
      enterpriseId: actor.enterpriseId,
      name: "supported-legacy-manual",
      cronExpr: "0 9 * * *",
      taskType: "kubernetes",
      prompt: "检查组件",
      targetContext: { component_id: "component-a", region_name: "region-a" },
      resultMode: "assertion",
      fieldCatalogVersion: "old-cat",
      fieldCatalogSnapshot: {
        snapshot_id: "old-snapshot",
        catalog_version: "old-cat",
        fields: [],
      },
      assertionExtraction: {
        status: "resolved",
        compiler_version: "old-compiler",
        catalog_snapshot_id: "old-snapshot",
      },
      inspectionEngineVersion: "old-engine",
      assertions: [
        {
          ...manualAssertion,
          schema_version: 1,
          field_catalog_version: "old-cat",
          source: "manual",
          value_type: undefined,
        } as any,
      ],
      concurrencyPolicy: "forbid",
      createdBy: actor.userId,
    });

    await controller.updateScheduledTask({
      actor: actor as any,
      params: { taskId: legacy.taskId },
      body: { prompt: "检查磁盘是否超过 80%" },
    });
    const stored = await waitForTaskCompilation(scheduledTaskStore, legacy.taskId);
    const preserved = stored?.assertions?.find((item) => item.source === "manual");

    expect(stored).toMatchObject({
      fieldCatalogVersion: "2026-07-17",
      inspectionEngineVersion: "2.0.0",
      assertionExtraction: expect.objectContaining({
        status: "manual_confirmation_required",
        catalog_snapshot_id: stored?.fieldCatalogSnapshot?.snapshot_id,
      }),
    });
    expect(preserved).toMatchObject({
      schema_version: 1,
      field_catalog_version: "2026-07-17",
      value_type: "string",
      source: "manual",
      extraction_status: "manual_confirmation_required",
      catalog_snapshot_id: stored?.fieldCatalogSnapshot?.snapshot_id,
    });
  });

  it("keeps removed legacy manual assertions on a legacy unresolved contract", async () => {
    const { controller, scheduledTaskStore, chat } = controllerWithStore();
    const legacy = await scheduledTaskStore.createTask({
      tenantId: actor.tenantId,
      enterpriseId: actor.enterpriseId,
      name: "removed-legacy-manual",
      cronExpr: "0 9 * * *",
      taskType: "kubernetes",
      prompt: "检查旧指标",
      targetContext: { region_name: "region-a" },
      resultMode: "assertion",
      fieldCatalogVersion: "old-cat",
      fieldCatalogSnapshot: {
        snapshot_id: "old-snapshot",
        catalog_version: "old-cat",
        fields: [],
      },
      assertionExtraction: {
        status: "resolved",
        compiler_version: "old-compiler",
        catalog_snapshot_id: "old-snapshot",
      },
      inspectionEngineVersion: "old-engine",
      assertions: [
        {
          ...manualAssertion,
          assertion_id: "removed-field",
          field: "removed.metric",
          metric_key: "removed.metric",
          field_catalog_version: "old-cat",
          source: "manual",
        } as any,
      ],
      concurrencyPolicy: "forbid",
      createdBy: actor.userId,
    });

    await controller.updateScheduledTask({
      actor: actor as any,
      params: { taskId: legacy.taskId },
      body: { prompt: "重新检查旧指标" },
    });
    const stored = await waitForTaskCompilation(scheduledTaskStore, legacy.taskId);
    const snapshotId = stored?.fieldCatalogSnapshot?.snapshot_id;

    expect(chat).toHaveBeenCalledTimes(1);
    expect(stored).toMatchObject({
      fieldCatalogVersion: "2026-07-17",
      fieldCatalogSnapshot: {
        snapshot_id: snapshotId,
        catalog_version: "2026-07-17",
        fields: [
          expect.objectContaining({
            metric_key: "removed.metric",
            source_catalog_version: "old-cat",
            quality: "legacy",
          }),
        ],
      },
      inspectionEngineVersion: "2.0.0",
      assertionExtraction: expect.objectContaining({
        status: "manual_confirmation_required",
        catalog_snapshot_id: snapshotId,
        warnings: expect.arrayContaining(["legacy_removed_metric:removed.metric"]),
      }),
      assertions: [
        expect.objectContaining({
          assertion_id: "removed-field",
          source: "manual",
          extraction_status: "unresolved",
          field_catalog_version: "old-cat",
          catalog_snapshot_id: snapshotId,
        }),
      ],
    });
  });

  it("normalizes supported manuals, preserves removed manuals, and compiles new assertions into a composite snapshot", async () => {
    const { controller, scheduledTaskStore, chat } = controllerWithStore({
      llmContent: {
        assertions: [
          {
            field: "pod.ready",
            quantifier: "all",
            operator: "equals",
            expected: true,
          },
        ],
      },
    });
    const legacy = await scheduledTaskStore.createTask({
      tenantId: actor.tenantId,
      enterpriseId: actor.enterpriseId,
      name: "mixed-legacy-manual",
      cronExpr: "0 9 * * *",
      taskType: "kubernetes",
      prompt: "检查旧条件",
      targetContext: { region_name: "region-a" },
      resultMode: "assertion",
      fieldCatalogVersion: "old-cat",
      fieldCatalogSnapshot: {
        snapshot_id: "old-snapshot",
        catalog_version: "old-cat",
        fields: [
          {
            field_ref_id: "legacy:legacy.health:legacy-health",
            metric_key: "legacy.health",
            subject: "resource",
            value_type: "string",
            unit: "legacy-unit",
            allowed_operators: ["equals"],
            allowed_quantifiers: ["single"],
          },
        ],
      },
      assertionExtraction: {
        status: "resolved",
        compiler_version: "old-compiler",
        catalog_snapshot_id: "old-snapshot",
      },
      inspectionEngineVersion: "old-engine",
      assertions: [
        {
          ...manualAssertion,
          field_catalog_version: "old-cat",
          source: "manual",
          value_type: undefined,
        } as any,
        {
          ...manualAssertion,
          assertion_id: "legacy-health",
          subject: "resource",
          field: "legacy.health",
          metric_key: "legacy.health",
          operator: "equals",
          expected: "healthy",
          field_catalog_version: "old-cat",
          value_type: "string",
          source: "manual",
        } as any,
      ],
      concurrencyPolicy: "forbid",
      createdBy: actor.userId,
    });

    await controller.updateScheduledTask({
      actor: actor as any,
      params: { taskId: legacy.taskId },
      body: { prompt: "检查所有 Pod 是否 Ready" },
    });
    const stored = await waitForTaskCompilation(scheduledTaskStore, legacy.taskId);
    const supported = stored?.assertions?.find(
      (item) => item.assertion_id === "manual-component-status"
    );
    const removed = stored?.assertions?.find(
      (item) => item.assertion_id === "legacy-health"
    );
    const compiled = stored?.assertions?.find((item) => item.source === "llm");
    const snapshotId = stored?.fieldCatalogSnapshot?.snapshot_id;

    expect(chat).toHaveBeenCalledTimes(1);
    expect(stored).toMatchObject({
      fieldCatalogVersion: "2026-07-17",
      inspectionEngineVersion: "2.0.0",
      assertionExtraction: expect.objectContaining({
        status: "manual_confirmation_required",
        catalog_snapshot_id: snapshotId,
        warnings: expect.arrayContaining(["legacy_removed_metric:legacy.health"]),
      }),
      fieldCatalogSnapshot: expect.objectContaining({
        catalog_version: "2026-07-17",
        fields: expect.arrayContaining([
          expect.objectContaining({
            metric_key: "component.status",
            quality: "current",
            source_catalog_version: "2026-07-17",
          }),
          expect.objectContaining({
            metric_key: "pod.ready",
            quality: "current",
            source_catalog_version: "2026-07-17",
          }),
          expect.objectContaining({
            field_ref_id: "legacy:legacy.health:legacy-health",
            metric_key: "legacy.health",
            quality: "legacy",
            source_catalog_version: "old-cat",
            unit: "legacy-unit",
          }),
        ]),
      }),
    });
    expect(supported).toMatchObject({
      field_catalog_version: "2026-07-17",
      value_type: "string",
      source: "manual",
      extraction_status: "manual_confirmation_required",
      catalog_snapshot_id: snapshotId,
    });
    expect(removed).toMatchObject({
      field_catalog_version: "old-cat",
      value_type: "string",
      source: "manual",
      extraction_status: "unresolved",
      catalog_snapshot_id: snapshotId,
    });
    expect(compiled).toMatchObject({
      field_catalog_version: "2026-07-17",
      source: "llm",
      extraction_status: "resolved",
      catalog_snapshot_id: snapshotId,
    });
    expect(
      stored?.assertions?.every((item) => item.catalog_snapshot_id === snapshotId)
    ).toBe(true);
  });

  it("keeps current and incompatible legacy semantics for one metric on distinct field refs", async () => {
    const { controller, scheduledTaskStore } = controllerWithStore({
      llmContent: {
        assertions: [{
          assertion_id: "current-status",
          field: "component.status",
          operator: "equals",
          expected: "healthy",
        }],
      },
    });
    const legacy = await scheduledTaskStore.createTask({
      tenantId: actor.tenantId,
      enterpriseId: actor.enterpriseId,
      name: "same-metric-legacy",
      cronExpr: "0 9 * * *",
      taskType: "kubernetes",
      prompt: "检查旧规则",
      targetContext: { component_id: "component-a" },
      resultMode: "assertion",
      fieldCatalogVersion: "old-cat",
      fieldCatalogSnapshot: {
        snapshot_id: "old-snapshot",
        catalog_version: "old-cat",
        fields: [{
          metric_key: "component.status",
          subject: "component",
          value_type: "string",
          allowed_operators: ["gt", "gte"],
          allowed_quantifiers: ["single"],
        }],
      },
      assertionExtraction: {
        status: "resolved",
        compiler_version: "old-compiler",
        catalog_snapshot_id: "old-snapshot",
      },
      inspectionEngineVersion: "old-engine",
      assertions: [{
        ...manualAssertion,
        assertion_id: "legacy-status-gt",
        operator: "gt",
        expected: "closed",
        field_catalog_version: "old-cat",
        value_type: "string",
        source: "manual",
      } as any, {
        ...manualAssertion,
        assertion_id: "legacy-status-gte",
        operator: "gte",
        expected: "closed",
        field_catalog_version: "old-cat",
        value_type: "string",
        source: "manual",
      } as any, {
        ...manualAssertion,
        assertion_id: "legacy-status-gt-running",
        operator: "gt",
        expected: "running",
        field_catalog_version: "old-cat",
        value_type: "string",
        source: "manual",
      } as any],
      concurrencyPolicy: "forbid",
      createdBy: actor.userId,
    });

    await controller.updateScheduledTask({
      actor: actor as any,
      params: { taskId: legacy.taskId },
      body: { prompt: "组件状态是否健康" },
    });
    const stored = await waitForTaskCompilation(scheduledTaskStore, legacy.taskId);
    const current = stored?.assertions?.find((item) => item.assertion_id === "current-status");
    const old = stored?.assertions?.find((item) => item.assertion_id === "legacy-status-gt");
    const oldWithDifferentExpected = stored?.assertions?.find(
      (item) => item.assertion_id === "legacy-status-gt-running"
    );

    expect(current).toMatchObject({
      catalog_field_ref_id: "current:component.status",
      extraction_status: "resolved",
    });
    expect(old).toMatchObject({
      catalog_field_ref_id: "legacy:component.status:legacy-status-gt",
      extraction_status: "unresolved",
      operator: "gt",
    });
    expect(oldWithDifferentExpected).toMatchObject({
      catalog_field_ref_id: "legacy:component.status:legacy-status-gt-running",
      extraction_status: "unresolved",
      operator: "gt",
      expected: "running",
    });
    expect(stored?.fieldCatalogSnapshot?.fields).toEqual(expect.arrayContaining([
      expect.objectContaining({
        field_ref_id: "current:component.status",
        metric_key: "component.status",
        quality: "current",
      }),
      expect.objectContaining({
        field_ref_id: "legacy:component.status:legacy-status-gt",
        metric_key: "component.status",
        allowed_operators: ["gt", "gte"],
        allowed_quantifiers: ["single"],
        source_catalog_version: "old-cat",
        quality: "legacy",
      }),
      expect.objectContaining({
        field_ref_id: "legacy:component.status:legacy-status-gte",
        metric_key: "component.status",
        allowed_operators: ["gt", "gte"],
        allowed_quantifiers: ["single"],
        quality: "legacy",
      }),
      expect.objectContaining({
        field_ref_id: "legacy:component.status:legacy-status-gt-running",
        metric_key: "component.status",
        quality: "legacy",
      }),
    ]));
  });

  it.each([
    [
      "same operator with different expected values",
      [
        { operator: "gt", expected: "closed" },
        { operator: "gt", expected: "running" },
      ],
    ],
    [
      "different operators",
      [
        { operator: "gt", expected: "closed" },
        { operator: "gte", expected: "closed" },
      ],
    ],
  ])("assigns stable unique legacy identities for duplicate IDs: %s", async (_name, legacyRules) => {
    const { controller, scheduledTaskStore } = controllerWithStore({
      llmContent: {
        assertions: [{
          assertion_id: "current-status",
          field: "component.status",
          operator: "equals",
          expected: "healthy",
        }],
      },
    });
    const legacy = await scheduledTaskStore.createTask({
      tenantId: actor.tenantId,
      enterpriseId: actor.enterpriseId,
      name: "duplicate-legacy-ids",
      cronExpr: "0 9 * * *",
      taskType: "kubernetes",
      prompt: "检查旧规则",
      targetContext: { component_id: "component-a" },
      resultMode: "assertion",
      fieldCatalogVersion: "old-cat",
      fieldCatalogSnapshot: {
        snapshot_id: "old-snapshot",
        catalog_version: "old-cat",
        fields: [{
          metric_key: "component.status",
          subject: "component",
          value_type: "string",
          allowed_operators: ["gt", "gte"],
          allowed_quantifiers: ["single"],
        }],
      },
      assertionExtraction: {
        status: "resolved",
        compiler_version: "old-compiler",
        catalog_snapshot_id: "old-snapshot",
      },
      inspectionEngineVersion: "old-engine",
      assertions: legacyRules.map((rule) => ({
        ...manualAssertion,
        assertion_id: "duplicate-legacy",
        operator: rule.operator,
        expected: rule.expected,
        field_catalog_version: "old-cat",
        value_type: "string",
        source: "manual",
      })) as any,
      concurrencyPolicy: "forbid",
      createdBy: actor.userId,
    });

    await controller.updateScheduledTask({
      actor: actor as any,
      params: { taskId: legacy.taskId },
      body: { prompt: "组件状态是否健康" },
    });
    const first = await waitForTaskCompilation(scheduledTaskStore, legacy.taskId);
    const firstLegacy = (first?.assertions || []).filter((item) =>
      item.catalog_field_ref_id?.startsWith("legacy:")
    );
    const firstIds = firstLegacy.map((item) => item.assertion_id);
    const firstRefs = firstLegacy.map((item) => item.catalog_field_ref_id);

    expect(firstLegacy).toHaveLength(2);
    expect(new Set(firstIds).size).toBe(2);
    expect(new Set(firstRefs).size).toBe(2);
    for (const assertion of firstLegacy) {
      expect(first?.fieldCatalogSnapshot?.fields).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            field_ref_id: assertion.catalog_field_ref_id,
            metric_key: assertion.metric_key,
          }),
        ])
      );
    }

    await controller.updateScheduledTask({
      actor: actor as any,
      params: { taskId: legacy.taskId },
      body: { prompt: "请检查组件状态是否健康" },
    });
    const second = await waitForTaskCompilation(scheduledTaskStore, legacy.taskId);
    const secondLegacy = (second?.assertions || []).filter((item) =>
      item.catalog_field_ref_id?.startsWith("legacy:")
    );

    expect(secondLegacy.map((item) => item.assertion_id)).toEqual(firstIds);
    expect(secondLegacy.map((item) => item.catalog_field_ref_id)).toEqual(firstRefs);
  });

  it("preserves complete legacy versions only until assertions are explicitly saved", async () => {
    const { controller, scheduledTaskStore } = controllerWithStore();
    const legacy = await scheduledTaskStore.createTask({
      tenantId: actor.tenantId,
      enterpriseId: actor.enterpriseId,
      name: "legacy-manual",
      cronExpr: "0 9 * * *",
      taskType: "kubernetes",
      prompt: "检查组件",
      resultMode: "assertion",
      fieldCatalogVersion: "legacy-catalog",
      fieldCatalogSnapshot: {
        snapshot_id: "legacy-snapshot",
        catalog_version: "legacy-catalog",
        fields: [],
      },
      assertionExtraction: {
        status: "resolved",
        compiler_version: "legacy-compiler",
        catalog_snapshot_id: "legacy-snapshot",
      },
      inspectionEngineVersion: "legacy-engine",
      assertions: [],
      concurrencyPolicy: "forbid",
      createdBy: actor.userId,
    });

    await controller.updateScheduledTask({
      actor: actor as any,
      params: { taskId: legacy.taskId },
      body: { name: "renamed-legacy-manual" },
    });
    await expect(
      scheduledTaskStore.getTask(actor.tenantId, legacy.taskId)
    ).resolves.toMatchObject({
      fieldCatalogVersion: "legacy-catalog",
      inspectionEngineVersion: "legacy-engine",
    });

    await controller.updateScheduledTask({
      actor: actor as any,
      params: { taskId: legacy.taskId },
      body: { assertions: [manualAssertion] },
    });
    await expect(
      scheduledTaskStore.getTask(actor.tenantId, legacy.taskId)
    ).resolves.toMatchObject({
      fieldCatalogVersion: "2026-07-17",
      inspectionEngineVersion: "2.0.0",
      assertionExtraction: expect.objectContaining({ compiler_version: "2.0.0" }),
    });
  });

  it("switches legacy report versions to current when explicitly changed to assertion", async () => {
    const { controller, scheduledTaskStore } = controllerWithStore({
      llmContent: { assertions: [] },
    });
    const legacy = await scheduledTaskStore.createTask({
      tenantId: actor.tenantId,
      enterpriseId: actor.enterpriseId,
      name: "legacy-report",
      cronExpr: "0 9 * * *",
      taskType: "kubernetes",
      prompt: "检查磁盘是否超过 80%",
      resultMode: "report",
      fieldCatalogVersion: "legacy-catalog",
      fieldCatalogSnapshot: {
        snapshot_id: "legacy-snapshot",
        catalog_version: "legacy-catalog",
        fields: [],
      },
      assertionExtraction: {
        status: "resolved",
        compiler_version: "legacy-compiler",
        catalog_snapshot_id: "legacy-snapshot",
      },
      inspectionEngineVersion: "legacy-engine",
      assertions: [],
      concurrencyPolicy: "forbid",
      createdBy: actor.userId,
    });

    await controller.updateScheduledTask({
      actor: actor as any,
      params: { taskId: legacy.taskId },
      body: { result_mode: "assertion" },
    });
    await expect(
      scheduledTaskStore.getTask(actor.tenantId, legacy.taskId)
    ).resolves.toMatchObject({
      resultMode: "assertion",
      fieldCatalogVersion: "2026-07-17",
      inspectionEngineVersion: "2.0.0",
    });
  });

  it("stores unresolved extraction metadata when assertion compilation yields no assertions", async () => {
    const { controller, scheduledTaskStore } = controllerWithStore();

    const created = await controller.createScheduledTask({
      actor: actor as any,
      body: {
        name: "ambiguous-check",
        prompt: "检查一下",
        result_mode: "assertion",
        target_context: { region_name: "region-a" },
      },
    });
    const stored = await waitForTaskCompilation(
      scheduledTaskStore,
      created.data.task_id
    );

    expect(stored?.assertions).toEqual([]);
    expect(stored?.assertionExtraction).toMatchObject({
      status: "unresolved",
      compiler_version: expect.any(String),
      catalog_snapshot_id: expect.any(String),
      warnings: expect.arrayContaining(["no_assertions_compiled"]),
    });
  });

  it("freezes the task assertion contract into a manually triggered run", async () => {
    const { controller, scheduledTaskStore } = controllerWithStore({
      llmContent: { assertions: [] },
      notificationReadiness: {
        notification_ready: true,
        notification_reason: null,
        group: {
          policyId: "group-policy-1",
          chatId: "oc_group_1",
          status: "active",
        },
      },
    });
    const created = await controller.createScheduledTask({
      actor: actor as any,
      body: {
        name: "component-check",
        prompt: "检查组件状态",
        result_mode: "assertion",
        target_context: { component_id: "component-a" },
        assertions: [manualAssertion],
        notification_policy: "always",
      },
    });
    const task = await scheduledTaskStore.getTask(actor.tenantId, created.data.task_id);

    const triggered = await controller.testScheduledTask({
      actor: actor as any,
      params: { taskId: created.data.task_id },
    });
    const runs = await scheduledTaskStore.listRuns(actor.tenantId, {
      taskId: created.data.task_id,
    });

    expect(runs.items[0]).toMatchObject({
      assertions: task?.assertions,
      fieldCatalogSnapshot: task?.fieldCatalogSnapshot,
      assertionExtraction: task?.assertionExtraction,
      inspectionEngineVersion: task?.inspectionEngineVersion,
      notificationPolicySnapshot: "always",
      notificationGroupPolicyIdSnapshot: "group-policy-1",
      notificationChatIdSnapshot: "oc_group_1",
    });
    expect(created.data).toMatchObject({
      field_catalog_snapshot: task?.fieldCatalogSnapshot,
      assertion_extraction: task?.assertionExtraction,
      inspection_engine_version: task?.inspectionEngineVersion,
    });
    expect(triggered.data).toMatchObject({
      field_catalog_snapshot: task?.fieldCatalogSnapshot,
      assertion_extraction: task?.assertionExtraction,
      inspection_engine_version: task?.inspectionEngineVersion,
      notification_group_policy_id_snapshot: "group-policy-1",
      notification_chat_id_snapshot: "oc_group_1",
    });
  });

  it("preserves a legacy assertion and tests it in report mode", async () => {
    const { controller, scheduledTaskStore } = controllerWithStore();
    const legacy = await scheduledTaskStore.createTask({
      tenantId: actor.tenantId,
      enterpriseId: actor.enterpriseId,
      name: "legacy-check",
      cronExpr: "0 9 * * *",
      taskType: "kubernetes",
      prompt: "检查旧指标",
      resultMode: "assertion",
      assertions: [
        {
          ...manualAssertion,
          assertion_id: "legacy-field",
          field: "legacy.removed.metric",
          metric_key: "legacy.removed.metric",
        } as any,
      ],
      concurrencyPolicy: "forbid",
      createdBy: actor.userId,
    });

    const updated = await controller.updateScheduledTask({
      actor: actor as any,
      params: { taskId: legacy.taskId },
      body: { name: "renamed-legacy-check" },
    });

    expect(updated.data.assertions).toEqual([
      expect.objectContaining({
        assertion_id: "legacy-field",
        metric_key: "legacy.removed.metric",
      }),
    ]);

    await expect(
      controller.testScheduledTask({
        actor: actor as any,
        params: { taskId: legacy.taskId },
      })
    ).resolves.toMatchObject({ data: { result_mode: "report" } });
    const runs = await scheduledTaskStore.listRuns(actor.tenantId, {
      taskId: legacy.taskId,
    });
    expect(runs.items).toHaveLength(1);
    expect(runs.items[0]).toMatchObject({ resultMode: "report" });
  });

  it("schedules an enabled legacy task without assertions in report mode", async () => {
    const { controller, scheduledTaskStore } = controllerWithStore();
    const scheduledTenantId = "shared";
    const legacy = await scheduledTaskStore.createTask({
      tenantId: scheduledTenantId,
      enterpriseId: actor.enterpriseId,
      name: "legacy-schedule",
      cronExpr: "* * * * *",
      enabled: true,
      taskType: "kubernetes",
      prompt: "检查旧指标",
      resultMode: "assertion",
      assertions: [],
      concurrencyPolicy: "forbid",
      createdBy: actor.userId,
    });

    const result = await controller.runDueScheduledTasks({
      now: new Date("2026-07-20T09:00:00Z"),
    });
    const runs = await scheduledTaskStore.listRuns(scheduledTenantId, {
      taskId: legacy.taskId,
    });
    const stored = await scheduledTaskStore.getTask(scheduledTenantId, legacy.taskId);

    expect(result.data.triggered).toBe(1);
    expect(runs.items).toHaveLength(1);
    expect(runs.items[0]).toMatchObject({ resultMode: "report" });
    expect(stored).toMatchObject({
      enabled: true,
    });
  });

  it("freezes the active group into an automatically scheduled run", async () => {
    const { controller, scheduledTaskStore } = controllerWithStore({
      notificationReadiness: {
        notification_ready: true,
        notification_reason: null,
        group: {
          policyId: "group-policy-1",
          chatId: "oc_group_1",
          status: "active",
        },
      },
    });
    const task = await scheduledTaskStore.createTask({
      tenantId: "shared",
      enterpriseId: actor.enterpriseId,
      name: "scheduled-group",
      cronExpr: "* * * * *",
      enabled: true,
      taskType: "kubernetes",
      prompt: "生成巡检报告",
      resultMode: "report",
      notificationPolicy: "always",
      createdBy: actor.userId,
    });

    await controller.runDueScheduledTasks({ now: new Date("2026-07-20T09:00:00Z") });
    const runs = await scheduledTaskStore.listRuns("shared", { taskId: task.taskId });

    expect(runs.items[0]).toMatchObject({
      notificationGroupPolicyIdSnapshot: "group-policy-1",
      notificationChatIdSnapshot: "oc_group_1",
    });
  });

  it("keeps automatic execution independent from group readiness", async () => {
    const { controller, scheduledTaskStore } = controllerWithStore({
      notificationReadiness: {
        notification_ready: false,
        notification_reason: "feishu_group_disabled",
      },
    });
    const task = await scheduledTaskStore.createTask({
      tenantId: "shared",
      enterpriseId: actor.enterpriseId,
      name: "scheduled-without-group",
      cronExpr: "* * * * *",
      enabled: true,
      taskType: "kubernetes",
      prompt: "生成巡检报告",
      resultMode: "report",
      notificationPolicy: "always",
      createdBy: actor.userId,
    });

    const result = await controller.runDueScheduledTasks({
      now: new Date("2026-07-20T09:00:00Z"),
    });
    const runs = await scheduledTaskStore.listRuns("shared", { taskId: task.taskId });

    expect(result.data.triggered).toBe(1);
    expect(runs.items[0]).toMatchObject({ notificationPolicySnapshot: "always" });
    expect(runs.items[0]?.notificationGroupPolicyIdSnapshot).toBeUndefined();
    expect(runs.items[0]?.notificationChatIdSnapshot).toBeUndefined();
  });

  it("applies concurrency handling to unresolved legacy tasks in report mode", async () => {
    const { controller, scheduledTaskStore } = controllerWithStore();
    const scheduledTenantId = "shared";
    const scheduled = await scheduledTaskStore.createTask({
      tenantId: scheduledTenantId,
      enterpriseId: actor.enterpriseId,
      name: "legacy-schedule-skip",
      cronExpr: "* * * * *",
      enabled: true,
      taskType: "kubernetes",
      prompt: "检查旧指标",
      resultMode: "assertion",
      assertions: [],
      concurrencyPolicy: "forbid",
      createdBy: actor.userId,
    });
    await scheduledTaskStore.createRun({
      tenantId: scheduledTenantId,
      taskId: scheduled.taskId,
      status: "running",
      triggerType: "schedule",
      actorSnapshot: {},
      targetContext: {},
      inputPrompt: scheduled.prompt,
    });

    await controller.runDueScheduledTasks({ now: new Date("2026-07-20T09:01:00Z") });
    const scheduledRuns = await scheduledTaskStore.listRuns(scheduledTenantId, {
      taskId: scheduled.taskId,
    });

    const manual = await scheduledTaskStore.createTask({
      tenantId: actor.tenantId,
      enterpriseId: actor.enterpriseId,
      name: "legacy-manual-skip",
      cronExpr: "0 9 * * *",
      taskType: "kubernetes",
      prompt: "检查旧指标",
      resultMode: "assertion",
      assertions: [],
      concurrencyPolicy: "forbid",
      createdBy: actor.userId,
    });
    await scheduledTaskStore.createRun({
      tenantId: actor.tenantId,
      taskId: manual.taskId,
      status: "running",
      triggerType: "manual_test",
      actorSnapshot: {},
      targetContext: {},
      inputPrompt: manual.prompt,
    });
    await expect(
      controller.testScheduledTask({
        actor: actor as any,
        params: { taskId: manual.taskId },
      })
    ).resolves.toMatchObject({
      data: { status: "skipped", result_mode: "report" },
    });
    expect(scheduledRuns.items.filter((item) => item.status === "skipped")).toHaveLength(
      1
    );
  });

  it("hides internal conclusion events but exposes validated evidence in run details", async () => {
    const { controller, scheduledTaskStore } = controllerWithStore();
    const task = await scheduledTaskStore.createTask({
      tenantId: actor.tenantId,
      enterpriseId: actor.enterpriseId,
      name: "disk-check",
      cronExpr: "0 9 * * *",
      taskType: "kubernetes",
      prompt: "检查磁盘是否超过 80%",
      targetContext: { region_name: "rainbond" },
      resultMode: "assertion",
      assertions: [manualAssertion as any],
      createdBy: actor.userId,
    });
    const run = await scheduledTaskStore.createRun({
      tenantId: actor.tenantId,
      taskId: task.taskId,
      status: "completed",
      triggerType: "manual_test",
      actorSnapshot: {},
      targetContext: task.targetContext,
      inputPrompt: task.prompt,
    });
    const conclusion = {
      status: "abnormal" as const,
      label: "异常",
      confidence: "high" as const,
      reason: "节点磁盘使用率超过阈值。",
      handoffAction: "handle_issue" as const,
      handoffLabel: "让 AI 处理",
      evidence: [
        {
          source: "rainbond_get_region_node_detail",
          field: "node.disk.usage_percent",
          expected: "80",
          actual: "86.9",
          message: "节点磁盘使用率应不超过 80%，期望 80，实际为 86.9。",
        },
      ],
      assertionResults: [
        {
          assertion_id: "ast_disk",
          description: "节点磁盘使用率应不超过 80%",
          field: "node.disk.usage_percent",
          operator: "lte" as const,
          expected: 80,
          actual: 86.9,
          matched: false,
          severity: "high" as const,
          confidence: "high" as const,
          message: "节点磁盘使用率应不超过 80%，期望 80，实际为 86.9。",
        },
      ],
      decisionSource: "deterministic" as const,
    };
    await scheduledTaskStore.updateRun({
      ...run,
      inspectionConclusion: conclusion,
      inspectionConcludedAt: "2026-07-20T08:08:28.000Z",
    });
    await scheduledTaskStore.appendRunEvent({
      tenantId: actor.tenantId,
      taskRunId: run.taskRunId,
      eventType: "task_run.completed",
      eventData: { status: "completed" },
    });
    await scheduledTaskStore.appendRunEvent({
      tenantId: actor.tenantId,
      taskRunId: run.taskRunId,
      eventType: "inspection.conclusion",
      eventData: { conclusion },
    });

    const detail = await controller.getScheduledTaskRun({
      actor: actor as any,
      params: { taskRunId: run.taskRunId },
    });
    const events = await controller.listScheduledTaskRunEvents({
      actor: actor as any,
      params: { taskRunId: run.taskRunId },
    });

    expect(events.data.map((event) => event.event_type)).toEqual([
      "task_run.completed",
    ]);
    expect(detail.data.inspection_conclusion).toMatchObject({
      status: "abnormal",
      evidence: [
        expect.objectContaining({
          source: "rainbond_get_region_node_detail",
          field: "node.disk.usage_percent",
          actual: "86.9",
        }),
      ],
      assertion_results: [
        expect.objectContaining({
          assertion_id: "ast_disk",
          matched: false,
          actual: 86.9,
        }),
      ],
    });
  });
});
