// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { routeSkillAdmin } from "../../../src/server/admin/skills-admin";
import type { ResolvedSkillSource } from "../../../src/server/skills/skill-source";

const FAKE_SOURCE: ResolvedSkillSource = {
  rootDir: "/tmp/x",
  sha: "abc1234",
  channel: "stable",
  source: "cdn",
  profile: "embedded",
};
const FAKE_LOADED_AT = new Date("2026-05-26T10:00:00Z");

function baseCtx(overrides: Partial<Parameters<typeof routeSkillAdmin>[0]> = {}) {
  return {
    method: "GET",
    pathname: "/admin/skills/version",
    bearerToken: "secret",
    body: null as unknown,
    adminToken: "secret",
    reloadFn: vi.fn(),
    getCurrentFn: vi.fn(() => ({
      source: FAKE_SOURCE,
      loadedAt: FAKE_LOADED_AT,
    })),
    ...overrides,
  };
}

describe("routeSkillAdmin", () => {
  it("A1: returns handled=false for non-admin paths", async () => {
    const result = await routeSkillAdmin(
      baseCtx({ pathname: "/api/v1/copilot/sessions" })
    );
    expect(result.handled).toBe(false);
  });

  it("A2: returns handled=false when adminToken is null (endpoint not registered)", async () => {
    const result = await routeSkillAdmin(baseCtx({ adminToken: null }));
    expect(result.handled).toBe(false);
  });

  it("A2b: returns handled=false when adminToken is empty string", async () => {
    const result = await routeSkillAdmin(baseCtx({ adminToken: "" }));
    expect(result.handled).toBe(false);
  });

  it("A3: returns 401 when token mismatches", async () => {
    const result = await routeSkillAdmin(
      baseCtx({ bearerToken: "wrong-token" })
    );
    expect(result.handled).toBe(true);
    expect(result.status).toBe(401);
  });

  it("A3b: returns 401 when Authorization header is missing", async () => {
    const result = await routeSkillAdmin(baseCtx({ bearerToken: null }));
    expect(result.handled).toBe(true);
    expect(result.status).toBe(401);
  });

  it("A4: GET /admin/skills/version returns current source", async () => {
    const result = await routeSkillAdmin(baseCtx());
    expect(result.handled).toBe(true);
    expect(result.status).toBe(200);
    expect(result.payload).toEqual({
      sha: "abc1234",
      channel: "stable",
      source: "cdn",
      profile: "embedded",
      root_dir: "/tmp/x",
      loaded_at: FAKE_LOADED_AT.toISOString(),
    });
  });

  it("A5: POST /admin/skills/reload triggers reloadFn with no sha", async () => {
    const newSource: ResolvedSkillSource = {
      ...FAKE_SOURCE,
      sha: "def5678",
    };
    const reloadFn = vi.fn(async () => ({
      from: FAKE_SOURCE,
      to: newSource,
      durationMs: 1234,
    }));
    const result = await routeSkillAdmin(
      baseCtx({
        method: "POST",
        pathname: "/admin/skills/reload",
        body: {},
        reloadFn,
      })
    );
    expect(reloadFn).toHaveBeenCalledWith({});
    expect(result.handled).toBe(true);
    expect(result.status).toBe(200);
    expect(result.payload).toMatchObject({
      from: { sha: "abc1234", profile: "embedded" },
      to: { sha: "def5678", profile: "embedded" },
      duration_ms: 1234,
    });
  });

  it("A6: POST /admin/skills/reload with body {sha} forwards to reloadFn", async () => {
    const newSource: ResolvedSkillSource = {
      ...FAKE_SOURCE,
      sha: "pinned9",
      channel: "pinned",
    };
    const reloadFn = vi.fn(async () => ({
      from: FAKE_SOURCE,
      to: newSource,
      durationMs: 500,
    }));
    await routeSkillAdmin(
      baseCtx({
        method: "POST",
        pathname: "/admin/skills/reload",
        body: { sha: "pinned9" },
        reloadFn,
      })
    );
    expect(reloadFn).toHaveBeenCalledWith({ sha: "pinned9" });
  });

  it("A7: wrong method on known admin path returns 405", async () => {
    const result = await routeSkillAdmin(
      baseCtx({ method: "POST", pathname: "/admin/skills/version" })
    );
    expect(result.handled).toBe(true);
    expect(result.status).toBe(405);
  });

  it("A7b: unknown admin sub-path returns 404", async () => {
    const result = await routeSkillAdmin(
      baseCtx({ pathname: "/admin/skills/bogus" })
    );
    expect(result.handled).toBe(true);
    expect(result.status).toBe(404);
  });

  it("A8: reloadFn throwing returns 500 with error payload", async () => {
    const reloadFn = vi.fn(async () => {
      throw new Error("cdn unreachable");
    });
    const result = await routeSkillAdmin(
      baseCtx({
        method: "POST",
        pathname: "/admin/skills/reload",
        body: {},
        reloadFn,
      })
    );
    expect(result.handled).toBe(true);
    expect(result.status).toBe(500);
    expect(result.payload).toMatchObject({
      error: { message: expect.stringContaining("cdn unreachable") },
    });
  });
});
