// @vitest-environment node
import { describe, expect, it } from "vitest";
import { parseRequestActor } from "../../../src/server/auth/request-context";
import { SHARED_SESSION_TENANT_ID } from "../../../src/shared/session-scope";

describe("parseRequestActor", () => {
  it("preserves enterprise scope from trusted Console headers", () => {
    expect(
      parseRequestActor({
        "x-copilot-user-id": "1",
        "x-copilot-username": "admin",
        "x-copilot-roles": "enterprise_admin",
        "x-copilot-enterprise-id": "enterprise-1",
      })
    ).toMatchObject({
      tenantId: SHARED_SESSION_TENANT_ID,
      enterpriseId: "enterprise-1",
      authMode: "trusted_headers",
    });
  });

  it("pins tenantId to the shared session scope and keeps team-name on tenantName for ops-mode headers", () => {
    const actor = parseRequestActor({
      "x-copilot-tenant-id": "t_123",
      "x-copilot-user-id": "u_456",
      "x-copilot-username": "alice",
      "x-copilot-source-system": "ops-console",
      "x-copilot-roles": "app_admin,app_operator",
    });

    // tenantId is always the shared session scope — see src/shared/session-scope.ts.
    expect(actor.tenantId).toBe(SHARED_SESSION_TENANT_ID);
    expect(actor.userId).toBe("u_456");
    expect(actor.username).toBe("alice");
    expect(actor.sourceSystem).toBe("ops-console");
    expect(actor.roles).toEqual(["app_admin", "app_operator"]);
  });

  it("leaves user identity unresolved in browser JWT mode while preserving the team name for display", () => {
    const actor = parseRequestActor({
      authorization: "GRJWT token",
      cookie: "token=jwt-token; sessionid=abc",
      "x-team-name": "team-a",
      "x-region-name": "region-a",
    });

    expect(actor).toMatchObject({
      tenantId: SHARED_SESSION_TENANT_ID,
      tenantName: "team-a",
      regionName: "region-a",
      userId: "",
      username: "",
      sourceSystem: "local-client",
      roles: [],
      authorization: "GRJWT token",
      cookie: "token=jwt-token; sessionid=abc",
    });
  });

  it("prefers X-Original-Authorization as the user JWT when a new console proxies the request", () => {
    const actor = parseRequestActor({
      authorization: "region-token",
      "x-original-authorization": "GRJWT user-token",
      cookie: "token=jwt-token",
    });

    expect(actor.authorization).toBe("GRJWT user-token");
  });

  it("still surfaces the team name on tenantName when the UI uses the underscore header form", () => {
    // Regression: the Rainbond UI sends X_TEAM_NAME / X_REGION_NAME
    // (underscore) directly via fetch. Node lowercases header names but
    // keeps underscores, so a lookup of "x-team-name" used to miss and
    // tenantName collapsed to undefined. tenantId is pinned regardless.
    const actor = parseRequestActor({
      authorization: "GRJWT token",
      cookie: "token=jwt-token",
      x_team_name: "team-a",
      x_region_name: "region-a",
    });

    expect(actor.tenantId).toBe(SHARED_SESSION_TENANT_ID);
    expect(actor.regionName).toBe("region-a");
    expect(actor.tenantName).toBe("team-a");
  });
});
