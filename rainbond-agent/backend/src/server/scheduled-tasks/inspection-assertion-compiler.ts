import { createHash } from "node:crypto";
import type { ServerChatClient } from "../runtime/server-llm-executor.js";
import {
  extractScheduledTaskAssertionsWithLlmDetails,
  SCHEDULED_TASK_ASSERTION_COMPILER_VERSION,
} from "./inspection-assertion-extractor.js";
import {
  buildAssertionFieldCatalogSnapshot,
  findAssertionFieldDefinition,
} from "./inspection-assertion-field-catalog.js";
import { buildDefaultHealthProfileAssertions } from "./inspection-health-profile.js";
import type {
  AssertionFieldCatalogSnapshot,
  ScheduledTaskAssertion,
  ScheduledTaskAssertionExtractionSnapshot,
  ScheduledTaskResultMode,
} from "./inspection-assertion-types.js";

export interface ScheduledTaskAssertionContract {
  assertions: ScheduledTaskAssertion[];
  fieldCatalogSnapshot: AssertionFieldCatalogSnapshot;
  assertionExtraction: ScheduledTaskAssertionExtractionSnapshot;
}

export function buildCompilingScheduledTaskAssertionContract(input: {
  compileRequestId: string;
  requestedEnabled: boolean;
}): ScheduledTaskAssertionContract {
  const fieldCatalogSnapshot = buildAssertionFieldCatalogSnapshot([]);
  return {
    assertions: [],
    fieldCatalogSnapshot,
    assertionExtraction: {
      status: "compiling",
      compiler_version: SCHEDULED_TASK_ASSERTION_COMPILER_VERSION,
      catalog_snapshot_id: fieldCatalogSnapshot.snapshot_id,
      compile_request_id: input.compileRequestId,
      requested_enabled: input.requestedEnabled,
      warnings: ["assertion_compilation_in_progress"],
      extracted_at: new Date().toISOString(),
    },
  };
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`)
    .join(",")}}`;
}

export function buildScheduledTaskAssertionContractHash(input: {
  resultMode: ScheduledTaskResultMode;
  assertions: ScheduledTaskAssertion[];
  catalogSnapshotId: string;
}): string {
  const assertions = input.assertions.map(
    ({ catalog_snapshot_id: _snapshotId, extraction_status: _status, ...assertion }) =>
      assertion
  );
  return createHash("sha256")
    .update(
      stableJson({
        result_mode: input.resultMode,
        assertions,
        catalog_snapshot_id: input.catalogSnapshotId,
      }),
      "utf8"
    )
    .digest("hex");
}

function resolveContractSource(
  resultMode: ScheduledTaskResultMode,
  assertions: ScheduledTaskAssertion[]
): NonNullable<ScheduledTaskAssertionExtractionSnapshot["source"]> {
  if (resultMode === "report") return "report";
  const sources = [...new Set(assertions.map((assertion) => assertion.source))];
  return sources.length === 1 ? sources[0] : "mixed";
}

export function buildScheduledTaskAssertionContract(input: {
  resultMode: ScheduledTaskResultMode;
  assertions: ScheduledTaskAssertion[];
  status?: ScheduledTaskAssertionExtractionSnapshot["status"];
  warnings?: string[];
}): ScheduledTaskAssertionContract {
  const knownMetricKeys = [
    ...new Set(
      input.assertions
        .map((item) => item.metric_key || item.field)
        .filter((metricKey) => Boolean(findAssertionFieldDefinition(metricKey)))
    ),
  ];
  const fieldCatalogSnapshot = buildAssertionFieldCatalogSnapshot(knownMetricKeys);
  const status =
    input.status ||
    (input.resultMode === "report" || input.assertions.length > 0
      ? "resolved"
      : "unresolved");
  const assertions = input.assertions.map((assertion) => ({
    ...assertion,
    catalog_snapshot_id: fieldCatalogSnapshot.snapshot_id,
    extraction_status:
      status === "manual_confirmation_required" && assertion.source === "manual"
        ? "manual_confirmation_required" as const
        : "resolved" as const,
  }));
  const warnings =
    input.warnings ||
    (input.resultMode === "report"
      ? ["result_mode_report"]
      : assertions.length > 0
        ? []
        : ["no_assertions_compiled"]);

  return {
    assertions,
    fieldCatalogSnapshot,
    assertionExtraction: {
      status,
      compiler_version: SCHEDULED_TASK_ASSERTION_COMPILER_VERSION,
      catalog_snapshot_id: fieldCatalogSnapshot.snapshot_id,
      contract_hash: buildScheduledTaskAssertionContractHash({
        resultMode: input.resultMode,
        assertions,
        catalogSnapshotId: fieldCatalogSnapshot.snapshot_id,
      }),
      source: resolveContractSource(input.resultMode, assertions),
      warnings,
      extracted_at: new Date().toISOString(),
    },
  };
}

export async function compileScheduledTaskAssertionContract(input: {
  prompt: string;
  targetContext?: Record<string, unknown>;
  resultMode: ScheduledTaskResultMode;
  llmClient?: Pick<ServerChatClient, "chat"> | null;
  manualAssertions?: ScheduledTaskAssertion[];
}): Promise<ScheduledTaskAssertionContract> {
  if (input.resultMode === "report") {
    return buildScheduledTaskAssertionContract({
      resultMode: "report",
      assertions: [],
    });
  }

  const extracted = await extractScheduledTaskAssertionsWithLlmDetails({
    prompt: input.prompt,
    targetContext: input.targetContext,
    llmClient: input.llmClient,
    manualAssertions: input.manualAssertions,
  });
  let assertions = extracted.assertions;
  if (assertions.length === 0) {
    assertions = buildDefaultHealthProfileAssertions({
      profileId: extracted.healthProfileId,
      targetContext: input.targetContext,
    });
  }

  return buildScheduledTaskAssertionContract({
    resultMode: "assertion",
    assertions,
  });
}
