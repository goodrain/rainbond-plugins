// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  buildLogicalMetricId,
  deduplicateScheduledTaskObservations,
} from "../../../src/server/scheduled-tasks/inspection-observation-deduplicator";
import type {
  AssertionFieldCatalogSnapshot,
  ScheduledTaskObservation,
} from "../../../src/server/scheduled-tasks/inspection-assertion-types";

function catalogSnapshot(
  metricKey: string,
  valueDomain: string[],
  fieldRefId = `snapshot:${metricKey}`
): AssertionFieldCatalogSnapshot {
  return {
    snapshot_id: "historical-snapshot",
    catalog_version: "historical-v1",
    fields: [
      {
        field_ref_id: fieldRefId,
        metric_key: metricKey,
        subject: "resource",
        value_type: "string",
        allowed_operators: ["equals"],
        allowed_quantifiers: ["single"],
        value_domain: valueDomain,
      },
    ],
  };
}

function observation(
  overrides: Partial<ScheduledTaskObservation> = {}
): ScheduledTaskObservation {
  return {
    subject: "pod",
    subject_name: "pod-a",
    subject_namespace: "default",
    subject_cluster: "cluster-a",
    field: "pod.ready",
    metric_key: "pod.ready",
    metric_ref_id: "4:pod-ready",
    actual: true,
    quality: "observed",
    source_tool: "rainbond_kube_list_resources",
    source_event_sequence: 4,
    source_path: "/items/0/ready",
    message: "pod ready",
    ...overrides,
  };
}

describe("inspection observation deduplication", () => {
  it("builds the same identity for canonically sorted dimensions", () => {
    const left = observation({ dimensions: { partition: "root", device: "sda" } });
    const right = observation({ dimensions: { device: "sda", partition: "root" } });

    expect(buildLogicalMetricId(left)).toBe(buildLogicalMetricId(right));
  });

  it("prefers subject uid over mutable names", () => {
    const left = observation({ subject_uid: "uid-a", subject_name: "pod-old" });
    const right = observation({ subject_uid: "uid-a", subject_name: "pod-new" });

    expect(buildLogicalMetricId(left)).toBe(buildLogicalMetricId(right));
  });

  it("merges equal canonical values only within one event and logical identity", () => {
    const result = deduplicateScheduledTaskObservations([
      observation({
        actual: { ready: true, restarts: 0 },
        provenance: [
          {
            source_tool: "rainbond_kube_list_resources",
            event_sequence: 4,
            metric_ref_id: "4:summary",
            source_path: "/summary_metrics/0/value",
          },
        ],
      }),
      observation({
        metric_ref_id: "4:legacy",
        actual: { restarts: 0, ready: true },
        source_path: "/items/0",
      }),
    ]);

    expect(result).toHaveLength(1);
    expect(result[0].quality).toBe("observed");
    expect(result[0].provenance).toEqual([
      expect.objectContaining({ metric_ref_id: "4:summary" }),
      expect.objectContaining({ metric_ref_id: "4:legacy" }),
    ]);
    expect(result[0].value_digest).toMatch(/^[a-f0-9]{64}$/);
    expect(result[0].evidence_ref_id).toBeTruthy();
  });

  it("marks conflicting values for one event and identity ambiguous", () => {
    const result = deduplicateScheduledTaskObservations([
      observation({ actual: true, metric_ref_id: "4:summary" }),
      observation({ actual: false, metric_ref_id: "4:legacy", source_path: "/items/0/ready" }),
    ]);

    expect(result).toHaveLength(1);
    expect(result[0]).toEqual(
      expect.objectContaining({
        quality: "ambiguous",
        provenance: [
          expect.objectContaining({ metric_ref_id: "4:summary" }),
          expect.objectContaining({ metric_ref_id: "4:legacy" }),
        ],
      })
    );
  });

  it.each([
    ["unit", { unit: "%" }, { unit: "percent" }],
    ["value type", { value_type: "string" }, { value_type: "boolean" }],
  ])(
    "marks ordinary logical observations with conflicting %s ambiguous",
    (_label, left, right) => {
      const result = deduplicateScheduledTaskObservations([
        observation({ metric_ref_id: "4:a", ...left }),
        observation({ metric_ref_id: "4:b", ...right }),
      ]);

      expect(result).toHaveLength(1);
      expect(result[0]).toEqual(
        expect.objectContaining({
          quality: "ambiguous",
          provenance: [
            expect.objectContaining({ metric_ref_id: "4:a" }),
            expect.objectContaining({ metric_ref_id: "4:b" }),
          ],
          message: expect.stringContaining("metadata"),
        })
      );
    }
  );

  it("marks conflicting completeness metadata within one batch ambiguous", () => {
    const result = deduplicateScheduledTaskObservations([
      observation({
        metric_ref_id: "4:a",
        batch_id: "batch-a",
        batch_complete: true,
        subject_count: 2,
        observed_subject_count: 2,
      }),
      observation({
        metric_ref_id: "4:b",
        batch_id: "batch-a",
        batch_complete: false,
        subject_count: 2,
        observed_subject_count: 1,
      }),
    ]);

    expect(result).toHaveLength(1);
    expect(result[0].quality).toBe("ambiguous");
    expect(result[0].batch_complete).toBe(false);
  });

  it("keeps different batch identities as separate observations", () => {
    const result = deduplicateScheduledTaskObservations([
      observation({
        metric_ref_id: "4:a",
        batch_id: "batch-a",
        batch_complete: true,
      }),
      observation({
        metric_ref_id: "4:b",
        batch_id: "batch-b",
        batch_complete: true,
      }),
    ]);

    expect(result).toHaveLength(2);
    expect(result.map((item) => item.batch_id)).toEqual(["batch-a", "batch-b"]);
    expect(result.every((item) => item.quality === "observed")).toBe(true);
    expect(new Set(result.map((item) => item.evidence_ref_id)).size).toBe(2);

    const repeated = deduplicateScheduledTaskObservations(result);
    expect(repeated).toEqual(result);
    expect(repeated).toHaveLength(2);
    expect(repeated.every((item) => item.quality === "observed")).toBe(true);
  });

  it("does not merge equal values from different pods", () => {
    const result = deduplicateScheduledTaskObservations([
      observation({ subject_uid: "pod-uid-a", subject_name: "pod-a" }),
      observation({
        subject_uid: "pod-uid-b",
        subject_name: "pod-b",
        metric_ref_id: "4:pod-ready-b",
        source_path: "/items/1/ready",
      }),
    ]);

    expect(result).toHaveLength(2);
    expect(new Set(result.map((item) => item.logical_metric_id)).size).toBe(2);
  });

  it("does not merge the same logical metric across events", () => {
    const result = deduplicateScheduledTaskObservations([
      observation({ source_event_sequence: 4, actual: true }),
      observation({ source_event_sequence: 5, metric_ref_id: "5:pod-ready", actual: true }),
    ]);

    expect(result).toHaveLength(2);
    expect(result.map((item) => item.source_event_sequence)).toEqual([4, 5]);
  });

  it("does not merge partition dimensions for the same node", () => {
    const result = deduplicateScheduledTaskObservations([
      observation({
        subject: "node",
        subject_uid: "node-uid",
        field: "node.disk.usage_percent",
        metric_key: "node.disk.usage_percent",
        dimensions: { partition: "root" },
        actual: 20,
      }),
      observation({
        subject: "node",
        subject_uid: "node-uid",
        field: "node.disk.usage_percent",
        metric_key: "node.disk.usage_percent",
        dimensions: { partition: "docker" },
        actual: 20,
        metric_ref_id: "4:docker",
      }),
    ]);

    expect(result).toHaveLength(2);
  });

  it("does not merge anonymous list members without a stable subject identity", () => {
    const result = deduplicateScheduledTaskObservations([
      observation({
        subject_uid: undefined,
        subject_name: undefined,
        subject_namespace: undefined,
        subject_cluster: undefined,
        metric_ref_id: "4:item-a",
        source_path: "/items/0/ready",
      }),
      observation({
        subject_uid: undefined,
        subject_name: undefined,
        subject_namespace: undefined,
        subject_cluster: undefined,
        metric_ref_id: "4:item-b",
        source_path: "/items/1/ready",
      }),
    ]);

    expect(result).toHaveLength(2);
  });

  it("uses source path before a duplicated metric ref for anonymous identity", () => {
    const result = deduplicateScheduledTaskObservations([
      observation({
        subject_uid: undefined,
        subject_name: undefined,
        subject_namespace: undefined,
        subject_cluster: undefined,
        metric_ref_id: "4:duplicated-id",
        source_path: "/items/0/ready",
      }),
      observation({
        subject_uid: undefined,
        subject_name: undefined,
        subject_namespace: undefined,
        subject_cluster: undefined,
        metric_ref_id: "4:duplicated-id",
        source_path: "/items/1/ready",
      }),
    ]);

    expect(result).toHaveLength(2);
    expect(new Set(result.map((item) => item.logical_metric_id)).size).toBe(2);
  });

  it("conservatively separates anonymous evidence when source path is missing", () => {
    const result = deduplicateScheduledTaskObservations([
      observation({
        subject_uid: undefined,
        subject_name: undefined,
        subject_namespace: undefined,
        subject_cluster: undefined,
        metric_ref_id: "4:duplicated-id",
        source_path: undefined,
      }),
      observation({
        subject_uid: undefined,
        subject_name: undefined,
        subject_namespace: undefined,
        subject_cluster: undefined,
        metric_ref_id: "4:duplicated-id",
        source_path: undefined,
      }),
    ]);

    expect(result).toHaveLength(2);
  });

  it("uses standardized summary evidence as primary when an adapter arrives first", () => {
    const result = deduplicateScheduledTaskObservations([
      observation({
        metric_ref_id: "4:adapter",
        source_path: "/service/status",
        provenance: [
          {
            source_tool: "rainbond_get_component_summary",
            event_sequence: 4,
            metric_ref_id: "4:adapter",
            source_path: "/service/status",
            adapter_id: "rainbond.component.status-copy.v1",
          },
        ],
      }),
      observation({
        metric_ref_id: "4:summary",
        source_path: "/summary_metrics/0/value",
        provenance: [
          {
            source_tool: "rainbond_get_component_summary",
            event_sequence: 4,
            metric_ref_id: "4:summary",
            source_path: "/summary_metrics/0/value",
          },
        ],
      }),
    ]);

    expect(result).toHaveLength(1);
    expect(result[0].metric_ref_id).toBe("4:summary");
    expect(result[0].source_path).toBe("/summary_metrics/0/value");
  });

  it("canonicalizes catalog string values without changing the primary evidence", () => {
    const result = deduplicateScheduledTaskObservations(
      [
        observation({
          subject: "component",
          field: "component.status",
          metric_key: "component.status",
          actual: " Closed ",
          metric_ref_id: "4:summary",
        }),
        observation({
          subject: "component",
          field: "component.status",
          metric_key: "component.status",
          actual: "closed",
          metric_ref_id: "4:adapter",
        }),
      ],
      catalogSnapshot("component.status", ["running", "closed"])
    );

    expect(result).toHaveLength(1);
    expect(result[0].quality).toBe("observed");
    expect(result[0].actual).toBe(" Closed ");
  });

  it("uses a frozen historical field ref value domain instead of the current catalog", () => {
    const snapshot = catalogSnapshot(
      "custom.lifecycle",
      ["ONLINE", "OFFLINE"],
      "historical:custom-lifecycle"
    );
    const result = deduplicateScheduledTaskObservations(
      [
        observation({
          field: "custom.lifecycle",
          metric_key: "custom.lifecycle",
          catalog_field_ref_id: "historical:custom-lifecycle",
          actual: "online",
          metric_ref_id: "4:summary",
        }),
        observation({
          field: "custom.lifecycle",
          metric_key: "custom.lifecycle",
          catalog_field_ref_id: "historical:custom-lifecycle",
          actual: "ONLINE",
          metric_ref_id: "4:adapter",
        }),
      ],
      snapshot
    );

    expect(result).toHaveLength(1);
    expect(result[0].quality).toBe("observed");
  });

  it("defers canonicalization when composite fields for one metric disagree", () => {
    const snapshot: AssertionFieldCatalogSnapshot = {
      snapshot_id: "composite-snapshot",
      catalog_version: "composite-v1",
      fields: [
        {
          field_ref_id: "current:health",
          metric_key: "custom.health",
          subject: "resource",
          value_type: "string",
          allowed_operators: ["equals"],
          allowed_quantifiers: ["single"],
          value_domain: ["ONLINE", "OFFLINE"],
        },
        {
          field_ref_id: "legacy:health",
          metric_key: "custom.health",
          subject: "resource",
          value_type: "string",
          allowed_operators: ["equals"],
          allowed_quantifiers: ["single"],
          value_domain: ["UP", "DOWN"],
        },
      ],
    };
    const result = deduplicateScheduledTaskObservations(
      [
        observation({
          field: "custom.health",
          metric_key: "custom.health",
          actual: "ONLINE",
          metric_ref_id: "4:current",
        }),
        observation({
          field: "custom.health",
          metric_key: "custom.health",
          actual: "UP",
          metric_ref_id: "4:legacy",
        }),
      ],
      snapshot
    );

    expect(result).toHaveLength(2);
    expect(result.map((item) => item.actual)).toEqual(["ONLINE", "UP"]);
    expect(result.every((item) => item.quality === "observed")).toBe(true);
    expect(result.every((item) => item.canonicalization_deferred)).toBe(true);
    expect(result[0].candidate_catalog_field_ref_ids).toEqual([
      "current:health",
      "legacy:health",
    ]);
  });

  it("still merges exact conservative values while canonicalization is deferred", () => {
    const snapshot: AssertionFieldCatalogSnapshot = {
      snapshot_id: "composite-snapshot",
      catalog_version: "composite-v1",
      fields: [
        {
          field_ref_id: "current:health",
          metric_key: "custom.health",
          subject: "resource",
          value_type: "string",
          allowed_operators: ["equals"],
          allowed_quantifiers: ["single"],
          value_domain: ["ONLINE", "OFFLINE"],
        },
        {
          field_ref_id: "legacy:health",
          metric_key: "custom.health",
          subject: "resource",
          value_type: "string",
          allowed_operators: ["equals"],
          allowed_quantifiers: ["single"],
          value_domain: ["UP", "DOWN"],
        },
      ],
    };
    const result = deduplicateScheduledTaskObservations(
      [
        observation({
          field: "custom.health",
          metric_key: "custom.health",
          actual: " UP ",
          metric_ref_id: "4:a",
        }),
        observation({
          field: "custom.health",
          metric_key: "custom.health",
          actual: "UP",
          metric_ref_id: "4:b",
        }),
      ],
      snapshot
    );

    expect(result).toHaveLength(1);
    expect(result[0].quality).toBe("observed");
    expect(result[0].canonicalization_deferred).toBe(true);
    expect(result[0].actual).toBe(" UP ");
  });

  it.each([
    ["unknown", "missing:custom-status"],
    ["metric mismatch", "historical:other-status"],
  ])(
    "marks an explicit %s catalog field ref unsupported",
    (_label, fieldRefId) => {
      const snapshot: AssertionFieldCatalogSnapshot = {
        snapshot_id: "historical-snapshot",
        catalog_version: "historical-v1",
        fields: [
          {
            field_ref_id: "historical:custom-status",
            metric_key: "custom.status",
            subject: "resource",
            value_type: "string",
            allowed_operators: ["equals"],
            allowed_quantifiers: ["single"],
            value_domain: ["ONLINE", "OFFLINE"],
          },
          {
            field_ref_id: "historical:other-status",
            metric_key: "other.status",
            subject: "resource",
            value_type: "string",
            allowed_operators: ["equals"],
            allowed_quantifiers: ["single"],
            value_domain: ["UP", "DOWN"],
          },
        ],
      };
      const result = deduplicateScheduledTaskObservations(
        [
          observation({
            field: "custom.status",
            metric_key: "custom.status",
            catalog_field_ref_id: fieldRefId,
            actual: "ONLINE",
          }),
        ],
        snapshot
      );

      expect(result).toHaveLength(1);
      expect(result[0]).toEqual(
        expect.objectContaining({
          quality: "unsupported",
          catalog_validation_error: expect.stringContaining(fieldRefId),
          candidate_catalog_field_ref_ids: ["historical:custom-status"],
          actual: "ONLINE",
        })
      );
    }
  );

  it("keeps invalid catalog evidence separate from valid evidence for one logical metric", () => {
    const snapshot = catalogSnapshot(
      "custom.status",
      ["ONLINE", "OFFLINE"],
      "historical:custom-status"
    );
    const result = deduplicateScheduledTaskObservations(
      [
        observation({
          field: "custom.status",
          metric_key: "custom.status",
          catalog_field_ref_id: "missing:custom-status",
          actual: "ONLINE",
          metric_ref_id: "4:invalid",
        }),
        observation({
          field: "custom.status",
          metric_key: "custom.status",
          catalog_field_ref_id: "historical:custom-status",
          actual: "ONLINE",
          metric_ref_id: "4:valid",
        }),
      ],
      snapshot
    );

    expect(result).toHaveLength(2);
    expect(result.map((item) => item.quality)).toEqual([
      "unsupported",
      "observed",
    ]);
    expect(result[1]).toEqual(
      expect.objectContaining({
        metric_ref_id: "4:valid",
        actual: "ONLINE",
      })
    );
  });

  it("does not lowercase arbitrary strings outside a catalog value domain", () => {
    const result = deduplicateScheduledTaskObservations([
      observation({
        field: "custom.status",
        metric_key: "custom.status",
        actual: "Ready",
        metric_ref_id: "4:a",
      }),
      observation({
        field: "custom.status",
        metric_key: "custom.status",
        actual: "ready",
        metric_ref_id: "4:b",
      }),
    ]);

    expect(result).toHaveLength(1);
    expect(result[0].quality).toBe("ambiguous");
  });

  it("merges strictly compatible observations that share an explicit evidence ref", () => {
    const result = deduplicateScheduledTaskObservations([
      observation({ evidence_ref_id: "shared-ref", actual: "Running" }),
      observation({
        evidence_ref_id: "shared-ref",
        metric_ref_id: "4:second",
        actual: "Running",
      }),
    ]);

    expect(result).toHaveLength(1);
    expect(result[0].evidence_ref_id).toBe("shared-ref");
    expect(result[0].quality).toBe("observed");
    expect(result[0].provenance).toHaveLength(2);
  });

  it("collapses a cross-event explicit evidence ref reuse as ambiguous", () => {
    const result = deduplicateScheduledTaskObservations([
      observation({ evidence_ref_id: "reused-ref", actual: "Running" }),
      observation({
        evidence_ref_id: "reused-ref",
        source_event_sequence: 5,
        metric_ref_id: "5:second",
        actual: "Running",
      }),
    ]);

    expect(result).toHaveLength(1);
    expect(result[0]).toEqual(
      expect.objectContaining({
        evidence_ref_id: "reused-ref",
        quality: "ambiguous",
        message: expect.stringContaining("reused-ref"),
      })
    );
  });

  it("collapses a cross-path explicit evidence ref reuse as ambiguous", () => {
    const result = deduplicateScheduledTaskObservations([
      observation({ evidence_ref_id: "reused-ref", actual: "Running" }),
      observation({
        evidence_ref_id: "reused-ref",
        metric_ref_id: "4:second",
        source_path: "/items/1/ready",
        actual: "Running",
      }),
    ]);

    expect(result).toHaveLength(1);
    expect(result[0].quality).toBe("ambiguous");
  });

  it.each([
    ["unit", { unit: "%" }, { unit: "percent" }],
    ["value type", { value_type: "string" }, { value_type: "object" }],
  ])(
    "collapses an explicit evidence ref %s mismatch as ambiguous",
    (_label, left, right) => {
      const result = deduplicateScheduledTaskObservations([
        observation({ evidence_ref_id: "reused-ref", ...left }),
        observation({
          evidence_ref_id: "reused-ref",
          metric_ref_id: "4:second",
          ...right,
        }),
      ]);

      expect(result).toHaveLength(1);
      expect(result[0].quality).toBe("ambiguous");
    }
  );

  it("collapses an explicit evidence ref identity collision into one ambiguous item", () => {
    const result = deduplicateScheduledTaskObservations([
      observation({
        evidence_ref_id: "colliding-ref",
        subject_uid: "pod-uid-a",
        metric_ref_id: "4:pod-a",
      }),
      observation({
        evidence_ref_id: "colliding-ref",
        subject_uid: "pod-uid-b",
        subject_name: "pod-b",
        metric_ref_id: "4:pod-b",
        source_path: "/items/1/ready",
      }),
    ]);

    expect(result).toHaveLength(1);
    expect(result[0]).toEqual(
      expect.objectContaining({
        evidence_ref_id: "colliding-ref",
        quality: "ambiguous",
        logical_metric_id: expect.stringContaining("evidence_ref_collision"),
        message: expect.stringContaining("colliding-ref"),
        provenance: [
          expect.objectContaining({ metric_ref_id: "4:pod-a" }),
          expect.objectContaining({ metric_ref_id: "4:pod-b" }),
        ],
      })
    );

    const differentValueCollision = deduplicateScheduledTaskObservations([
      observation({
        evidence_ref_id: "colliding-ref",
        subject_uid: "pod-uid-a",
        metric_ref_id: "4:pod-a",
      }),
      observation({
        evidence_ref_id: "colliding-ref",
        subject_uid: "pod-uid-b",
        metric_ref_id: "4:pod-b",
        actual: false,
      }),
    ]);
    expect(differentValueCollision[0].value_digest).not.toBe(
      result[0].value_digest
    );
  });
});
