import { describe, expect, it, vi } from "vitest";
import type { RequestActor } from "../../../src/shared/types.js";
import { createOptionalKubernetesQueryClient } from "../../../src/server/http.js";

describe("optional Kubernetes query client", () => {
  const webAdmin: RequestActor = {
    tenantId: "t1",
    userId: "u1",
    username: "admin",
    enterpriseId: "e1",
    roles: ["enterprise_admin"],
    sourceSystem: "local-client",
  };

  it("keeps the Console catalog when Kubernetes runtime creation fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const delegate = {
      listTools: vi.fn(async () => [
        { name: "rainbond_query_enterprises", inputSchema: { type: "object" } },
      ]),
      getAvailability: vi.fn(async () => ({
        consoleMcp: { status: "available" as const },
      })),
      callTool: vi.fn(),
    };

    const client = createOptionalKubernetesQueryClient({
      delegate,
      actor: webAdmin,
      getRuntime: () => {
        throw new Error("missing encryption key secret=private");
      },
    });

    await expect(client.listTools()).resolves.toEqual([
      expect.objectContaining({ name: "rainbond_query_enterprises" }),
    ]);
    await expect(client.getAvailability?.()).resolves.toEqual({
      consoleMcp: { status: "available" },
    });
    expect(warn).toHaveBeenCalledWith(
      "[mcp-catalog] Kubernetes runtime unavailable",
      {
        phase: "kubernetes_runtime",
        errorCode: "unknown",
        sourceSystem: "local-client",
        enterpriseAdmin: true,
      }
    );
    expect(JSON.stringify(warn.mock.calls)).not.toContain("secret=private");
    warn.mockRestore();
  });

  it("keeps the Feishu scope boundary when Kubernetes runtime is unavailable", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const delegate = {
      listTools: vi.fn(async () => [
        { name: "rainbond_query_enterprises", inputSchema: { type: "object" } },
        { name: "rainbond_exec", inputSchema: { type: "object" } },
      ]),
      callTool: vi.fn(),
    };

    const client = createOptionalKubernetesQueryClient({
      delegate,
      actor: {
        ...webAdmin,
        authMode: "internal",
        sourceSystem: "feishu",
      },
      getRuntime: () => {
        throw new Error("missing encryption key secret=private");
      },
    });

    await expect(client.listTools()).resolves.toEqual([
      expect.objectContaining({ name: "rainbond_query_enterprises" }),
    ]);
    expect(JSON.stringify(warn.mock.calls)).not.toContain("secret=private");
    warn.mockRestore();
  });
});
