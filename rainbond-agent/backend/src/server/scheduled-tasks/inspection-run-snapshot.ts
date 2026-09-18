import type {
  CreateScheduledTaskRunInput,
  ScheduledTaskRecord,
} from "../stores/scheduled-task-store.js";

type RunInspectionSnapshot = Pick<
  CreateScheduledTaskRunInput,
  | "assertions"
  | "fieldCatalogVersion"
  | "fieldCatalogSnapshot"
  | "assertionExtraction"
  | "inspectionEngineVersion"
  | "notificationPolicySnapshot"
  | "notificationGroupPolicyIdSnapshot"
  | "notificationChatIdSnapshot"
>;

export function buildScheduledTaskRunInspectionSnapshot(
  task: ScheduledTaskRecord,
  notificationGroup?: { policyId: string; chatId: string }
): RunInspectionSnapshot {
  const assertions = task.assertions || [];
  const fieldCatalogVersion =
    task.fieldCatalogVersion || task.fieldCatalogSnapshot?.catalog_version || "legacy";
  const fieldCatalogSnapshot = task.fieldCatalogSnapshot || {
    snapshot_id: "inspection-legacy",
    catalog_version: fieldCatalogVersion,
    fields: [],
  };
  let assertionExtraction = task.assertionExtraction;
  if (!assertionExtraction) {
    assertionExtraction = {
      status: "unresolved",
      compiler_version: "inspection-legacy",
      catalog_snapshot_id: fieldCatalogSnapshot.snapshot_id,
      warnings: [
        task.fieldCatalogSnapshot
          ? "legacy_task_missing_assertion_extraction"
          : "legacy_task_missing_inspection_snapshot",
      ],
    };
  } else {
    const warnings = [...(assertionExtraction.warnings || [])];
    let incomplete = false;
    const originalCatalogSnapshotId = assertionExtraction.catalog_snapshot_id;
    if (!assertionExtraction.catalog_snapshot_id) {
      assertionExtraction = {
        ...assertionExtraction,
        catalog_snapshot_id: fieldCatalogSnapshot.snapshot_id,
      };
      warnings.push("legacy_assertion_extraction_missing_catalog_snapshot_id");
      incomplete = true;
    }
    if (
      originalCatalogSnapshotId &&
      originalCatalogSnapshotId !== fieldCatalogSnapshot.snapshot_id
    ) {
      warnings.push("legacy_catalog_snapshot_mismatch");
      incomplete = true;
    }
    if (!assertionExtraction.compiler_version) {
      assertionExtraction = {
        ...assertionExtraction,
        compiler_version: "inspection-legacy",
      };
      warnings.push("legacy_assertion_extraction_missing_compiler_version");
      incomplete = true;
    }
    if (incomplete) {
      assertionExtraction = {
        ...assertionExtraction,
        status: "unresolved",
        warnings,
      };
    }
  }
  if (!task.fieldCatalogSnapshot && task.assertionExtraction) {
    assertionExtraction = {
      ...assertionExtraction,
      status: "unresolved",
      warnings: [
        ...(assertionExtraction.warnings || []),
        ...((assertionExtraction.warnings || []).includes(
          "legacy_task_missing_field_catalog_snapshot"
        )
          ? []
          : ["legacy_task_missing_field_catalog_snapshot"]),
      ],
    };
  }
  if (
    task.fieldCatalogVersion &&
    task.fieldCatalogSnapshot &&
    task.fieldCatalogVersion !== task.fieldCatalogSnapshot.catalog_version
  ) {
    assertionExtraction = {
      ...assertionExtraction,
      status: "unresolved",
      warnings: [
        ...(assertionExtraction.warnings || []),
        ...((assertionExtraction.warnings || []).includes(
          "legacy_catalog_version_mismatch"
        )
          ? []
          : ["legacy_catalog_version_mismatch"]),
      ],
    };
  }

  return {
    assertions,
    fieldCatalogVersion,
    fieldCatalogSnapshot,
    assertionExtraction,
    inspectionEngineVersion: task.inspectionEngineVersion || "inspection-legacy",
    notificationPolicySnapshot: task.notificationPolicy,
    ...(task.notificationPolicy !== "record_only" && notificationGroup
      ? {
          notificationGroupPolicyIdSnapshot: notificationGroup.policyId,
          notificationChatIdSnapshot: notificationGroup.chatId,
        }
      : {}),
  };
}
