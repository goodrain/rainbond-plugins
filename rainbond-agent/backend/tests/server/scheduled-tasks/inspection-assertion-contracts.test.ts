import { describe, expect, it } from "vitest";
import {
  buildAssertionFieldCatalogSnapshotId,
  buildAssertionFieldCatalogSnapshot,
  findAssertionFieldDefinition,
  SCHEDULED_TASK_ASSERTION_FIELD_CATALOG,
  SCHEDULED_TASK_ASSERTION_FIELD_CATALOG_VERSION,
} from "../../../src/server/scheduled-tasks/inspection-assertion-field-catalog.js";
import type {
  ScheduledTaskAssertion,
  ScheduledTaskObservation,
} from "../../../src/server/scheduled-tasks/inspection-assertion-types.js";
import {
  createScheduledTaskRecord,
  createScheduledTaskRunRecord,
} from "../../../src/server/stores/scheduled-task-store.js";

describe("scheduled task inspection assertion contracts", () => {
  it("builds a stable catalog snapshot from unique sorted metric keys", () => {
    const first = buildAssertionFieldCatalogSnapshot([
      "node.disk.usage_percent",
      "component.status",
      "component.status",
    ]);
    const second = buildAssertionFieldCatalogSnapshot([
      "component.status",
      "node.disk.usage_percent",
    ]);

    expect(first).toEqual(second);
    expect(first.snapshot_id).toBe(
      buildAssertionFieldCatalogSnapshotId(
        first.catalog_version,
        first.fields
      )
    );
    expect(first.snapshot_id).toMatch(
      new RegExp(
        `^${SCHEDULED_TASK_ASSERTION_FIELD_CATALOG_VERSION}:sha256:[a-f0-9]{64}$`
      )
    );
    expect(first.fields.map((field) => field.metric_key)).toEqual([
      "component.status",
      "node.disk.usage_percent",
    ]);
    expect(
      first.fields.find(
        (field) => field.metric_key === "node.disk.usage_percent"
      )?.unit
    ).toBe("%");
  });

  it("captures immutable field semantics needed to replay an assertion", () => {
    const snapshot = buildAssertionFieldCatalogSnapshot(["component.status"]);

    expect(snapshot.catalog_version).toBe(
      SCHEDULED_TASK_ASSERTION_FIELD_CATALOG_VERSION
    );
    expect(snapshot.fields).toEqual([
      expect.objectContaining({
        metric_key: "component.status",
        subject: "component",
        value_type: "string",
        allowed_operators: expect.arrayContaining(["equals", "in"]),
        allowed_quantifiers: expect.arrayContaining(["single", "all", "any"]),
        value_domain: expect.arrayContaining([
          "running",
          "ready",
          "healthy",
          "closed",
          "stopped",
        ]),
      }),
    ]);
  });

  it("binds composite field provenance into the catalog snapshot id", () => {
    const base = buildAssertionFieldCatalogSnapshot(["component.status"]);
    const current = base.fields.map((field) => ({
      ...field,
      source_catalog_version: "2026-07-17",
      quality: "current" as const,
    }));
    const legacy = current.map((field) => ({
      ...field,
      source_catalog_version: "old-cat",
      quality: "legacy" as const,
    }));

    expect(
      buildAssertionFieldCatalogSnapshotId(base.catalog_version, current)
    ).not.toBe(
      buildAssertionFieldCatalogSnapshotId(base.catalog_version, legacy)
    );
    expect(
      buildAssertionFieldCatalogSnapshotId(
        base.catalog_version,
        current.map((field) => ({ ...field, field_ref_id: `current:${field.metric_key}` }))
      )
    ).not.toBe(
      buildAssertionFieldCatalogSnapshotId(
        base.catalog_version,
        current.map((field) => ({ ...field, field_ref_id: `legacy:${field.metric_key}:a1` }))
      )
    );
  });

  it("hashes same-metric composite fields independently of input order", () => {
    const base = buildAssertionFieldCatalogSnapshot(["component.status"]).fields[0];
    const fields = [
      { ...base, field_ref_id: "legacy:component.status:a", quality: "legacy" as const },
      { ...base, field_ref_id: "current:component.status", quality: "current" as const },
      { ...base, field_ref_id: "legacy:component.status:b", quality: "legacy" as const },
    ];

    expect(buildAssertionFieldCatalogSnapshotId("composite", fields)).toBe(
      buildAssertionFieldCatalogSnapshotId("composite", [...fields].reverse())
    );
  });

  it("prevents exported catalog definitions from changing future semantics", () => {
    const definition = findAssertionFieldDefinition("component.status");
    const exportedDefinition = SCHEDULED_TASK_ASSERTION_FIELD_CATALOG.find(
      (field) => field.field === "component.status"
    );
    expect(definition).toBeDefined();
    expect(exportedDefinition).toBe(definition);
    if (!definition || !exportedDefinition) return;

    const before = buildAssertionFieldCatalogSnapshot(["component.status"]);
    const originalOperators = [...definition.operators];
    const originalQuantifiers = [...definition.allowedQuantifiers];
    const originalDomain = definition.valueDomain
      ? structuredClone(definition.valueDomain)
      : undefined;
    const originalLabel = definition.label;

    try {
      expect(() =>
        (definition.operators as ScheduledTaskAssertion["operator"][]).push(
          "lte"
        )
      ).toThrow(TypeError);
      expect(() =>
        (definition.allowedQuantifiers as Array<"single" | "max">).push(
          "max"
        )
      ).toThrow(TypeError);
      expect(() =>
        (definition.valueDomain as unknown[]).push("mutated-domain")
      ).toThrow(TypeError);
      expect(() => {
        (exportedDefinition as { label: string }).label = "mutated-label";
      }).toThrow(TypeError);
    } finally {
      if (!Object.isFrozen(definition.operators)) {
        (definition.operators as ScheduledTaskAssertion["operator"][]).splice(
          0,
          definition.operators.length,
          ...originalOperators
        );
      }
      if (!Object.isFrozen(definition.allowedQuantifiers)) {
        (
          definition.allowedQuantifiers as Array<
            "single" | "all" | "any" | "count" | "max" | "min"
          >
        ).splice(
          0,
          definition.allowedQuantifiers.length,
          ...originalQuantifiers
        );
      }
      if (definition.valueDomain && !Object.isFrozen(definition.valueDomain)) {
        (definition.valueDomain as unknown[]).splice(
          0,
          definition.valueDomain.length,
          ...(originalDomain || [])
        );
      }
      if (!Object.isFrozen(definition)) {
        (definition as unknown as { label: string }).label = originalLabel;
      }
    }

    expect(buildAssertionFieldCatalogSnapshot(["component.status"])).toEqual(
      before
    );
  });

  it("changes the snapshot id when canonical field semantics change", () => {
    const snapshot = buildAssertionFieldCatalogSnapshot([
      "node.disk.usage_percent",
      "component.status",
    ]);
    const changedFields = structuredClone(snapshot.fields);
    changedFields[0].allowed_operators.push("lte");

    expect(
      buildAssertionFieldCatalogSnapshotId(
        snapshot.catalog_version,
        changedFields
      )
    ).not.toBe(snapshot.snapshot_id);
  });

  it("rejects unknown metric keys instead of producing incomplete snapshots", () => {
    expect(() =>
      buildAssertionFieldCatalogSnapshot(["component.unknown_state"])
    ).toThrowError(
      'Unknown scheduled task assertion metric key "component.unknown_state"'
    );
  });

  it("keeps legacy assertion and observation contracts valid", () => {
    const assertion: ScheduledTaskAssertion = {
      schema_version: 1,
      assertion_id: "ast_status",
      subject: "component",
      field: "component.status",
      operator: "in",
      expected: ["running"],
      severity: "high",
      confidence: "high",
      source: "rule",
      description: "组件应运行",
    };
    const observation: ScheduledTaskObservation = {
      subject: "component",
      field: "component.status",
      actual: "running",
      source_tool: "rainbond_get_service",
      source_event_sequence: 1,
      message: "组件正在运行",
    };

    expect(assertion.field).toBe("component.status");
    expect(observation.source_event_sequence).toBe(1);
  });

  it("accepts additive v2 assertion and observation identity fields", () => {
    const assertion: ScheduledTaskAssertion = {
      schema_version: 2,
      catalog_snapshot_id: "2026-07-17:component.status",
      assertion_id: "ast_status_v2",
      subject: "component",
      field: "component.status",
      metric_key: "component.status",
      value_type: "string",
      extraction_status: "resolved",
      confirmed_at: "2026-07-20T01:00:00.000Z",
      operator: "in",
      expected: ["running", "ready", "healthy"],
      severity: "high",
      confidence: "high",
      source: "llm",
      description: "组件应处于正常运行状态",
    };
    const observation: ScheduledTaskObservation = {
      subject: "component",
      subject_cluster: "region-a",
      field: "component.status",
      metric_key: "component.status",
      logical_metric_id: "component.status:component:service-1",
      evidence_ref_id: "event-1:/summary_metrics/0",
      dimensions: { component_id: "service-1" },
      batch_id: "tool-call-1",
      batch_complete: true,
      provenance: [
        {
          source_tool: "rainbond_get_service",
          event_sequence: 1,
          source_path: "/summary_metrics/0",
        },
      ],
      value_digest: "sha256:value",
      actual: "running",
      source_tool: "rainbond_get_service",
      source_event_sequence: 1,
      message: "组件正在运行",
    };

    expect(assertion.schema_version).toBe(2);
    expect(observation.logical_metric_id).toContain("component.status");
  });

  it("copies catalog and extraction snapshots into task and run records", () => {
    const fieldCatalogSnapshot = buildAssertionFieldCatalogSnapshot([
      "component.status",
    ]);
    const assertionExtraction = {
      status: "resolved",
      source: "llm",
      extracted_at: "2026-07-20T01:00:00.000Z",
    };
    const targetContext = {
      region: { name: "region-a" },
      component_ids: ["service-1"],
    };
    const approvalPolicy = { modes: ["manual"] };
    const assertions: ScheduledTaskAssertion[] = [
      {
        schema_version: 2,
        assertion_id: "ast_status_snapshot",
        subject: "component",
        field: "component.status",
        metric_key: "component.status",
        operator: "in",
        expected: ["running"],
        severity: "high",
        confidence: "high",
        source: "llm",
        description: "组件应运行",
      },
    ];
    const task = createScheduledTaskRecord({
      tenantId: "shared",
      enterpriseId: "eid-1",
      name: "component status",
      cronExpr: "0 9 * * *",
      taskType: "rainbond_mcp",
      prompt: "组件是否运行正常",
      targetContext,
      approvalPolicy,
      assertions,
      fieldCatalogSnapshot,
      assertionExtraction,
      inspectionEngineVersion: "2.0.0",
      createdBy: "admin",
    });

    expect(task).toMatchObject({
      fieldCatalogSnapshot,
      assertionExtraction,
      inspectionEngineVersion: "2.0.0",
    });
    expect(task.fieldCatalogSnapshot).not.toBe(fieldCatalogSnapshot);
    expect(task.assertionExtraction).not.toBe(assertionExtraction);

    fieldCatalogSnapshot.fields[0].value_domain?.push("mutated-after-create");
    assertionExtraction.status = "unresolved";
    targetContext.region.name = "mutated-region";
    targetContext.component_ids.push("service-2");
    approvalPolicy.modes.push("automatic");
    assertions[0].description = "mutated assertion";
    expect(task.fieldCatalogSnapshot?.fields[0].value_domain).not.toContain(
      "mutated-after-create"
    );
    expect(task.assertionExtraction?.status).toBe("resolved");
    expect(task.targetContext).toEqual({
      region: { name: "region-a" },
      component_ids: ["service-1"],
    });
    expect(task.approvalPolicy).toEqual({ modes: ["manual"] });
    expect(task.assertions?.[0].description).toBe("组件应运行");

    const actorSnapshot = {
      user: { id: "admin" },
      roles: ["admin"],
    };
    const run = createScheduledTaskRunRecord({
      tenantId: task.tenantId,
      taskId: task.taskId,
      triggerType: "manual_test",
      actorSnapshot,
      targetContext: task.targetContext,
      inputPrompt: task.prompt,
      assertions: task.assertions,
      fieldCatalogSnapshot: task.fieldCatalogSnapshot,
      assertionExtraction: task.assertionExtraction,
      inspectionEngineVersion: task.inspectionEngineVersion,
    });

    expect(run).toMatchObject({
      fieldCatalogSnapshot: task.fieldCatalogSnapshot,
      assertionExtraction: task.assertionExtraction,
      inspectionEngineVersion: "2.0.0",
    });
    expect(run.fieldCatalogSnapshot).not.toBe(task.fieldCatalogSnapshot);
    expect(run.assertionExtraction).not.toBe(task.assertionExtraction);

    task.fieldCatalogSnapshot?.fields[0].value_domain?.push(
      "mutated-after-run"
    );
    if (task.assertionExtraction) {
      task.assertionExtraction.status = "unresolved";
    }
    actorSnapshot.user.id = "mutated-user";
    actorSnapshot.roles.push("viewer");
    (task.targetContext.region as { name: string }).name = "mutated-task-region";
    if (task.assertions?.[0]) {
      task.assertions[0].description = "mutated task assertion";
    }
    expect(run.fieldCatalogSnapshot?.fields[0].value_domain).not.toContain(
      "mutated-after-run"
    );
    expect(run.assertionExtraction?.status).toBe("resolved");
    expect(run.actorSnapshot).toEqual({
      user: { id: "admin" },
      roles: ["admin"],
    });
    expect(run.targetContext).toEqual({
      region: { name: "region-a" },
      component_ids: ["service-1"],
    });
    expect(run.assertions?.[0].description).toBe("组件应运行");
  });
});
