import { describe, it, expect } from "vitest";
import { extractTargetRef } from "../../../src/server/services/approval-target-ref.js";

describe("extractTargetRef", () => {
  it("returns service ref from service_id", () => {
    expect(extractTargetRef({ service_id: "abc123" })).toEqual({
      kind: "service",
      id: "abc123",
    });
  });

  it("returns service ref from camelCase serviceId", () => {
    expect(extractTargetRef({ serviceId: "xyz" })).toEqual({
      kind: "service",
      id: "xyz",
    });
  });

  it("prefers service_id over app_id when both present", () => {
    expect(
      extractTargetRef({ service_id: "s1", app_id: "a1" })
    ).toEqual({ kind: "service", id: "s1" });
  });

  it("returns app ref when only app_id present", () => {
    expect(extractTargetRef({ app_id: "app-1" })).toEqual({
      kind: "app",
      id: "app-1",
    });
  });

  it("returns app ref from camelCase appID", () => {
    expect(extractTargetRef({ appID: "app-2" })).toEqual({
      kind: "app",
      id: "app-2",
    });
  });

  it("returns team ref from team_name", () => {
    expect(extractTargetRef({ team_name: "default" })).toEqual({
      kind: "team",
      id: "default",
    });
  });

  it("returns team ref from tenantName", () => {
    expect(extractTargetRef({ tenantName: "default" })).toEqual({
      kind: "team",
      id: "default",
    });
  });

  it("returns null for empty input", () => {
    expect(extractTargetRef({})).toBeNull();
    expect(extractTargetRef(undefined)).toBeNull();
    expect(extractTargetRef(null)).toBeNull();
  });

  it("returns null for non-object input", () => {
    expect(extractTargetRef("foo" as unknown)).toBeNull();
    expect(extractTargetRef(42 as unknown)).toBeNull();
  });

  it("ignores empty-string ids", () => {
    expect(extractTargetRef({ service_id: "" })).toBeNull();
  });

  it("ignores non-string id types", () => {
    expect(extractTargetRef({ service_id: 123 })).toBeNull();
  });
});
