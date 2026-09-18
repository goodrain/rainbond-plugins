// @vitest-environment node
import { describe, expect, it } from "vitest";
import { isTransientDbConnectError } from "../../../src/server/index";

describe("isTransientDbConnectError", () => {
  it("returns true for ECONNREFUSED (mysqld not yet listening on its port)", () => {
    expect(isTransientDbConnectError({ code: "ECONNREFUSED" })).toBe(true);
  });

  it("returns true for ENOTFOUND (Pod IP not yet in Service endpoints)", () => {
    expect(isTransientDbConnectError({ code: "ENOTFOUND" })).toBe(true);
  });

  it("returns true for ETIMEDOUT / EAI_AGAIN / ECONNRESET", () => {
    expect(isTransientDbConnectError({ code: "ETIMEDOUT" })).toBe(true);
    expect(isTransientDbConnectError({ code: "EAI_AGAIN" })).toBe(true);
    expect(isTransientDbConnectError({ code: "ECONNRESET" })).toBe(true);
  });

  it("returns false for mysql auth/db errors so they fail fast", () => {
    expect(isTransientDbConnectError({ code: "ER_ACCESS_DENIED_ERROR" })).toBe(false);
    expect(isTransientDbConnectError({ code: "ER_BAD_DB_ERROR" })).toBe(false);
    expect(isTransientDbConnectError({ code: "ER_NO_SUCH_TABLE" })).toBe(false);
  });

  it("returns false for non-error inputs", () => {
    expect(isTransientDbConnectError(null)).toBe(false);
    expect(isTransientDbConnectError(undefined)).toBe(false);
    expect(isTransientDbConnectError("ECONNREFUSED")).toBe(false);
    expect(isTransientDbConnectError({})).toBe(false);
    expect(isTransientDbConnectError({ code: 111 })).toBe(false);
  });
});
