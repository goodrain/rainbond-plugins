// @vitest-environment node
import { describe, expect, it } from "vitest";
import { buildScheduledTaskRunInspectionSnapshot } from "../../../src/server/scheduled-tasks/inspection-run-snapshot";
import { createScheduledTaskRecord } from "../../../src/server/stores/scheduled-task-store";

describe("buildScheduledTaskRunInspectionSnapshot", () => {
  it("marks incomplete legacy task metadata as unresolved instead of current", () => {
    const task = createScheduledTaskRecord({
      tenantId: "default",
      enterpriseId: "ent-1",
      name: "legacy",
      cronExpr: "* * * * *",
      taskType: "kubernetes",
      prompt: "检查旧指标",
      assertions: [],
      createdBy: "admin",
    });

    expect(buildScheduledTaskRunInspectionSnapshot(task)).toEqual({
      assertions: [],
      fieldCatalogVersion: "legacy",
      fieldCatalogSnapshot: {
        snapshot_id: "inspection-legacy",
        catalog_version: "legacy",
        fields: [],
      },
      assertionExtraction: {
        status: "unresolved",
        compiler_version: "inspection-legacy",
        catalog_snapshot_id: "inspection-legacy",
        warnings: ["legacy_task_missing_inspection_snapshot"],
      },
      inspectionEngineVersion: "inspection-legacy",
      notificationPolicySnapshot: "record_only",
    });
  });

  it("freezes the resolved Feishu group only for a notifying run", () => {
    const task = createScheduledTaskRecord({
      tenantId: "default",
      enterpriseId: "ent-1",
      name: "notify group",
      cronExpr: "* * * * *",
      taskType: "kubernetes",
      prompt: "检查状态",
      notificationPolicy: "always",
      createdBy: "admin",
    });

    expect(
      buildScheduledTaskRunInspectionSnapshot(task, {
        policyId: "group-policy-1",
        chatId: "oc_group_1",
      })
    ).toMatchObject({
      notificationPolicySnapshot: "always",
      notificationGroupPolicyIdSnapshot: "group-policy-1",
      notificationChatIdSnapshot: "oc_group_1",
    });
  });

  it("preserves an existing catalog snapshot while filling missing extraction only", () => {
    const task = createScheduledTaskRecord({
      tenantId: "default",
      enterpriseId: "ent-1",
      name: "partial",
      cronExpr: "* * * * *",
      taskType: "kubernetes",
      prompt: "检查旧指标",
      fieldCatalogVersion: "old-cat",
      fieldCatalogSnapshot: {
        snapshot_id: "old-snapshot",
        catalog_version: "old-cat",
        fields: [],
      },
      inspectionEngineVersion: "old-engine",
      assertions: [],
      createdBy: "admin",
    });

    expect(buildScheduledTaskRunInspectionSnapshot(task)).toMatchObject({
      fieldCatalogVersion: "old-cat",
      fieldCatalogSnapshot: { snapshot_id: "old-snapshot" },
      assertionExtraction: {
        status: "unresolved",
        compiler_version: "inspection-legacy",
        catalog_snapshot_id: "old-snapshot",
        warnings: ["legacy_task_missing_assertion_extraction"],
      },
      inspectionEngineVersion: "old-engine",
    });
  });

  it("preserves mismatched extraction evidence but marks it unresolved", () => {
    const task = createScheduledTaskRecord({
      tenantId: "default",
      enterpriseId: "ent-1",
      name: "mismatch",
      cronExpr: "* * * * *",
      taskType: "kubernetes",
      prompt: "检查旧指标",
      fieldCatalogVersion: "old-cat",
      fieldCatalogSnapshot: {
        snapshot_id: "old-snapshot",
        catalog_version: "old-cat",
        fields: [],
      },
      assertionExtraction: {
        status: "resolved",
        compiler_version: "old-compiler",
        catalog_snapshot_id: "different-snapshot",
        warnings: ["old-warning"],
      },
      assertions: [],
      createdBy: "admin",
    });

    expect(buildScheduledTaskRunInspectionSnapshot(task)).toMatchObject({
      fieldCatalogSnapshot: { snapshot_id: "old-snapshot" },
      assertionExtraction: {
        status: "unresolved",
        compiler_version: "old-compiler",
        catalog_snapshot_id: "different-snapshot",
        warnings: ["old-warning", "legacy_catalog_snapshot_mismatch"],
      },
      inspectionEngineVersion: "inspection-legacy",
    });
  });

  it("derives only the missing catalog version from an existing snapshot", () => {
    const task = createScheduledTaskRecord({
      tenantId: "default",
      enterpriseId: "ent-1",
      name: "missing-version",
      cronExpr: "* * * * *",
      taskType: "kubernetes",
      prompt: "检查旧指标",
      fieldCatalogSnapshot: {
        snapshot_id: "old-snapshot",
        catalog_version: "old-cat",
        fields: [],
      },
      assertionExtraction: {
        status: "resolved",
        compiler_version: "old-compiler",
        catalog_snapshot_id: "old-snapshot",
      },
      inspectionEngineVersion: "old-engine",
      assertions: [],
      createdBy: "admin",
    });

    expect(buildScheduledTaskRunInspectionSnapshot(task)).toMatchObject({
      fieldCatalogVersion: "old-cat",
      fieldCatalogSnapshot: { snapshot_id: "old-snapshot" },
      assertionExtraction: { status: "resolved" },
      inspectionEngineVersion: "old-engine",
    });
  });

  it("fills missing extraction internals without discarding existing status evidence", () => {
    const task = createScheduledTaskRecord({
      tenantId: "default",
      enterpriseId: "ent-1",
      name: "partial-extraction",
      cronExpr: "* * * * *",
      taskType: "kubernetes",
      prompt: "检查旧指标",
      fieldCatalogVersion: "old-cat",
      fieldCatalogSnapshot: {
        snapshot_id: "old-snapshot",
        catalog_version: "old-cat",
        fields: [],
      },
      assertionExtraction: { status: "resolved" },
      inspectionEngineVersion: "old-engine",
      assertions: [],
      createdBy: "admin",
    });

    expect(buildScheduledTaskRunInspectionSnapshot(task)).toMatchObject({
      assertionExtraction: {
        status: "unresolved",
        compiler_version: "inspection-legacy",
        catalog_snapshot_id: "old-snapshot",
        warnings: [
          "legacy_assertion_extraction_missing_catalog_snapshot_id",
          "legacy_assertion_extraction_missing_compiler_version",
        ],
      },
    });
  });

  it("marks extraction unresolved when only a legacy sentinel stands in for a real field snapshot", () => {
    const task = createScheduledTaskRecord({
      tenantId: "default",
      enterpriseId: "ent-1",
      name: "sentinel-only",
      cronExpr: "* * * * *",
      taskType: "kubernetes",
      prompt: "检查旧指标",
      fieldCatalogVersion: "legacy",
      assertionExtraction: {
        status: "resolved",
        compiler_version: "old-compiler",
        catalog_snapshot_id: "inspection-legacy",
        warnings: ["old-warning"],
      },
      inspectionEngineVersion: "old-engine",
      assertions: [],
      createdBy: "admin",
    });

    expect(buildScheduledTaskRunInspectionSnapshot(task)).toMatchObject({
      fieldCatalogSnapshot: { snapshot_id: "inspection-legacy", fields: [] },
      assertionExtraction: {
        status: "unresolved",
        compiler_version: "old-compiler",
        catalog_snapshot_id: "inspection-legacy",
        warnings: ["old-warning", "legacy_task_missing_field_catalog_snapshot"],
      },
      inspectionEngineVersion: "old-engine",
    });
  });

  it("preserves conflicting catalog versions but marks extraction unresolved", () => {
    const task = createScheduledTaskRecord({
      tenantId: "default",
      enterpriseId: "ent-1",
      name: "version-mismatch",
      cronExpr: "* * * * *",
      taskType: "kubernetes",
      prompt: "检查旧指标",
      fieldCatalogVersion: "top-level-cat",
      fieldCatalogSnapshot: {
        snapshot_id: "snapshot-id",
        catalog_version: "snapshot-cat",
        fields: [],
      },
      assertionExtraction: {
        status: "resolved",
        compiler_version: "old-compiler",
        catalog_snapshot_id: "snapshot-id",
        warnings: ["old-warning"],
      },
      inspectionEngineVersion: "old-engine",
      assertions: [],
      createdBy: "admin",
    });

    expect(buildScheduledTaskRunInspectionSnapshot(task)).toMatchObject({
      fieldCatalogVersion: "top-level-cat",
      fieldCatalogSnapshot: { catalog_version: "snapshot-cat" },
      assertionExtraction: {
        status: "unresolved",
        compiler_version: "old-compiler",
        catalog_snapshot_id: "snapshot-id",
        warnings: ["old-warning", "legacy_catalog_version_mismatch"],
      },
      inspectionEngineVersion: "old-engine",
    });
  });
});
