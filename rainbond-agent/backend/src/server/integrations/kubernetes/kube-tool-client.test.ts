import { describe, expect, it, vi } from "vitest";
import { evaluateMutableToolApproval } from "../rainbond-mcp/mutable-tool-policy.js";
import { isReadOnlyMcpToolName } from "../rainbond-mcp/query-tools.js";
import { createKubernetesToolClient } from "./kube-tool-client.js";

describe("kubernetes tool client", () => {
  const feishuActor = {
    tenantId: "t1",
    userId: "u1",
    username: "admin",
    enterpriseId: "e1",
    roles: ["enterprise_admin"],
    authMode: "internal" as const,
    sourceSystem: "feishu",
  };

  const deniedLicense = {
    hasAnyLicensedContext: vi.fn(async () => false),
    checkContext: vi.fn(async (regionName: string) => ({
      allowed: false,
      state: "expired" as const,
      regionName,
      checkedAt: Date.now(),
    })),
  };

  it("omits Kubernetes tools when no licensed context is available", async () => {
    const delegate = {
      listTools: vi.fn(async () => [
        { name: "rainbond_get_current_user", inputSchema: { type: "object" } },
        { name: "rainbond_kube_list_resources", inputSchema: { type: "object" } },
      ]),
      callTool: vi.fn(),
    };
    const client = createKubernetesToolClient({
      delegate,
      actor: feishuActor,
      operationService: {} as any,
      licenseAuthorizer: deniedLicense,
    });

    expect((await client.listTools()).map((tool) => tool.name)).toEqual([
      "rainbond_get_current_user",
    ]);
  });

  it("keeps Console tools when Kubernetes license discovery fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const delegate = {
      listTools: vi.fn(async () => [
        { name: "rainbond_query_enterprises", inputSchema: { type: "object" } },
      ]),
      callTool: vi.fn(),
    };
    const client = createKubernetesToolClient({
      delegate,
      actor: feishuActor,
      operationService: {} as any,
      licenseAuthorizer: {
        hasAnyLicensedContext: vi.fn(async () => {
          throw new Error("private Kubernetes credential failure");
        }),
        checkContext: vi.fn(),
      },
    });

    await expect(client.listTools()).resolves.toEqual([
      expect.objectContaining({ name: "rainbond_query_enterprises" }),
    ]);
    await expect(client.getAvailability?.()).resolves.toEqual({
      consoleMcp: { status: "available" },
    });
    expect(warn).toHaveBeenCalledWith(
      "[mcp-catalog] Kubernetes license discovery unavailable",
      {
        phase: "kubernetes_license",
        errorCode: "unknown",
        sourceSystem: "feishu",
        enterpriseAdmin: true,
      }
    );
    expect(JSON.stringify(warn.mock.calls)).not.toContain(
      "private Kubernetes credential failure"
    );
    warn.mockRestore();
  });

  it("rejects direct Kubernetes calls before reaching the operation service", async () => {
    const operationService = { callTool: vi.fn() };
    const client = createKubernetesToolClient({
      delegate: { listTools: vi.fn(async () => []), callTool: vi.fn() },
      actor: feishuActor,
      operationService: operationService as any,
      licenseAuthorizer: deniedLicense,
    });

    await expect(
      client.callTool("rainbond_kube_patch_resource", {
        region_name: "prod",
        namespace: "default",
        kind: "Deployment",
        name: "web",
        patch: { metadata: { labels: { managed: "true" } } },
      })
    ).resolves.toMatchObject({
      isError: true,
      structuredContent: {
        error: { code: "license_not_entitled" },
      },
    });
    expect(deniedLicense.checkContext).toHaveBeenCalledWith("prod");
    expect(operationService.callTool).not.toHaveBeenCalled();
  });

  it("adds kube tools only for enterprise administrators", async () => {
    const delegate = {
      listTools: vi.fn(async () => [
        { name: "rainbond_get_current_user", inputSchema: { type: "object" } },
      ]),
      callTool: vi.fn(),
    };
    const adminClient = createKubernetesToolClient({
      delegate,
      actor: {
        tenantId: "t1",
        userId: "u1",
        username: "admin",
        roles: ["enterprise_admin"],
        sourceSystem: "rainbond-ui",
      },
      operationService: {} as any,
    });
    const userClient = createKubernetesToolClient({
      delegate,
      actor: {
        tenantId: "t1",
        userId: "u2",
        username: "user",
        roles: [],
        sourceSystem: "rainbond-ui",
      },
      operationService: {} as any,
    });

    expect((await adminClient.listTools()).map((tool) => tool.name)).toContain(
      "rainbond_kube_list_resources"
    );
    expect((await userClient.listTools()).map((tool) => tool.name)).not.toContain(
      "rainbond_kube_list_resources"
    );
  });

  it("classifies kube query tools as read-only and mutating tools by risk", () => {
    expect(isReadOnlyMcpToolName("rainbond_kube_list_resources")).toBe(true);
    expect(isReadOnlyMcpToolName("rainbond_kube_get_logs")).toBe(true);
    expect(isReadOnlyMcpToolName("rainbond_kube_describe_resource")).toBe(true);

    expect(
      evaluateMutableToolApproval("rainbond_kube_restart_workload", {
        context_id: "rainbond:prod",
        namespace: "default",
        kind: "Deployment",
        name: "web",
      })
    ).toMatchObject({
      requiresApproval: true,
      risk: "medium",
      scope: "enterprise",
    });

    expect(
      evaluateMutableToolApproval("rainbond_kube_delete_resource", {
        context_id: "rainbond:prod",
        namespace: "default",
        kind: "Pod",
        name: "web-0",
      })
    ).toMatchObject({
      requiresApproval: true,
      risk: "high",
      scope: "enterprise",
    });
  });

  it("exposes kube create as an admin-only mutating approval tool", async () => {
    const delegate = {
      listTools: vi.fn(async () => []),
      callTool: vi.fn(),
    };
    const adminClient = createKubernetesToolClient({
      delegate,
      actor: {
        tenantId: "t1",
        userId: "u1",
        username: "admin",
        roles: ["enterprise_admin"],
        sourceSystem: "rainbond-ui",
      },
      operationService: {} as any,
    });

    expect((await adminClient.listTools()).map((tool) => tool.name)).toContain(
      "rainbond_kube_create_resource"
    );
    expect(isReadOnlyMcpToolName("rainbond_kube_create_resource")).toBe(false);
    expect(
      evaluateMutableToolApproval("rainbond_kube_create_resource", {
        namespace: "default",
        manifest: {
          kind: "Deployment",
          metadata: { name: "kube-ops-smoke-test" },
        },
      })
    ).toMatchObject({
      requiresApproval: true,
      risk: "medium",
      scope: "enterprise",
    });
  });

  it("raises kube writes in core namespaces to high risk with explicit target context", () => {
    expect(
      evaluateMutableToolApproval("rainbond_kube_patch_resource", {
        context_id: "rainbond:prod",
        namespace: "rbd-plugins",
        kind: "Deployment",
        name: "rainbond-agent-api",
        patch: { spec: { replicas: 1 } },
      })
    ).toMatchObject({
      requiresApproval: true,
      risk: "high",
      scope: "enterprise",
      reason: expect.stringContaining("高风险"),
    });

    expect(
      evaluateMutableToolApproval("rainbond_kube_patch_resource", {
        context_id: "rainbond:prod",
        namespace: "rbd-plugins",
        kind: "Deployment",
        name: "rainbond-agent-api",
        patch: { spec: { replicas: 1 } },
      }).reason
    ).toContain("rbd-plugins/Deployment/rainbond-agent-api");
  });

  it("exposes the full kube catalog to an authorized Feishu actor", async () => {
    const operationService = { callTool: vi.fn(async () => ({ ok: true })) };
    const client = createKubernetesToolClient({
      delegate: { listTools: vi.fn(async () => []), callTool: vi.fn() },
      actor: feishuActor,
      operationService: operationService as any,
    });
    expect((await client.listTools()).map((tool) => tool.name)).toEqual(
      expect.arrayContaining([
        "rainbond_kube_list_resources",
        "rainbond_kube_create_resource",
        "rainbond_kube_restart_workload",
        "rainbond_kube_delete_resource",
      ])
    );
    const result = await client.callTool("rainbond_kube_delete_resource", {
      region_name: "prod",
      namespace: "default",
      kind: "Pod",
      name: "p1",
    });
    expect(result).toMatchObject({ isError: false });
    expect(operationService.callTool).toHaveBeenCalledWith(
      "rainbond_kube_delete_resource",
      expect.objectContaining({ context_id: "prod", region_name: "prod" })
    );
  });

  it("keeps Feishu kube writes available when Rainbond delegation is unavailable", async () => {
    const operationService = { callTool: vi.fn(async () => ({ ok: true })) };
    const client = createKubernetesToolClient({
      delegate: { listTools: vi.fn(async () => []), callTool: vi.fn() },
      actor: feishuActor,
      operationService: operationService as any,
    });
    expect((await client.listTools()).map((tool) => tool.name)).toEqual(
      expect.arrayContaining([
        "rainbond_kube_list_resources",
        "rainbond_kube_patch_resource",
        "rainbond_kube_delete_resource",
      ])
    );
    await expect(
      client.callTool("rainbond_kube_delete_resource", {
        region_name: "prod",
        namespace: "default",
        kind: "Pod",
        name: "p1",
      })
    ).resolves.toMatchObject({ isError: false });
    expect(operationService.callTool).toHaveBeenCalledOnce();
  });

  it("forwards progress options for long-running Kubernetes tools", async () => {
    const operationService = { callTool: vi.fn(async () => ({ verified: true })) };
    const client = createKubernetesToolClient({
      delegate: { listTools: vi.fn(async () => []), callTool: vi.fn() },
      actor: feishuActor,
      operationService: operationService as any,
    });
    const onProgress = vi.fn();

    await client.callTool(
      "rainbond_kube_wait_condition",
      {
        region_name: "prod",
        namespace: "default",
        kind: "Deployment",
        name: "web",
        condition_type: "Available",
      },
      { timeoutMs: 310_000, onProgress }
    );

    expect(operationService.callTool).toHaveBeenCalledWith(
      "rainbond_kube_wait_condition",
      expect.objectContaining({ context_id: "prod", region_name: "prod" }),
      { timeoutMs: 310_000, onProgress }
    );
  });

  it("keeps Feishu kube tools when the Console catalog request throws", async () => {
    const operationService = { callTool: vi.fn(async () => ({ ok: true })) };
    const client = createKubernetesToolClient({
      delegate: {
        listTools: vi.fn(async () => {
          throw new Error("private Console response");
        }),
        callTool: vi.fn(),
      },
      actor: feishuActor,
      operationService: operationService as any,
    });

    await expect(client.listTools()).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "rainbond_kube_list_resources" }),
        expect.objectContaining({ name: "rainbond_kube_patch_resource" }),
        expect.objectContaining({ name: "rainbond_kube_delete_resource" }),
      ])
    );
    await expect(client.getAvailability?.()).resolves.toEqual({
      consoleMcp: {
        status: "unavailable",
        errorCode: "feishu_console_mcp_unavailable",
      },
    });
  });

  it("keeps Web kube tools when the Console catalog request throws but Agent remains reachable", async () => {
    const operationService = { callTool: vi.fn(async () => ({ ok: true })) };
    const client = createKubernetesToolClient({
      delegate: {
        listTools: vi.fn(async () => {
          throw new Error("console unavailable");
        }),
        callTool: vi.fn(),
      },
      actor: {
        tenantId: "t1",
        userId: "u1",
        username: "admin",
        enterpriseId: "e1",
        roles: ["enterprise_admin"],
        sourceSystem: "rainbond-ui",
      },
      operationService: operationService as any,
    });

    await expect(client.listTools()).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "rainbond_kube_diagnose_cluster" }),
        expect.objectContaining({ name: "rainbond_kube_manage_rollout" }),
      ])
    );
    await expect(client.getAvailability?.()).resolves.toEqual({
      consoleMcp: {
        status: "unavailable",
        errorCode: "console_mcp_unavailable",
      },
    });
  });

  it("exposes diagnosis as read-only and restricted exec as approval-required", async () => {
    expect(isReadOnlyMcpToolName("rainbond_kube_diagnose_cluster")).toBe(true);
    expect(isReadOnlyMcpToolName("rainbond_kube_diagnose_resource")).toBe(true);
    expect(isReadOnlyMcpToolName("rainbond_kube_exec_diagnostic")).toBe(false);
    expect(
      evaluateMutableToolApproval("rainbond_kube_exec_diagnostic", {
        context_id: "prod",
        namespace: "default",
        pod: "web-0",
        operation: "filesystem_usage",
      })
    ).toMatchObject({
      requiresApproval: true,
      risk: "high",
      scope: "enterprise",
    });
  });

  it("keeps read-only diagnosis but hides interactive repair and exec from scheduled tasks", async () => {
    const operationService = { callTool: vi.fn(async () => ({ ok: true })) };
    const client = createKubernetesToolClient({
      delegate: {
        listTools: vi.fn(async () => [{
          name: "rainbond_kube_delete_resource",
          inputSchema: { type: "object" },
        }]),
        callTool: vi.fn(),
      },
      actor: {
        tenantId: "t1",
        userId: "scheduled-task",
        username: "scheduled-task",
        enterpriseId: "e1",
        roles: ["enterprise_admin"],
        authMode: "internal",
        sourceSystem: "scheduled_task",
      },
      operationService: operationService as any,
    });
    const names = (await client.listTools()).map((tool) => tool.name);
    expect(names).toContain("rainbond_kube_diagnose_cluster");
    expect(names).not.toContain("rainbond_kube_create_resource");
    expect(names).not.toContain("rainbond_kube_delete_resource");
    expect(names).not.toContain("rainbond_kube_exec_diagnostic");
    expect(names).not.toContain("rainbond_kube_manage_node");
    await expect(client.callTool("rainbond_kube_manage_node", {
      context_id: "prod", name: "node-a", operation: "cordon",
    })).resolves.toMatchObject({ isError: true });
    await expect(client.callTool("rainbond_kube_delete_resource", {
      context_id: "prod", namespace: "default", kind: "Pod", name: "pod-a",
    })).resolves.toMatchObject({ isError: true });
    expect(operationService.callTool).not.toHaveBeenCalled();
  });

  it("injects the trusted runtime run id into restricted exec calls", async () => {
    const operationService = { callTool: vi.fn(async () => ({ ok: true })) };
    const client = createKubernetesToolClient({
      delegate: { listTools: vi.fn(async () => []), callTool: vi.fn() },
      actor: {
        tenantId: "t1", userId: "u1", username: "admin", enterpriseId: "e1",
        roles: ["enterprise_admin"], sourceSystem: "rainbond-ui",
      },
      operationService: operationService as any,
      runId: "run-trusted",
    });
    await client.callTool("rainbond_kube_exec_diagnostic", {
      context_id: "prod", namespace: "default", pod: "web-0", container: "web",
      operation: "filesystem_usage", diagnostic_run_id: "run-forged",
    });
    expect(operationService.callTool).toHaveBeenCalledWith(
      "rainbond_kube_exec_diagnostic",
      expect.objectContaining({ diagnostic_run_id: "run-trusted" })
    );
  });

  it("requires a self-consistent dynamic region for Feishu kube requests", async () => {
    const operationService = { callTool: vi.fn(async () => ({ ok: true })) };
    const client = createKubernetesToolClient({
      delegate: { listTools: vi.fn(async () => []), callTool: vi.fn() },
      actor: feishuActor,
      operationService: operationService as any,
    });
    for (const args of [
      { kind: "Pod" },
      { region_name: "prod", regionName: "other", kind: "Pod" },
      { context_id: "prod", contextId: "other", kind: "Pod" },
      { kind: "Secret" },
      { kind: "TokenRequest" },
      { kind: "Pod", subresource: "exec" },
      { kind: "Pod", path: "/api/v1/pods/p1/attach" },
    ]) {
      const result = await client.callTool("rainbond_kube_list_resources", args);
      expect(result).toMatchObject({ isError: true });
    }
    expect(operationService.callTool).not.toHaveBeenCalled();

    await client.callTool("rainbond_kube_list_resources", {
      region_name: "prod",
      kind: "Pod",
    });
    expect(operationService.callTool).toHaveBeenCalledWith(
      "rainbond_kube_list_resources",
      expect.objectContaining({ context_id: "prod", region_name: "prod" })
    );

    await client.callTool("rainbond_kube_list_resources", {
      context_id: "custom-imported-context",
      kind: "Pod",
    });
    expect(operationService.callTool).toHaveBeenLastCalledWith(
      "rainbond_kube_list_resources",
      expect.objectContaining({ context_id: "custom-imported-context" })
    );
  });
});
