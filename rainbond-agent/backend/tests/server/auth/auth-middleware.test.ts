// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import {
  getRequestActor,
  resolveRequestActor,
} from "../../../src/server/auth/auth-middleware";
import { SHARED_SESSION_TENANT_ID } from "../../../src/shared/session-scope";

describe("auth middleware", () => {
  it("keeps trusted server-side actor identity without resolving via MCP", async () => {
    const resolver = {
      resolveUserJwtSubject: vi.fn(),
    };

    const actor = await resolveRequestActor(
      {
        headers: {
          "x-copilot-tenant-id": "t_123",
          "x-copilot-user-id": "u_456",
          "x-copilot-username": "alice",
          "x-copilot-source-system": "ops-console",
        },
      },
      resolver as any
    );

    expect(actor.actor).toMatchObject({
      tenantId: SHARED_SESSION_TENANT_ID,
      userId: "u_456",
      username: "alice",
    });
    expect(resolver.resolveUserJwtSubject).not.toHaveBeenCalled();
  });

  it("resolves canonical actor from JWT context when browser identity is unresolved", async () => {
    const resolver = {
      resolveUserJwtSubject: vi.fn(async () => ({
        authMode: "user_jwt",
        userId: "u_1",
        username: "alice",
        enterpriseId: "eid_1",
        tenantId: "team-a",
        teamName: "team-a",
        sourceSystem: "rainbond-ui",
        roles: [],
      })),
    };

    const actor = await resolveRequestActor(
      {
        headers: {
          authorization: "GRJWT token",
          cookie: "token=jwt-token; sessionid=abc",
          "x-team-name": "team-a",
          "x-region-name": "region-a",
          "x-copilot-source-system": "rainbond-ui",
        },
      },
      resolver as any
    );

    expect(actor.actor).toMatchObject({
      tenantId: SHARED_SESSION_TENANT_ID,
      tenantName: "team-a",
      userId: "u_1",
      username: "alice",
      sourceSystem: "rainbond-ui",
      authorization: "GRJWT token",
      cookie: "token=jwt-token; sessionid=abc",
    });
    expect(resolver.resolveUserJwtSubject).toHaveBeenCalledWith({
      mode: "user_jwt",
      authorization: "GRJWT token",
      cookie: "token=jwt-token; sessionid=abc",
      teamName: "team-a",
      regionName: "region-a",
      sourceSystem: "rainbond-ui",
    });
  });

  it("uses original user authorization when console proxy rewrites Authorization to region token", async () => {
    const resolver = {
      resolveUserJwtSubject: vi.fn(async () => ({
        authMode: "user_jwt",
        userId: "u_1",
        username: "alice",
        enterpriseId: "eid_1",
        tenantId: "team-a",
        teamName: "team-a",
        sourceSystem: "rainbond-ui",
        roles: ["enterprise_admin"],
      })),
    };

    const actor = await resolveRequestActor(
      {
        headers: {
          authorization: "region-token",
          "x-original-authorization": "GRJWT user-token",
          cookie: "token=user-token; sessionid=abc",
          "x-team-name": "team-a",
          "x-region-name": "region-a",
          "x-copilot-source-system": "rainbond-ui",
        },
      },
      resolver as any
    );

    expect(resolver.resolveUserJwtSubject).toHaveBeenCalledWith({
      mode: "user_jwt",
      authorization: "GRJWT user-token",
      cookie: "token=user-token; sessionid=abc",
      teamName: "team-a",
      regionName: "region-a",
      sourceSystem: "rainbond-ui",
    });
    expect(actor.actor).toMatchObject({
      userId: "u_1",
      username: "alice",
      authorization: "GRJWT user-token",
      cookie: "token=user-token; sessionid=abc",
      regionName: "region-a",
      roles: ["enterprise_admin"],
    });
  });

  it("resolves with authorization alone when the cookie is missing", async () => {
    const resolver = {
      resolveUserJwtSubject: vi.fn(async () => ({
        authMode: "user_jwt",
        userId: "u_1",
        username: "alice",
        tenantId: "team-a",
        teamName: "team-a",
        sourceSystem: "rainbond-ui",
        roles: [],
      })),
    };

    const actor = await resolveRequestActor(
      {
        headers: {
          authorization: "GRJWT token",
          "x-team-name": "team-a",
          "x-region-name": "region-a",
        },
      },
      resolver as any
    );

    expect(actor.actor).toMatchObject({ userId: "u_1", username: "alice" });
    expect(resolver.resolveUserJwtSubject).toHaveBeenCalledWith(
      expect.objectContaining({
        authorization: "GRJWT token",
        cookie: undefined,
      })
    );
  });

  it("getRequestActor returns the transport-level candidate actor only", () => {
    const actor = getRequestActor({
      headers: {
        authorization: "GRJWT token",
        cookie: "token=jwt-token; sessionid=abc",
        "x-team-name": "team-a",
      },
    });

    expect(actor).toMatchObject({
      tenantId: SHARED_SESSION_TENANT_ID,
      tenantName: "team-a",
      userId: "",
      username: "",
      authorization: "GRJWT token",
      cookie: "token=jwt-token; sessionid=abc",
    });
  });
});
