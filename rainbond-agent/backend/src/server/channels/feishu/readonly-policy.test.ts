import { describe, expect, it, vi } from "vitest";
import {
  createFeishuScopedToolClient,
  requireFeishuMcpCredentials,
  isInternalFeishuActor,
} from "./readonly-policy.js";
import { parseRequestActor } from "../../auth/request-context.js";

const actor = {
  tenantId: "shared",
  userId: "u-1",
  username: "admin",
  enterpriseId: "ent-1",
  roles: ["enterprise_admin"],
  authMode: "internal" as const,
  sourceSystem: "feishu",
};

describe("Feishu tool scope policy", () => {
  const deniedToolNames = [
    "rainbond_analyze_env_conflicts",
    "rainbond_exec",
    "rainbond_wait_for_build_completion",
    "rainbond_rewrite_snapshot_images",
    "rainbond_publish_snapshot_to_store",
  ];

  it("exposes the complete delegate tool catalog including mutating tools", async () => {
    const tools = [
      { name: "rainbond_get_component_logs", inputSchema: { type: "object" } },
      { name: "rainbond_delete_component", inputSchema: { type: "object" } },
      { name: "rainbond_get_unknown_future_tool", inputSchema: { type: "object" } },
    ];
    const delegate = {
      listTools: vi.fn(async () => tools),
      callTool: vi.fn(async (_name: string, args: Record<string, unknown>) => ({
        isError: false,
        structuredContent: args,
        content: [],
      })),
    };
    const client = createFeishuScopedToolClient({ delegate: delegate as any, actor });

    await expect(client.listTools()).resolves.toEqual(tools);
    await expect(
      client.callTool("rainbond_delete_component", { service_id: "svc-1" })
    ).resolves.toMatchObject({ isError: false });
    expect(delegate.callTool).toHaveBeenCalledOnce();
  });

  it("lazily discovers the catalog when a resumed tool is called directly", async () => {
    const delegate = {
      listTools: vi.fn(async () => [
        { name: "rainbond_delete_component", inputSchema: { type: "object" } },
      ]),
      callTool: vi.fn(async () => ({
        isError: false,
        structuredContent: { deleted: true },
        content: [],
      })),
    };
    const client = createFeishuScopedToolClient({ delegate: delegate as any, actor });

    const result = await client.callTool("rainbond_delete_component", {});
    expect(result).toMatchObject({ isError: false });
    expect(delegate.listTools).toHaveBeenCalledOnce();
    expect(delegate.callTool).toHaveBeenCalledOnce();
  });

  it("excludes only the five explicitly denied Console tools", async () => {
    const allowed = [
      { name: "rainbond_query_teams", inputSchema: { type: "object" } },
      { name: "rainbond_delete_component", inputSchema: { type: "object" } },
      { name: "rainbond_new_future_mutation", inputSchema: { type: "object" } },
    ];
    const delegate = {
      listTools: vi.fn(async () => [
        ...allowed,
        ...deniedToolNames.map((name) => ({ name, inputSchema: { type: "object" } })),
      ]),
      callTool: vi.fn(async () => ({ isError: false, content: [] })),
    };
    const client = createFeishuScopedToolClient({ delegate: delegate as any, actor });

    await expect(client.listTools()).resolves.toEqual(allowed);
    for (const name of deniedToolNames) {
      await expect(client.callTool(name, {})).resolves.toMatchObject({
        isError: true,
        structuredContent: { error: { code: "feishu_tool_denied" } },
      });
    }
    expect(delegate.callTool).not.toHaveBeenCalled();
  });

  it("still fails closed for unknown tools after lazy discovery", async () => {
    const delegate = {
      listTools: vi.fn(async () => [
        { name: "rainbond_delete_component", inputSchema: { type: "object" } },
      ]),
      callTool: vi.fn(),
    };
    const client = createFeishuScopedToolClient({ delegate, actor });

    const result = await client.callTool("rainbond_unknown_mutation", {});
    expect(result).toMatchObject({
      isError: true,
      structuredContent: { error: { code: "feishu_tool_denied" } },
    });
    expect(delegate.listTools).toHaveBeenCalledOnce();
    expect(delegate.callTool).not.toHaveBeenCalled();
  });

  it("pins enterprise scope while allowing Console-validated team and region inputs", async () => {
    const delegate = {
      listTools: vi.fn(async () => [
        {
          name: "rainbond_update_component",
          inputSchema: {
            type: "object",
            properties: {
              enterprise_id: { type: "string" },
              team_name: { type: "string" },
              region_name: { type: "string" },
            },
          },
        },
      ]),
      callTool: vi.fn(async (_name: string, args: Record<string, unknown>) => ({
        isError: false,
        structuredContent: args,
        content: [],
      })),
    };
    const client = createFeishuScopedToolClient({ delegate: delegate as any, actor });
    await client.listTools();

    await client.callTool("rainbond_update_component", {
      service_id: "svc-1",
      team_name: "team-2",
      region_name: "region-2",
    });
    expect(delegate.callTool).toHaveBeenCalledWith(
      "rainbond_update_component",
      expect.objectContaining({
        enterprise_id: "ent-1",
        team_name: "team-2",
        region_name: "region-2",
      }),
      undefined
    );

    for (const forged of [{ enterpriseId: "ent-2" }, { enterprise_id: "ent-2" }]) {
      const result = await client.callTool("rainbond_update_component", forged);
      expect(result).toMatchObject({
        isError: true,
        structuredContent: { error: { code: "feishu_scope_denied" } },
      });
    }
  });

  it("rejects credential material recursively for every tool", async () => {
    const delegate = {
      listTools: vi.fn(async () => [
        { name: "rainbond_update_component", inputSchema: { type: "object" } },
      ]),
      callTool: vi.fn(),
    };
    const client = createFeishuScopedToolClient({ delegate, actor });
    await client.listTools();

    for (const args of [
      { authorization: "Bearer forged" },
      { nested: { cookie: "forged" } },
      { token: "forged" },
      { kubeconfig: "forged" },
      { credential_profile: "readonly" },
    ]) {
      const result = await client.callTool("rainbond_update_component", args);
      expect(result).toMatchObject({
        isError: true,
        structuredContent: { error: { code: "feishu_tool_denied" } },
      });
    }
    expect(delegate.callTool).not.toHaveBeenCalled();
  });

  it("requires delegated credentials for an internal Feishu actor", () => {
    expect(() => requireFeishuMcpCredentials(actor, null)).toThrowError(
      "feishu_credential_unavailable"
    );
    expect(
      requireFeishuMcpCredentials(actor, {
        authorization: "delegated-auth",
        cookie: "delegated-cookie",
      })
    ).toEqual({ authorization: "delegated-auth", cookie: "delegated-cookie" });
  });

  it("does not trust HTTP headers to create an internal Feishu actor", () => {
    const headerActor = parseRequestActor({
      "x-copilot-source-system": "feishu",
      "x-copilot-user-id": "u-forged",
      "x-copilot-username": "forged",
      "x-copilot-roles": "enterprise_admin",
    });
    expect(headerActor.authMode).toBe("trusted_headers");
    expect(isInternalFeishuActor(headerActor)).toBe(false);
  });
});
