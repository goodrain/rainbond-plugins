import { describe, expect, it } from "vitest";
import { buildMcpSessionHeaders } from "../../../src/server/http.js";

describe("MCP session headers", () => {
  const credentials = {
    authorization: "GRJWT delegated",
    cookie: "token=delegated",
  };

  it("does not inject legacy team or region scope for internal Feishu calls", () => {
    expect(buildMcpSessionHeaders({
      actor: {
        tenantId: "shared",
        userId: "u-1",
        sourceSystem: "feishu",
        authMode: "internal",
        tenantName: "legacy-actor-team",
        regionName: "legacy-actor-region",
      },
      session: {
        teamName: "legacy-session-team",
        context: { region_name: "legacy-session-region" },
      },
      credentials,
    })).toEqual(credentials);
  });

  it("preserves the existing scoped headers for Web calls", () => {
    expect(buildMcpSessionHeaders({
      actor: {
        tenantId: "team-a",
        userId: "u-1",
        sourceSystem: "rainbond-ui",
        authMode: "user_jwt",
        regionName: "actor-region",
      },
      session: {
        teamName: "session-team",
        context: { region_name: "session-region" },
      },
      credentials,
    })).toEqual({
      ...credentials,
      teamName: "session-team",
      regionName: "session-region",
    });
  });

  it("preserves authorization-only credentials for Web calls", () => {
    expect(buildMcpSessionHeaders({
      actor: {
        tenantId: "team-a",
        userId: "u-1",
        sourceSystem: "rainbond-ui",
        authMode: "user_jwt",
      },
      session: {
        teamName: "session-team",
        context: { region_name: "session-region" },
      },
      credentials: {
        authorization: "GRJWT delegated",
      },
    })).toEqual({
      authorization: "GRJWT delegated",
      teamName: "session-team",
      regionName: "session-region",
    });
  });
});
