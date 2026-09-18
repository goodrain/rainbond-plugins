import type { ScheduledTaskRecord } from "../stores/scheduled-task-store.js";
import { buildScheduledTaskAssertionContractHash } from "./inspection-assertion-compiler.js";

export type ScheduledTaskExecutionBlockReason =
  | "assertions_missing"
  | "assertion_contract_not_resolved"
  | "assertion_contract_hash_missing"
  | "assertion_contract_hash_mismatch"
  | "field_catalog_snapshot_missing"
  | "field_catalog_snapshot_mismatch";

export function getScheduledTaskExecutionBlockReason(
  task: Pick<
    ScheduledTaskRecord,
    | "resultMode"
    | "assertions"
    | "assertionExtraction"
    | "fieldCatalogSnapshot"
  >
): ScheduledTaskExecutionBlockReason | null {
  if ((task.resultMode || "assertion") === "report") return null;
  if (!task.assertions?.length) return "assertions_missing";
  if (task.assertionExtraction?.status !== "resolved") {
    return "assertion_contract_not_resolved";
  }
  if (!task.fieldCatalogSnapshot) return "field_catalog_snapshot_missing";
  if (
    task.assertionExtraction.catalog_snapshot_id !==
    task.fieldCatalogSnapshot.snapshot_id
  ) {
    return "field_catalog_snapshot_mismatch";
  }
  if (!task.assertionExtraction.contract_hash) {
    return "assertion_contract_hash_missing";
  }
  const expectedContractHash = buildScheduledTaskAssertionContractHash({
    resultMode: task.resultMode || "assertion",
    assertions: task.assertions,
    catalogSnapshotId: task.fieldCatalogSnapshot.snapshot_id,
  });
  if (task.assertionExtraction.contract_hash !== expectedContractHash) {
    return "assertion_contract_hash_mismatch";
  }
  return null;
}

export class ScheduledTaskNotExecutableError extends Error {
  readonly statusCode = 422;
  readonly code = "ASSERTION_COMPILATION_UNRESOLVED";
  readonly reason: ScheduledTaskExecutionBlockReason;

  constructor(reason: ScheduledTaskExecutionBlockReason) {
    super(`Scheduled task assertion contract is not executable: ${reason}`);
    this.name = "ScheduledTaskNotExecutableError";
    this.reason = reason;
  }
}

export function assertScheduledTaskExecutable(
  task: Parameters<typeof getScheduledTaskExecutionBlockReason>[0]
): void {
  const reason = getScheduledTaskExecutionBlockReason(task);
  if (reason) throw new ScheduledTaskNotExecutableError(reason);
}
