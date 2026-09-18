// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  assertScheduledTaskExecutable,
  getScheduledTaskExecutionBlockReason,
} from "../../../src/server/scheduled-tasks/scheduled-task-execution-guard";
import { buildScheduledTaskAssertionContractHash } from "../../../src/server/scheduled-tasks/inspection-assertion-compiler";
import { createScheduledTaskRecord } from "../../../src/server/stores/scheduled-task-store";

function task(overrides: Record<string, unknown> = {}) {
  return createScheduledTaskRecord({
    tenantId: "default",
    enterpriseId: "ent-1",
    name: "inspection",
    cronExpr: "0 9 * * *",
    taskType: "kubernetes",
    prompt: "检查组件",
    resultMode: "assertion",
    assertions: [],
    assertionExtraction: {
      status: "unresolved",
      compiler_version: "2.0.0",
      catalog_snapshot_id: "snapshot-a",
      warnings: ["no_assertions_compiled"],
    },
    fieldCatalogVersion: "catalog-a",
    fieldCatalogSnapshot: {
      snapshot_id: "snapshot-a",
      catalog_version: "catalog-a",
      fields: [],
    },
    createdBy: "admin",
    ...overrides,
  } as any);
}

describe("scheduled task execution guard", () => {
  it("blocks assertion tasks without a resolved assertion contract", () => {
    const unresolved = task();

    expect(getScheduledTaskExecutionBlockReason(unresolved)).toBe(
      "assertions_missing"
    );
    expect(() => assertScheduledTaskExecutable(unresolved)).toThrowError(
      expect.objectContaining({
        statusCode: 422,
        code: "ASSERTION_COMPILATION_UNRESOLVED",
      })
    );
  });

  it("allows report tasks without assertions", () => {
    const report = task({
      resultMode: "report",
      assertionExtraction: { status: "resolved" },
    });

    expect(getScheduledTaskExecutionBlockReason(report)).toBeNull();
    expect(() => assertScheduledTaskExecutable(report)).not.toThrow();
  });

  it("blocks manual-confirmation contracts even when assertions exist", () => {
    const pending = task({
      assertions: [{ assertion_id: "manual", field: "component.status" }],
      assertionExtraction: {
        status: "manual_confirmation_required",
        compiler_version: "2.0.0",
        catalog_snapshot_id: "snapshot-a",
      },
    });

    expect(getScheduledTaskExecutionBlockReason(pending)).toBe(
      "assertion_contract_not_resolved"
    );
  });

  it("allows a resolved assertion contract with a matching catalog snapshot", () => {
    const assertions = [{ assertion_id: "status", field: "component.status" }] as any;
    const contractHash = buildScheduledTaskAssertionContractHash({
      resultMode: "assertion",
      assertions,
      catalogSnapshotId: "snapshot-a",
    });
    const resolved = task({
      assertions,
      assertionExtraction: {
        status: "resolved",
        compiler_version: "2.0.0",
        catalog_snapshot_id: "snapshot-a",
        contract_hash: contractHash,
      },
    });

    expect(getScheduledTaskExecutionBlockReason(resolved)).toBeNull();
  });

  it("blocks a contract whose assertions no longer match its hash", () => {
    const resolved = task({
      assertions: [{ assertion_id: "status", field: "component.status" }],
      assertionExtraction: {
        status: "resolved",
        compiler_version: "2.0.0",
        catalog_snapshot_id: "snapshot-a",
        contract_hash: "stale-contract-hash",
      },
    });

    expect(getScheduledTaskExecutionBlockReason(resolved)).toBe(
      "assertion_contract_hash_mismatch"
    );
  });
});
