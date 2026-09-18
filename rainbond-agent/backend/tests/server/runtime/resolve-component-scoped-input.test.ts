// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { ServerLlmExecutor } from "../../../src/server/runtime/server-llm-executor";

function createExecutor(): any {
  const deps = {
    broker: {} as any,
    eventPublisher: {} as any,
  };
  return new ServerLlmExecutor(deps as any);
}

function buildClient(items: Array<Record<string, unknown>>) {
  return {
    callTool: vi.fn(async (name: string) => {
      if (name === "rainbond_query_components") {
        return { structuredContent: { items } };
      }
      return { structuredContent: {} };
    }),
  };
}

describe("ServerLlmExecutor.resolveComponentScopedInput", () => {
  it("surfaces matched component's service_cname and service_alias when only service_id is provided", async () => {
    const executor = createExecutor();
    const client = buildClient([
      {
        service_id: "afdd02a0a8f84ea7e15bb5d23e620775",
        service_alias: "gr2048ga",
        service_cname: "2048-game",
      },
    ]);

    const result = await executor.resolveComponentScopedInput(
      "rainbond_manage_component_envs",
      {
        enterprise_id: "ent-1",
        app_id: 42,
        service_id: "afdd02a0a8f84ea7e15bb5d23e620775",
      },
      client as any,
      undefined,
      { enterpriseId: "ent-1" } as any
    );

    expect(result.service_id).toBe("afdd02a0a8f84ea7e15bb5d23e620775");
    expect(result.service_cname).toBe("2048-game");
    expect(result.service_alias).toBe("gr2048ga");
  });

  it("does not overwrite an existing service_cname provided by caller", async () => {
    const executor = createExecutor();
    const client = buildClient([
      {
        service_id: "abc123",
        service_alias: "gr-alias",
        service_cname: "lookup-name",
      },
    ]);

    const result = await executor.resolveComponentScopedInput(
      "rainbond_manage_component_envs",
      {
        enterprise_id: "ent-1",
        app_id: 42,
        service_id: "abc123",
        service_cname: "caller-provided-name",
      },
      client as any,
      undefined,
      { enterpriseId: "ent-1" } as any
    );

    expect(result.service_cname).toBe("caller-provided-name");
    expect(result.service_id).toBe("abc123");
  });

  it("populates service_cname from first resolved item in service_ids array when caller did not provide one", async () => {
    const executor = createExecutor();
    const client = {
      callTool: vi.fn(async (_name: string, args: any) => {
        if (args.query === "id-one") {
          return {
            structuredContent: {
              items: [
                {
                  service_id: "id-one",
                  service_alias: "alias-one",
                  service_cname: "first-comp",
                },
              ],
            },
          };
        }
        if (args.query === "id-two") {
          return {
            structuredContent: {
              items: [
                {
                  service_id: "id-two",
                  service_alias: "alias-two",
                  service_cname: "second-comp",
                },
              ],
            },
          };
        }
        return { structuredContent: { items: [] } };
      }),
    };

    const result = await executor.resolveComponentScopedInput(
      "rainbond_operate_app",
      {
        enterprise_id: "ent-1",
        app_id: 42,
        service_ids: ["id-one", "id-two"],
      },
      client as any,
      undefined,
      { enterpriseId: "ent-1" } as any
    );

    expect(result.service_ids).toEqual(["id-one", "id-two"]);
    expect(result.service_cname).toBe("first-comp");
  });

  it("returns the single fuzzy match's cname when no exact match is found", async () => {
    const executor = createExecutor();
    const client = buildClient([
      {
        service_id: "abc123",
        service_alias: "gr-alias",
        service_cname: "Nginx",
      },
    ]);

    // Caller passed a partial / fuzzy name; query_components returned exactly
    // one fuzzy match. Resolve to that single item.
    const result = await executor.resolveComponentScopedInput(
      "rainbond_manage_component_envs",
      {
        enterprise_id: "ent-1",
        app_id: 42,
        service_id: "Ngin",
      },
      client as any,
      undefined,
      { enterpriseId: "ent-1" } as any
    );

    expect(result.service_id).toBe("abc123");
    expect(result.service_cname).toBe("Nginx");
  });

  it("throws an informative error when fuzzy query collides with multiple components", async () => {
    const executor = createExecutor();
    const client = buildClient([
      {
        service_id: "id-mysql",
        service_alias: "gr-mysql",
        service_cname: "数据库主库",
      },
      {
        service_id: "id-redis",
        service_alias: "gr-redis",
        service_cname: "数据库缓存",
      },
    ]);

    await expect(
      executor.resolveComponentScopedInput(
        "rainbond_manage_component_envs",
        {
          enterprise_id: "ent-1",
          app_id: 42,
          service_id: "数据库",
        },
        client as any,
        undefined,
        { enterpriseId: "ent-1" } as any
      )
    ).rejects.toThrow(/匹配到多个组件/);
  });

  it("leaves candidate untouched when query_components returns zero items", async () => {
    const executor = createExecutor();
    const client = buildClient([]);

    const result = await executor.resolveComponentScopedInput(
      "rainbond_manage_component_envs",
      {
        enterprise_id: "ent-1",
        app_id: 42,
        service_id: "unknown-id",
      },
      client as any,
      undefined,
      { enterpriseId: "ent-1" } as any
    );

    expect(result.service_id).toBe("unknown-id");
    expect(result.service_cname).toBeUndefined();
    expect(result.service_alias).toBeUndefined();
  });
});
