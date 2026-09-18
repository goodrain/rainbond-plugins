// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { createConsoleGroupDelegatedMcpCredentialProvider } from "./service-mcp-credential-provider.js";

describe("group delegated MCP credentials", () => {
  it("sends only the server-validated group grant fields to Console", async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({
      data: { bean: { authorization: "GRJWT delegated", cookie: "token=delegated" } },
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    const provider = createConsoleGroupDelegatedMcpCredentialProvider({
      consoleBaseUrl: "http://console",
      fetchImpl: fetchImpl as typeof fetch,
      callerCredentialsProvider: async () => ({ authorization: "GRJWT service", cookie: "token=service" }),
    });
    await expect(provider({
      enterpriseId: "eid",
      userId: "7",
      groupDelegation: {
        groupPolicyId: "policy-1",
        memberGrantId: "grant-1",
        delegatedByUserId: "1",
        policyRevision: 3,
      },
    })).resolves.toEqual({ authorization: "GRJWT delegated", cookie: "token=delegated" });
    expect(fetchImpl).toHaveBeenCalledWith(
      "http://console/console/internal/agent-mcp-credentials/group-delegated",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          enterprise_id: "eid",
          operator_user_id: "7",
          delegated_by_user_id: "1",
          group_policy_id: "policy-1",
          member_grant_id: "grant-1",
          policy_revision: 3,
        }),
      })
    );
  });
});
