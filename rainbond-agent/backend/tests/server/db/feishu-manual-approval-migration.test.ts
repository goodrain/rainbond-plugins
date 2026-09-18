// @vitest-environment node
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

describe("Feishu manual approval migration", () => {
  it("revokes historical Feishu approval policies without removing Web policies", async () => {
    const sql = await readFile(
      new URL("../../../migrations/019_revoke_feishu_approval_policies.sql", import.meta.url),
      "utf8"
    );

    expect(sql).toMatch(/UPDATE\s+copilot_approval_policy/i);
    expect(sql).toMatch(/SET\s+revoked_at\s*=\s*CURRENT_TIMESTAMP\(3\)/i);
    expect(sql).toMatch(/source\s*=\s*'feishu'/i);
    expect(sql).toMatch(/revoked_at\s+IS\s+NULL/i);
    expect(sql).not.toMatch(/DELETE\s+FROM/i);
  });
});
