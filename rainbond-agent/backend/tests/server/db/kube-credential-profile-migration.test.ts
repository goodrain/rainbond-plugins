import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("kubernetes credential profile migration", () => {
  it("adds an ops-default profile and profile-aware uniqueness", () => {
    const sql = readFileSync("migrations/014_kubernetes_credential_profile.sql", "utf8");
    expect(sql).toContain("credential_profile ENUM('ops','readonly') NOT NULL DEFAULT 'ops'");
    expect(sql).toMatch(/UNIQUE KEY uniq_region_context_profile[\s\S]*credential_profile/);
  });
});
