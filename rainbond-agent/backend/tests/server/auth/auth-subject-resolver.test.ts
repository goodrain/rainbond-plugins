// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { AuthSubjectResolver } from "../../../src/server/auth/auth-subject-resolver";

describe("AuthSubjectResolver", () => {
  it("resolves canonical user subject from a JWT-backed console identity call", async () => {
    const mockMcpClient = {
      initialize: vi.fn(async () => ({
        sessionId: "session_123",
        protocolVersion: "2025-03-26",
      })),
      callTool: vi.fn(async () => ({
        isError: false,
        structuredContent: {
          user_id: "u_1",
          nick_name: "alice",
          real_name: "Alice",
          email: "alice@example.com",
          enterprise_id: "eid_1",
          is_enterprise_admin: false,
        },
        content: [],
      })),
    };

    const resolver = new AuthSubjectResolver(mockMcpClient as any);

    const subject = await resolver.resolveUserJwtSubject({
      authorization: "GRJWT token",
      cookie: "token=jwt-token; sessionid=abc",
      teamName: "team-a",
      regionName: "region-a",
      sourceSystem: "rainbond-ui",
    });

    expect(subject.userId).toBe("u_1");
    expect(subject.username).toBe("alice");
    expect(subject.tenantId).toBe("team-a");
    expect(subject.teamName).toBe("team-a");
    expect(mockMcpClient.initialize).toHaveBeenCalledWith({
      authorization: "GRJWT token",
      cookie: "token=jwt-token; sessionid=abc",
      teamName: "team-a",
      regionName: "region-a",
    });
    expect(mockMcpClient.callTool).toHaveBeenCalledWith(
      "rainbond_get_current_user",
      {}
    );
  });

  it("coerces numeric user_id from MCP into a string subject id", async () => {
    // Regression: production MCP returns user_id as a JSON number (e.g. 3),
    // not a string. Without coercion, downstream strict-equality checks
    // against the VARCHAR-decoded row value ("3") fail and surface as
    // "Session not found" on every subsequent request.
    const mockMcpClient = {
      initialize: vi.fn(async () => ({
        sessionId: "session_xyz",
        protocolVersion: "2025-03-26",
      })),
      callTool: vi.fn(async () => ({
        isError: false,
        structuredContent: {
          user_id: 3,
          nick_name: "yangk",
          real_name: "杨轲",
          email: "yangk@example.com",
          enterprise_id: "eid_x",
          is_enterprise_admin: true,
        },
        content: [],
      })),
    };

    const resolver = new AuthSubjectResolver(mockMcpClient as any);
    const subject = await resolver.resolveUserJwtSubject({
      authorization: "GRJWT token",
      cookie: "token=jwt; sessionid=abc",
      teamName: "team-a",
      regionName: "region-a",
      sourceSystem: "rainbond-ui",
    });

    expect(subject.userId).toBe("3");
    expect(typeof subject.userId).toBe("string");
  });

  it("maps the MCP enterprise administrator flag to subject roles", async () => {
    const mockMcpClient = {
      initialize: vi.fn(async () => ({
        sessionId: "session_admin",
        protocolVersion: "2025-03-26",
      })),
      callTool: vi.fn(async () => ({
        isError: false,
        structuredContent: {
          user_id: 1,
          nick_name: "admin",
          real_name: "",
          email: "admin@example.com",
          enterprise_id: "eid_admin",
          is_enterprise_admin: true,
        },
        content: [],
      })),
    };

    const resolver = new AuthSubjectResolver(mockMcpClient as any);
    const subject = await resolver.resolveUserJwtSubject({
      authorization: "GRJWT admin-token",
      cookie: "token=admin-jwt; sessionid=admin",
      teamName: "team-a",
      regionName: "region-a",
      sourceSystem: "rainbond-ui",
    });

    expect(subject.roles).toContain("enterprise_admin");
  });

  it("single-flights concurrent lookups for the same auth tuple", async () => {
    // Regression: a page load fires several API requests at once; on a cold
    // cache key each used to issue its own rainbond_get_current_user call.
    let resolveTool: (v: unknown) => void = () => {};
    const toolResult = new Promise((resolve) => {
      resolveTool = resolve;
    });
    const mockMcpClient = {
      initialize: vi.fn(async () => ({
        sessionId: "session_sf",
        protocolVersion: "2025-03-26",
      })),
      callTool: vi.fn(() => toolResult),
    };

    const resolver = new AuthSubjectResolver(mockMcpClient as any);
    const context = {
      authorization: "GRJWT singleflight-token",
      cookie: "token=jwt; sessionid=sf",
      teamName: "team-sf",
      regionName: "region-sf",
      sourceSystem: "rainbond-ui",
    };

    const first = resolver.resolveUserJwtSubject(context);
    const second = resolver.resolveUserJwtSubject(context);
    const third = resolver.resolveUserJwtSubject(context);

    resolveTool({
      isError: false,
      structuredContent: { user_id: 7, nick_name: "bob", enterprise_id: "eid_sf" },
      content: [],
    });

    const subjects = await Promise.all([first, second, third]);
    expect(mockMcpClient.callTool).toHaveBeenCalledTimes(1);
    for (const subject of subjects) {
      expect(subject.userId).toBe("7");
    }
  });
});
