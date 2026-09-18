import { describe, expect, it, vi } from "vitest";
import {
  buildServiceMcpCredentialsFromRuntimeBean,
  createConsoleAgentServiceMcpCredentialProvider,
  createConsoleDelegatedMcpCredentialProvider,
  createConsoleServiceMcpCredentialProvider,
} from "../../src/server/runtime/service-mcp-credential-provider.js";

describe("service mcp credential provider", () => {
  it("builds credentials from Console runtime bean", () => {
    expect(
      buildServiceMcpCredentialsFromRuntimeBean({
        authorization: "GRJWT token",
        cookie: "token=token",
      })
    ).toEqual({
      authorization: "GRJWT token",
      cookie: "token=token",
    });
  });

  it("returns null without issuing a request when no enterpriseId is supplied", async () => {
    const fetchImpl = vi.fn() as any;
    const provider = createConsoleServiceMcpCredentialProvider({
      consoleBaseUrl: "http://console:7070",
      fetchImpl,
    });

    await expect(provider()).resolves.toBeNull();
    await expect(provider({ enterpriseId: "  " })).resolves.toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("uses the original internal runtime contract and caches credentials", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        data: {
          bean: {
            authorization: "GRJWT runtime-token",
            cookie: "token=runtime-token",
          },
        },
      }),
    })) as any;
    const provider = createConsoleServiceMcpCredentialProvider({
      consoleBaseUrl: "http://console:7070/",
      fetchImpl,
      cacheTtlMs: 60_000,
    });

    await expect(provider({ enterpriseId: "ent-1" })).resolves.toEqual({
      authorization: "GRJWT runtime-token",
      cookie: "token=runtime-token",
    });
    await expect(provider({ enterpriseId: "ent-1" })).resolves.toEqual({
      authorization: "GRJWT runtime-token",
      cookie: "token=runtime-token",
    });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][0]).toBe(
      "http://console:7070/console/internal/agent-mcp-credentials/runtime"
    );
    expect(fetchImpl.mock.calls[0][1].headers["X-Internal-Token"]).toBe("ent-1");
    expect(fetchImpl.mock.calls[0][1].headers.Authorization).toBeUndefined();
    expect(fetchImpl.mock.calls[0][1].headers.Cookie).toBeUndefined();
  });

  it("returns null when Console response is missing credentials", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => ({ data: { bean: {} } }),
    })) as any;
    const provider = createConsoleServiceMcpCredentialProvider({
      consoleBaseUrl: "http://console:7070",
      fetchImpl,
    });

    await expect(provider({ enterpriseId: "ent-1" })).resolves.toBeNull();
  });

  it("obtains a short-lived purpose-bound service identity from Console", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        data: {
          bean: {
            authorization: "GRJWT short-service-token",
            cookie: "token=short-service-token",
          },
        },
      }),
    })) as any;
    const provider = createConsoleAgentServiceMcpCredentialProvider({
      consoleBaseUrl: "http://console:7070/",
      fetchImpl,
    });

    await expect(provider({ enterpriseId: "ent-1" })).resolves.toEqual({
      authorization: "GRJWT short-service-token",
      cookie: "token=short-service-token",
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      "http://console:7070/console/internal/agent-mcp-credentials/service",
      expect.objectContaining({
        method: "GET",
        headers: expect.objectContaining({ "X-Internal-Token": "ent-1" }),
      })
    );
  });

  it("bypasses cached Feishu credentials when a refresh is forced", async () => {
    let token = 0;
    const fetchImpl = vi.fn(async () => {
      token += 1;
      return {
        ok: true,
        json: async () => ({
          data: {
            bean: {
              authorization: `GRJWT token-${token}`,
              cookie: `token=token-${token}`,
            },
          },
        }),
      };
    }) as any;
    const provider = createConsoleAgentServiceMcpCredentialProvider({
      consoleBaseUrl: "http://console:7070",
      fetchImpl,
    });

    await expect(provider({ enterpriseId: "ent-1" })).resolves.toMatchObject({
      authorization: "GRJWT token-1",
    });
    await expect(
      provider({ enterpriseId: "ent-1", forceRefresh: true })
    ).resolves.toMatchObject({ authorization: "GRJWT token-2" });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("dynamically bootstraps service identity before requesting Feishu user delegation", async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.endsWith("/service")) {
        return {
          ok: true,
          json: async () => ({
            data: {
              bean: {
                authorization: "GRJWT short-service-token",
                cookie: "token=short-service-token",
              },
            },
          }),
        };
      }
      return {
        ok: true,
        json: async () => ({
          data: {
            bean: {
              authorization: "GRJWT delegated-user-token",
              cookie: "token=delegated-user-token",
            },
          },
        }),
      };
    }) as any;
    const serviceProvider = createConsoleAgentServiceMcpCredentialProvider({
      consoleBaseUrl: "http://console:7070",
      fetchImpl,
    });
    const delegatedProvider = createConsoleDelegatedMcpCredentialProvider({
      consoleBaseUrl: "http://console:7070",
      fetchImpl,
      callerCredentialsProvider: serviceProvider,
    });

    await expect(
      delegatedProvider({ enterpriseId: "ent-1", userId: "7" })
    ).resolves.toEqual({
      authorization: "GRJWT delegated-user-token",
      cookie: "token=delegated-user-token",
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(fetchImpl.mock.calls[1][1].headers).toMatchObject({
      Authorization: "GRJWT short-service-token",
      Cookie: "token=short-service-token",
    });

    await expect(
      delegatedProvider({
        enterpriseId: "ent-1",
        userId: "7",
        forceRefresh: true,
      })
    ).resolves.toEqual({
      authorization: "GRJWT delegated-user-token",
      cookie: "token=delegated-user-token",
    });
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it("requests short-lived delegated credentials for the bound Feishu user", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        data: {
          bean: {
            authorization: "GRJWT delegated-token",
            cookie: "token=delegated-token",
          },
        },
      }),
    })) as any;
    const provider = createConsoleDelegatedMcpCredentialProvider({
      consoleBaseUrl: "http://console:7070/",
      fetchImpl,
      callerCredentialsProvider: async () => ({
        authorization: "GRJWT service-token",
        cookie: "token=service-token",
      }),
    });

    await expect(
      provider({ enterpriseId: "ent-1", userId: "7" })
    ).resolves.toEqual({
      authorization: "GRJWT delegated-token",
      cookie: "token=delegated-token",
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      "http://console:7070/console/internal/agent-mcp-credentials/delegated",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          Authorization: "GRJWT service-token",
          Cookie: "token=service-token",
        }),
        body: JSON.stringify({ enterprise_id: "ent-1", user_id: "7" }),
      })
    );
  });

  it("does not request delegated credentials without both identity fields", async () => {
    const fetchImpl = vi.fn() as any;
    const provider = createConsoleDelegatedMcpCredentialProvider({
      consoleBaseUrl: "http://console:7070",
      fetchImpl,
      callerCredentialsProvider: async () => ({
        authorization: "GRJWT service-token",
        cookie: "token=service-token",
      }),
    });
    await expect(provider({ enterpriseId: "ent-1" })).resolves.toBeNull();
    await expect(provider({ userId: "7" })).resolves.toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("fails closed without an authenticated service credential", async () => {
    const fetchImpl = vi.fn() as any;
    const provider = createConsoleDelegatedMcpCredentialProvider({
      consoleBaseUrl: "http://console:7070",
      fetchImpl,
      callerCredentialsProvider: async () => null,
    });

    await expect(
      provider({ enterpriseId: "ent-1", userId: "7" })
    ).resolves.toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("logs only safe response metadata when Console rejects user delegation", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const fetchImpl = vi.fn(async () => ({
      ok: false,
      status: 403,
      json: async () => ({
        code: 403,
        msg: "forbidden",
        msg_show: "invalid service identity",
        data: {
          bean: {
            authorization: "GRJWT must-not-be-logged",
            cookie: "token=must-not-be-logged",
          },
        },
      }),
    })) as any;
    const provider = createConsoleDelegatedMcpCredentialProvider({
      consoleBaseUrl: "http://console:7070",
      fetchImpl,
      callerCredentialsProvider: async () => ({
        authorization: "GRJWT service-token",
        cookie: "token=service-token",
      }),
    });

    await expect(
      provider({ enterpriseId: "ent-1", userId: "7" })
    ).resolves.toBeNull();

    expect(warn).toHaveBeenCalledWith(
      "[service-mcp] delegated Console credentials rejected status=403 code=forbidden"
    );
    const logged = warn.mock.calls.flat().join(" ");
    expect(logged).not.toContain("must-not-be-logged");
    expect(logged).not.toContain("invalid service identity");
    warn.mockRestore();
  });
});
