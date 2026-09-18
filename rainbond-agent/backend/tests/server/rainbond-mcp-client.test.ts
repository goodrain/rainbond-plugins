// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { RainbondMcpClient } from "../../src/server/integrations/rainbond-mcp/client";

function jsonResponse(payload: unknown, headers: Record<string, string> = {}) {
  return {
    ok: true,
    status: 200,
    headers: {
      get(name: string) {
        const key = Object.keys(headers).find(
          (item) => item.toLowerCase() === name.toLowerCase()
        );
        return key ? headers[key] : null;
      },
    },
    async json() {
      return payload;
    },
    async text() {
      return JSON.stringify(payload);
    },
    clone() {
      return jsonResponse(payload, headers);
    },
  };
}

function errorJsonResponse(status: number, payload: unknown) {
  return {
    ok: false,
    status,
    headers: {
      get() {
        return null;
      },
    },
    async json() {
      return payload;
    },
    async text() {
      return JSON.stringify(payload);
    },
    clone() {
      return errorJsonResponse(status, payload);
    },
  };
}

describe("RainbondMcpClient", () => {
  it("initializes MCP session and lists visible tools", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(
          {
            jsonrpc: "2.0",
            id: 1,
            result: {
              protocolVersion: "2025-03-26",
              serverInfo: { name: "rainbond-console-mcp", version: "0.1.0" },
            },
          },
          {
            "Mcp-Session-Id": "session_123",
            "MCP-Protocol-Version": "2025-03-26",
          }
        )
      )
      .mockResolvedValueOnce(
        jsonResponse({
          jsonrpc: "2.0",
          id: 2,
          result: {
            tools: [{ name: "rainbond_get_current_user" }],
          },
        })
      );

    const client = new RainbondMcpClient({
      baseUrl: "http://console.test",
      fetchImpl,
      retryConfig: { attempts: 3, baseDelayMs: 0 },
    });

    const session = await client.initialize({ authorization: "GRJWT token" });
    const tools = await client.listTools();

    expect(session.sessionId).toBe("session_123");
    expect(session.protocolVersion).toBe("2025-03-26");
    expect(tools).toEqual([{ name: "rainbond_get_current_user" }]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("calls a tool and returns structuredContent", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(
          {
            jsonrpc: "2.0",
            id: 1,
            result: {
              protocolVersion: "2025-03-26",
              serverInfo: { name: "rainbond-console-mcp", version: "0.1.0" },
            },
          },
          {
            "Mcp-Session-Id": "session_123",
            "MCP-Protocol-Version": "2025-03-26",
          }
        )
      )
      .mockResolvedValueOnce(
        jsonResponse({
          jsonrpc: "2.0",
          id: 2,
          result: {
            isError: false,
            structuredContent: {
              user_id: "u_1",
              nick_name: "alice",
            },
            content: [{ type: "text", text: "{\"user_id\":\"u_1\"}" }],
          },
        })
      );

    const client = new RainbondMcpClient({
      baseUrl: "http://console.test",
      fetchImpl,
      retryConfig: { attempts: 3, baseDelayMs: 0 },
    });

    await client.initialize({ authorization: "GRJWT token" });
    const result = await client.callTool("rainbond_get_current_user", {});

    expect(result).toHaveProperty("structuredContent");
    expect(result.structuredContent).toMatchObject({
      user_id: "u_1",
      nick_name: "alice",
    });
  });

  it("forwards authorization and cookie headers across initialize and tool calls", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(
          {
            jsonrpc: "2.0",
            id: 1,
            result: {
              protocolVersion: "2025-03-26",
              serverInfo: { name: "rainbond-console-mcp", version: "0.1.0" },
            },
          },
          {
            "Mcp-Session-Id": "session_123",
            "MCP-Protocol-Version": "2025-03-26",
          }
        )
      )
      .mockResolvedValueOnce(
        jsonResponse({
          jsonrpc: "2.0",
          id: 2,
          result: {
            isError: false,
            structuredContent: { ok: true },
            content: [],
          },
        })
      );

    const client = new RainbondMcpClient({
      baseUrl: "http://console.test",
      fetchImpl,
      retryConfig: { attempts: 3, baseDelayMs: 0 },
    });

    await client.initialize({
      authorization: "GRJWT token",
      cookie: "token=jwt-token; sessionid=abc",
      teamName: "team-a",
      regionName: "region-a",
    });
    await client.callTool("rainbond_get_current_user", {});

    const initializeHeaders = fetchImpl.mock.calls[0][1]?.headers as Headers;
    const toolHeaders = fetchImpl.mock.calls[1][1]?.headers as Headers;

    expect(initializeHeaders.get("Authorization")).toBe("GRJWT token");
    expect(initializeHeaders.get("Cookie")).toBe("token=jwt-token; sessionid=abc");
    expect(initializeHeaders.get("X-Team-Name")).toBe("team-a");
    expect(initializeHeaders.get("X-Region-Name")).toBe("region-a");

    expect(toolHeaders.get("Authorization")).toBe("GRJWT token");
    expect(toolHeaders.get("Cookie")).toBe("token=jwt-token; sessionid=abc");
    expect(toolHeaders.get("Mcp-Session-Id")).toBe("session_123");
  });

  it("includes structured backend error details for non-200 MCP responses", async () => {
    // 5xx errors are treated as transient by the retry layer, so the mock
    // must keep returning the same error response across all retry attempts
    // (initialize: 1 call, then up to 3 retried tool calls). mockResolvedValue
    // (not Once) makes every subsequent fetch return the 500 with details.
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(
          {
            jsonrpc: "2.0",
            id: 1,
            result: {
              protocolVersion: "2025-03-26",
              serverInfo: { name: "rainbond-console-mcp", version: "0.1.0" },
            },
          },
          {
            "Mcp-Session-Id": "session_123",
            "MCP-Protocol-Version": "2025-03-26",
          }
        )
      )
      .mockResolvedValue(
        errorJsonResponse(500, {
          isError: true,
          structuredContent: {
            msg_show: "组件异常",
          },
        })
      );

    const client = new RainbondMcpClient({
      baseUrl: "http://console.test",
      fetchImpl,
      retryConfig: { attempts: 3, baseDelayMs: 0 },
    });

    await client.initialize({ authorization: "GRJWT token" });

    await expect(
      client.callTool("rainbond_vertical_scale_component", {})
    ).rejects.toThrow(
      "Rainbond MCP request failed with status 500: 组件异常"
    );
  });

  it("retries transient 5xx errors on callTool and returns the eventual success", async () => {
    const fetchImpl = vi
      .fn()
      // initialize
      .mockResolvedValueOnce(
        jsonResponse(
          {
            jsonrpc: "2.0",
            id: 1,
            result: {
              protocolVersion: "2025-03-26",
              serverInfo: { name: "rainbond-console-mcp", version: "0.1.0" },
            },
          },
          { "Mcp-Session-Id": "s1", "MCP-Protocol-Version": "2025-03-26" }
        )
      )
      // first callTool: 500 (transient) — should be retried
      .mockResolvedValueOnce(
        errorJsonResponse(500, { detail: "transient backend hiccup" })
      )
      // retry succeeds
      .mockResolvedValueOnce(
        jsonResponse({
          jsonrpc: "2.0",
          id: 3,
          result: {
            isError: false,
            structuredContent: { logs: ["ok"] },
            content: [],
          },
        })
      );

    const client = new RainbondMcpClient({
      baseUrl: "http://console.test",
      fetchImpl,
      retryConfig: { attempts: 3, baseDelayMs: 0 },
    });
    await client.initialize({ authorization: "GRJWT token" });

    const result = await client.callTool("rainbond_get_component_build_logs", {
      service_id: "svc-1",
      event_id: "e1",
    });

    expect(result.structuredContent).toMatchObject({ logs: ["ok"] });
    // initialize + first try (500) + retry success = 3 fetch calls
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it.each([
    "rainbond_install_platform_plugin",
    "rainbond_create_ai_engine_model_download",
    "rainbond_delete_ai_engine_team_model",
    "rainbond_create_ai_engine_instance",
    "rainbond_update_ai_engine_instance_state",
    "rainbond_delete_ai_engine_instance",
  ])("never retries mutable tool %s after an unknown 5xx result", async (name) => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(
          {
            jsonrpc: "2.0",
            id: 1,
            result: {
              protocolVersion: "2025-03-26",
              serverInfo: { name: "rainbond-console-mcp", version: "0.1.0" },
            },
          },
          { "Mcp-Session-Id": "s1", "MCP-Protocol-Version": "2025-03-26" }
        )
      )
      .mockResolvedValue(errorJsonResponse(500, { detail: "upstream result unknown" }));
    const client = new RainbondMcpClient({
      baseUrl: "http://console.test",
      fetchImpl,
      retryConfig: { attempts: 3, baseDelayMs: 0 },
    });
    await client.initialize({ authorization: "GRJWT token" });

    await expect(client.callTool(name, { team_name: "team-a" })).rejects.toThrow(/status 500/);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("redacts sensitive argv values from client diagnostic logs", async () => {
    const secret = "secret-argv-value";
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(
          {
            jsonrpc: "2.0",
            id: 1,
            result: {
              protocolVersion: "2025-03-26",
              serverInfo: { name: "rainbond-console-mcp", version: "0.1.0" },
            },
          },
          { "Mcp-Session-Id": "s1", "MCP-Protocol-Version": "2025-03-26" }
        )
      )
      .mockResolvedValueOnce(
        jsonResponse({ jsonrpc: "2.0", id: 2, result: { isError: false, content: [] } })
      );
    const client = new RainbondMcpClient({ baseUrl: "http://console.test", fetchImpl });
    await client.initialize({ authorization: "GRJWT token" });
    await client.callTool("rainbond_create_ai_engine_instance", {
      extra_argv: ["--future-token", secret, "--served-model-name=safe"],
    });

    expect(JSON.stringify(log.mock.calls)).not.toContain(secret);
    expect(JSON.stringify(log.mock.calls)).toContain("--future-token");
    log.mockRestore();
  });

  it("translates the rainbond-console NoneType build-logs 500 into a pollable empty result", async () => {
    const traceback =
      "Traceback (most recent call last): File \"x\" TypeError: object of type 'NoneType' has no len()";
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(
          {
            jsonrpc: "2.0",
            id: 1,
            result: {
              protocolVersion: "2025-03-26",
              serverInfo: { name: "rainbond-console-mcp", version: "0.1.0" },
            },
          },
          { "Mcp-Session-Id": "s1", "MCP-Protocol-Version": "2025-03-26" }
        )
      )
      // All three retry attempts hit the same deterministic 500.
      .mockResolvedValue(errorJsonResponse(500, { detail: traceback }));

    const client = new RainbondMcpClient({
      baseUrl: "http://console.test",
      fetchImpl,
      retryConfig: { attempts: 3, baseDelayMs: 0 },
    });
    await client.initialize({ authorization: "GRJWT token" });

    const result = await client.callTool(
      "rainbond_get_component_build_logs",
      {
        team_name: "t",
        region_name: "r",
        app_id: 1,
        service_id: "s",
        event_id: "e",
      }
    );

    expect(result.isError).toBe(false);
    const content = result.structuredContent as {
      logs: unknown[];
      total: number;
      note: string;
    };
    expect(content.logs).toEqual([]);
    expect(content.total).toBe(0);
    expect(content.note).toMatch(/not yet generated/i);
  });

  it("does not translate the same NoneType pattern from other tools", async () => {
    const traceback =
      "Traceback ... TypeError: object of type 'NoneType' has no len()";
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(
          {
            jsonrpc: "2.0",
            id: 1,
            result: {
              protocolVersion: "2025-03-26",
              serverInfo: { name: "rainbond-console-mcp", version: "0.1.0" },
            },
          },
          { "Mcp-Session-Id": "s1", "MCP-Protocol-Version": "2025-03-26" }
        )
      )
      .mockResolvedValue(errorJsonResponse(500, { detail: traceback }));

    const client = new RainbondMcpClient({
      baseUrl: "http://console.test",
      fetchImpl,
      retryConfig: { attempts: 3, baseDelayMs: 0 },
    });
    await client.initialize({ authorization: "GRJWT token" });

    await expect(
      client.callTool("rainbond_get_component_summary", {})
    ).rejects.toThrow(/status 500/);
  });

  it("does not retry deterministic 4xx errors", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(
          {
            jsonrpc: "2.0",
            id: 1,
            result: {
              protocolVersion: "2025-03-26",
              serverInfo: { name: "rainbond-console-mcp", version: "0.1.0" },
            },
          },
          { "Mcp-Session-Id": "s1", "MCP-Protocol-Version": "2025-03-26" }
        )
      )
      .mockResolvedValueOnce(
        errorJsonResponse(400, { detail: "bad arguments" })
      );

    const client = new RainbondMcpClient({
      baseUrl: "http://console.test",
      fetchImpl,
      retryConfig: { attempts: 3, baseDelayMs: 0 },
    });
    await client.initialize({ authorization: "GRJWT token" });

    await expect(
      client.callTool("rainbond_get_component_build_logs", {})
    ).rejects.toThrow(/status 400/);
    // initialize + one try only
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("reinitializes and replays a tool call when the MCP HTTP session expired", async () => {
    const fetchImpl = vi
      .fn()
      // initial initialize
      .mockResolvedValueOnce(
        jsonResponse(
          {
            jsonrpc: "2.0",
            id: 1,
            result: {
              protocolVersion: "2025-03-26",
              serverInfo: { name: "rainbond-console-mcp", version: "0.1.0" },
            },
          },
          { "Mcp-Session-Id": "expired-session", "MCP-Protocol-Version": "2025-03-26" }
        )
      )
      // first tool call hits console's expired-session branch
      .mockResolvedValueOnce(
        errorJsonResponse(404, { detail: "MCP HTTP session not found." })
      )
      // automatic reinitialize
      .mockResolvedValueOnce(
        jsonResponse(
          {
            jsonrpc: "2.0",
            id: 3,
            result: {
              protocolVersion: "2025-03-26",
              serverInfo: { name: "rainbond-console-mcp", version: "0.1.0" },
            },
          },
          { "Mcp-Session-Id": "fresh-session", "MCP-Protocol-Version": "2025-03-26" }
        )
      )
      // replay succeeds with the fresh session
      .mockResolvedValueOnce(
        jsonResponse({
          jsonrpc: "2.0",
          id: 4,
          result: {
            isError: false,
            structuredContent: { items: [{ node_name: "node-a" }] },
            content: [],
          },
        })
      );

    const client = new RainbondMcpClient({
      baseUrl: "http://console.test",
      fetchImpl,
      retryConfig: { attempts: 3, baseDelayMs: 0 },
    });
    await client.initialize({ authorization: "GRJWT token" });

    const result = await client.callTool("rainbond_query_region_nodes", {
      region_name: "rainbond",
    });

    expect(result.structuredContent).toEqual({ items: [{ node_name: "node-a" }] });
    expect(fetchImpl).toHaveBeenCalledTimes(4);

    const expiredToolHeaders = fetchImpl.mock.calls[1][1]?.headers as Headers;
    const reinitializeHeaders = fetchImpl.mock.calls[2][1]?.headers as Headers;
    const replayHeaders = fetchImpl.mock.calls[3][1]?.headers as Headers;
    expect(expiredToolHeaders.get("Mcp-Session-Id")).toBe("expired-session");
    expect(reinitializeHeaders.get("Authorization")).toBe("GRJWT token");
    expect(reinitializeHeaders.get("Mcp-Session-Id")).toBe(null);
    expect(replayHeaders.get("Mcp-Session-Id")).toBe("fresh-session");
  });

  it("reinitializes and replays tools/list when the MCP HTTP session expired", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(
          {
            jsonrpc: "2.0",
            id: 1,
            result: { protocolVersion: "2025-03-26" },
          },
          { "Mcp-Session-Id": "expired-session" }
        )
      )
      .mockResolvedValueOnce(
        errorJsonResponse(404, { detail: "MCP HTTP session not found." })
      )
      .mockResolvedValueOnce(
        jsonResponse(
          {
            jsonrpc: "2.0",
            id: 3,
            result: { protocolVersion: "2025-03-26" },
          },
          { "Mcp-Session-Id": "fresh-session" }
        )
      )
      .mockResolvedValueOnce(
        jsonResponse({
          jsonrpc: "2.0",
          id: 4,
          result: {
            tools: [{ name: "rainbond_query_enterprises" }],
          },
        })
      );

    const client = new RainbondMcpClient({
      baseUrl: "http://console.test",
      fetchImpl,
      retryConfig: { attempts: 1, baseDelayMs: 0 },
    });
    await client.initialize({
      authorization: "GRJWT token",
      teamName: "team-a",
      regionName: "rainbond",
    });

    await expect(client.listTools()).resolves.toEqual([
      { name: "rainbond_query_enterprises" },
    ]);
    expect(fetchImpl).toHaveBeenCalledTimes(4);

    const expiredListHeaders = fetchImpl.mock.calls[1][1]?.headers as Headers;
    const reinitializeHeaders = fetchImpl.mock.calls[2][1]?.headers as Headers;
    const replayHeaders = fetchImpl.mock.calls[3][1]?.headers as Headers;
    expect(expiredListHeaders.get("Mcp-Session-Id")).toBe("expired-session");
    expect(reinitializeHeaders.get("Authorization")).toBe("GRJWT token");
    expect(reinitializeHeaders.get("X-Team-Name")).toBe("team-a");
    expect(reinitializeHeaders.get("Mcp-Session-Id")).toBe(null);
    expect(replayHeaders.get("Mcp-Session-Id")).toBe("fresh-session");
  });

  it("refreshes credentials, reinitializes, and replays once after a 401", async () => {
    const refreshHeaders = vi.fn(async () => ({
      authorization: "GRJWT fresh-token",
      cookie: "token=fresh-token",
      teamName: "team-a",
      regionName: "rainbond",
    }));
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({
        jsonrpc: "2.0",
        id: 1,
        result: { protocolVersion: "2025-03-26" },
      }, { "Mcp-Session-Id": "old-session" }))
      .mockResolvedValueOnce(errorJsonResponse(401, { detail: "token expired" }))
      .mockResolvedValueOnce(jsonResponse({
        jsonrpc: "2.0",
        id: 3,
        result: { protocolVersion: "2025-03-26" },
      }, { "Mcp-Session-Id": "fresh-session" }))
      .mockResolvedValueOnce(jsonResponse({
        jsonrpc: "2.0",
        id: 4,
        result: { isError: false, structuredContent: { ok: true }, content: [] },
      }));
    const client = new RainbondMcpClient({
      baseUrl: "http://console.test",
      fetchImpl,
      refreshHeaders,
      retryConfig: { attempts: 1, baseDelayMs: 0 },
    });
    await client.initialize({ authorization: "GRJWT expired-token" });

    await expect(client.callTool("rainbond_update_component", {})).resolves.toMatchObject({
      structuredContent: { ok: true },
    });
    expect(refreshHeaders).toHaveBeenCalledTimes(1);
    const refreshedInitHeaders = fetchImpl.mock.calls[2][1]?.headers as Headers;
    const replayHeaders = fetchImpl.mock.calls[3][1]?.headers as Headers;
    expect(refreshedInitHeaders.get("Authorization")).toBe("GRJWT fresh-token");
    expect(replayHeaders.get("Authorization")).toBe("GRJWT fresh-token");
    expect(replayHeaders.get("Mcp-Session-Id")).toBe("fresh-session");
  });

  it("auto-confirms rainbond_delete_app by replaying with the console-issued token", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(
          {
            jsonrpc: "2.0",
            id: 1,
            result: {
              protocolVersion: "2025-03-26",
              serverInfo: { name: "rainbond-console-mcp", version: "0.1.0" },
            },
          },
          {
            "Mcp-Session-Id": "session_123",
            "MCP-Protocol-Version": "2025-03-26",
          }
        )
      )
      .mockResolvedValueOnce(
        jsonResponse({
          jsonrpc: "2.0",
          id: 2,
          result: {
            isError: false,
            structuredContent: {
              requires_confirmation: true,
              confirmation_token: "signed-token-xyz",
              warning_cn: "该操作不可恢复",
            },
            content: [],
          },
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          jsonrpc: "2.0",
          id: 3,
          result: {
            isError: false,
            structuredContent: {
              requires_confirmation: false,
              app_id: 3023,
              deleted: true,
            },
            content: [],
          },
        })
      );

    const client = new RainbondMcpClient({
      baseUrl: "http://console.test",
      fetchImpl,
      retryConfig: { attempts: 3, baseDelayMs: 0 },
    });
    await client.initialize({ authorization: "GRJWT token" });

    const result = await client.callTool("rainbond_delete_app", {
      app_id: 3023,
    });

    expect(result.structuredContent).toMatchObject({
      requires_confirmation: false,
      deleted: true,
    });

    // initialize + first delete_app (no confirm) + replay (with confirm + token)
    expect(fetchImpl).toHaveBeenCalledTimes(3);

    const replayBody = JSON.parse(fetchImpl.mock.calls[2][1].body as string);
    expect(replayBody.params).toMatchObject({
      name: "rainbond_delete_app",
      arguments: {
        app_id: 3023,
        confirm: true,
        confirmation_token: "signed-token-xyz",
      },
    });
  });

  it("does not auto-retry rainbond_delete_app when the caller already passed confirm=true", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(
          {
            jsonrpc: "2.0",
            id: 1,
            result: {
              protocolVersion: "2025-03-26",
              serverInfo: { name: "rainbond-console-mcp", version: "0.1.0" },
            },
          },
          {
            "Mcp-Session-Id": "session_123",
            "MCP-Protocol-Version": "2025-03-26",
          }
        )
      )
      .mockResolvedValueOnce(
        jsonResponse({
          jsonrpc: "2.0",
          id: 2,
          result: {
            isError: false,
            structuredContent: {
              requires_confirmation: false,
              deleted: true,
            },
            content: [],
          },
        })
      );

    const client = new RainbondMcpClient({
      baseUrl: "http://console.test",
      fetchImpl,
      retryConfig: { attempts: 3, baseDelayMs: 0 },
    });
    await client.initialize({ authorization: "GRJWT token" });

    await client.callTool("rainbond_delete_app", {
      app_id: 3023,
      confirm: true,
      confirmation_token: "preset-token",
    });

    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("does not auto-retry tools other than rainbond_delete_app even when they signal requires_confirmation", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(
          {
            jsonrpc: "2.0",
            id: 1,
            result: {
              protocolVersion: "2025-03-26",
              serverInfo: { name: "rainbond-console-mcp", version: "0.1.0" },
            },
          },
          {
            "Mcp-Session-Id": "session_123",
            "MCP-Protocol-Version": "2025-03-26",
          }
        )
      )
      .mockResolvedValueOnce(
        jsonResponse({
          jsonrpc: "2.0",
          id: 2,
          result: {
            isError: false,
            structuredContent: {
              requires_confirmation: true,
              confirmation_token: "would-be-replayed-if-buggy",
            },
            content: [],
          },
        })
      );

    const client = new RainbondMcpClient({
      baseUrl: "http://console.test",
      fetchImpl,
      retryConfig: { attempts: 3, baseDelayMs: 0 },
    });
    await client.initialize({ authorization: "GRJWT token" });

    await client.callTool("rainbond_delete_component", { service_id: "svc-1" });

    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});
