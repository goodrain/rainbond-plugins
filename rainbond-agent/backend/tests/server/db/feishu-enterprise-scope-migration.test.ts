// @vitest-environment node
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

describe("Feishu enterprise scope migration", () => {
  it("makes legacy scope columns nullable and clears fixed defaults", async () => {
    const sql = await readFile(
      new URL("../../../migrations/015_feishu_enterprise_scope.sql", import.meta.url),
      "utf8"
    );

    expect(sql).toMatch(
      /ALTER TABLE copilot_feishu_binding_code[\s\S]*team_name VARCHAR\(64\) NULL/i
    );
    expect(sql).toMatch(
      /ALTER TABLE copilot_feishu_user_binding[\s\S]*team_name VARCHAR\(64\) NULL/i
    );
    expect(sql).toMatch(
      /UPDATE copilot_feishu_binding_code\s+SET team_name = NULL, region_name = NULL/i
    );
    expect(sql).toMatch(
      /UPDATE copilot_feishu_user_binding\s+SET team_name = NULL, region_name = NULL/i
    );
    expect(sql).not.toMatch(/telemetry|operation_record|scheduled_task/i);
  });
});
