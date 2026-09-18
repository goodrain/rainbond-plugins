// @vitest-environment node
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

describe("Feishu runtime config migration", () => {
  it("stores only encrypted application secrets with a revision", async () => {
    const sql = await readFile(
      new URL("../../../migrations/016_feishu_runtime_config.sql", import.meta.url),
      "utf8"
    );
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS copilot_feishu_runtime_config/i);
    expect(sql).toMatch(/app_secret_encrypted TEXT NOT NULL/i);
    expect(sql).toMatch(/config_revision BIGINT NOT NULL/i);
    expect(sql).not.toMatch(/app_secret\s+(VARCHAR|TEXT)/i);
  });

  it("adds a one-day default for configurable binding authorization", async () => {
    const sql = await readFile(
      new URL("../../../migrations/020_feishu_identity_snapshot_ttl.sql", import.meta.url),
      "utf8"
    );
    expect(sql).toMatch(/identity_snapshot_ttl_days TINYINT UNSIGNED NOT NULL DEFAULT 1/i);
  });
});
