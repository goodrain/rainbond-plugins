// @vitest-environment node
import { describe, expect, it } from "vitest";
import { mapScheduledTaskObservations } from "../../../src/server/scheduled-tasks/inspection-observation-mapper";
import type { ScheduledTaskRunEventRecord } from "../../../src/server/stores/scheduled-task-store";
import type { AssertionFieldCatalogSnapshot } from "../../../src/server/scheduled-tasks/inspection-assertion-types";

describe("mapScheduledTaskObservations", () => {
  it("maps component summary status and port exposure from structured output", () => {
    const events: ScheduledTaskRunEventRecord[] = [
      {
        tenantId: "shared",
        taskRunId: "tr1",
        sequence: 3,
        eventType: "tool.finished",
        eventData: {
          tool_name: "rainbond_get_component_summary",
          output_summary: {
            structuredContent: {
              service: {
                service_cname: "nginx",
                status: "running",
              },
              ports: [
                {
                  container_port: 80,
                  is_inner_service: true,
                  is_outer_service: false,
                },
              ],
            },
          },
        },
        createdAt: "2026-07-17T00:00:00.000Z",
      },
    ];

    expect(
      mapScheduledTaskObservations(events, {
        component_id: "target-component",
        region_name: "region-a",
      })
    ).toEqual([
      expect.objectContaining({
        field: "component.status",
        actual: "running",
        subject_name: "nginx",
        subject_cluster: "region-a",
        source_tool: "rainbond_get_component_summary",
        source_event_sequence: 3,
      }),
      expect.objectContaining({
        field: "component.port.80.inner_service",
        subject_name: "nginx",
        subject_cluster: "region-a",
        actual: true,
        source_path: "/ports/0/is_inner_service",
        provenance: [
          expect.objectContaining({ source_path: "/ports/0/is_inner_service" }),
        ],
      }),
      expect.objectContaining({
        field: "component.port.80.outer_service",
        subject_name: "nginx",
        subject_cluster: "region-a",
        actual: false,
        source_path: "/ports/0/is_outer_service",
        provenance: [
          expect.objectContaining({ source_path: "/ports/0/is_outer_service" }),
        ],
      }),
    ]);
  });

  it("maps standardized summary metrics without depending on tool-specific shapes", () => {
    const events: ScheduledTaskRunEventRecord[] = [
      {
        tenantId: "shared",
        taskRunId: "tr1",
        sequence: 2,
        eventType: "tool.finished",
        eventData: {
          tool_name: "rainbond_get_region_node_detail",
          output_summary: {
            structuredContent: {
              summary_metrics: [
                {
                  subject: "node",
                  field: "node.disk.usage_percent",
                  value: 85.6,
                  unit: "%",
                  message: "节点磁盘使用率为 85.6%",
                },
              ],
            },
          },
        },
        createdAt: "2026-07-17T00:00:00.000Z",
      },
    ];

    expect(mapScheduledTaskObservations(events)).toEqual([
      expect.objectContaining({
        subject: "node",
        field: "node.disk.usage_percent",
        metric_key: "node.disk.usage_percent",
        metric_ref_id: "2:0",
        observed_at: "2026-07-17T00:00:00.000Z",
        quality: "observed",
        actual: 85.6,
        source_tool: "rainbond_get_region_node_detail",
        source_event_sequence: 2,
      }),
    ]);
  });

  it("maps v1 metric identity and skips unsupported metrics", () => {
    const events: ScheduledTaskRunEventRecord[] = [
      {
        tenantId: "shared",
        taskRunId: "tr1",
        sequence: 9,
        eventType: "tool.finished",
        eventData: {
          tool_name: "rainbond_kube_list_resources",
          output_summary: {
            structuredContent: {
              summary_metrics: [
                {
                  schema_version: "v1",
                  metric_id: "pod-ready-a",
                  metric_key: "pod.ready",
                  subject: {
                    kind: "pod",
                    name: "ai-kube-smoke-test",
                    namespace: "rbd-plugins",
                  },
                  value: true,
                  value_type: "boolean",
                  observed_at: "2026-07-17T08:00:00.000Z",
                  quality: "observed",
                  source_path: "items[0].ready",
                },
                {
                  schema_version: "v1",
                  metric_id: "unsupported",
                  metric_key: "pod.restart_count",
                  subject: { kind: "pod", name: "unknown" },
                  value: undefined,
                  quality: "unsupported",
                },
              ],
            },
          },
        },
        createdAt: "2026-07-17T00:00:00.000Z",
      },
    ];

    expect(mapScheduledTaskObservations(events)).toEqual([
      expect.objectContaining({
        subject: "pod",
        subject_name: "ai-kube-smoke-test",
        subject_namespace: "rbd-plugins",
        field: "pod.ready",
        metric_key: "pod.ready",
        metric_ref_id: "9:pod-ready-a",
        actual: true,
        observed_at: "2026-07-17T08:00:00.000Z",
        quality: "observed",
        source_path: "items[0].ready",
      }),
    ]);
  });

  it("preserves legacy top-level subject identities as distinct objects", () => {
    const events: ScheduledTaskRunEventRecord[] = [
      {
        tenantId: "shared",
        taskRunId: "tr1",
        sequence: 15,
        eventType: "tool.finished",
        eventData: {
          tool_name: "rainbond_get_component_summary",
          output_summary: {
            structuredContent: {
              summary_metrics: [
                {
                  metric_id: "component-a",
                  metric_key: "component.status",
                  subject: "component",
                  subject_uid: "uid-a",
                  value: "running",
                },
                {
                  metric_id: "component-b",
                  metric_key: "component.status",
                  subject: "component",
                  subject_uid: "uid-b",
                  value: "running",
                },
              ],
            },
          },
        },
        createdAt: "2026-07-17T01:01:20.261Z",
      },
    ];

    const observations = mapScheduledTaskObservations(events);
    expect(observations).toHaveLength(2);
    expect(observations.map((item) => item.subject_uid)).toEqual(["uid-a", "uid-b"]);
  });

  it("never replaces explicit summary subjects with the target context", () => {
    const events: ScheduledTaskRunEventRecord[] = [
      {
        tenantId: "shared",
        taskRunId: "tr1",
        sequence: 16,
        eventType: "tool.finished",
        eventData: {
          tool_name: "rainbond_get_component_summary",
          output_summary: {
            structuredContent: {
              summary_metrics: [
                {
                  metric_id: "component-a",
                  metric_key: "component.status",
                  subject: { kind: "component", name: "component-a" },
                  value: "running",
                },
                {
                  metric_id: "component-b",
                  metric_key: "component.status",
                  subject: { kind: "component", name: "component-b" },
                  value: "running",
                },
              ],
            },
          },
        },
        createdAt: "2026-07-17T01:01:20.261Z",
      },
    ];

    const observations = mapScheduledTaskObservations(events, {
      component_id: "target-component",
      component_uid: "target-component-uid",
    });
    expect(observations).toHaveLength(2);
    expect(observations.map((item) => item.subject_name)).toEqual([
      "component-a",
      "component-b",
    ]);
  });

  it("keeps multiple anonymous summary subjects isolated from target fallback", () => {
    const events: ScheduledTaskRunEventRecord[] = [
      {
        tenantId: "shared",
        taskRunId: "tr1",
        sequence: 21,
        eventType: "tool.finished",
        eventData: {
          tool_name: "rainbond_get_component_summary",
          output_summary: {
            structuredContent: {
              summary_metrics: [
                {
                  metric_id: "anonymous-a",
                  metric_key: "component.status",
                  subject: "component",
                  value: "running",
                },
                {
                  metric_id: "anonymous-b",
                  metric_key: "component.status",
                  subject: "component",
                  value: "running",
                },
              ],
              service: { status: "running" },
            },
          },
        },
        createdAt: "2026-07-17T01:01:20.261Z",
      },
    ];

    const observations = mapScheduledTaskObservations(events, {
      component_id: "target-component",
      component_uid: "target-uid",
    });
    expect(observations).toHaveLength(2);
    expect(observations.map((item) => item.subject_uid)).toEqual([
      undefined,
      undefined,
    ]);
    expect(observations.map((item) => item.subject_name)).toEqual([
      undefined,
      undefined,
    ]);
  });

  it("assigns one canonical explicit subject bundle to summary and adapter evidence", () => {
    const events: ScheduledTaskRunEventRecord[] = [
      {
        tenantId: "shared",
        taskRunId: "tr1",
        sequence: 22,
        eventType: "tool.finished",
        eventData: {
          tool_name: "rainbond_get_component_summary",
          output_summary: {
            structuredContent: {
              summary_metrics: [
                {
                  metric_id: "summary-status",
                  metric_key: "component.status",
                  subject: { kind: "component", name: "summary-name" },
                  value: "closed",
                },
              ],
              service: {
                service_uid: "raw-uid",
                service_cname: "raw-name",
                status: "closed",
              },
            },
          },
        },
        createdAt: "2026-07-17T01:01:20.261Z",
      },
    ];

    const observations = mapScheduledTaskObservations(events, {
      component_uid: "target-uid",
      component_id: "summary-name",
      component_name: "raw-name",
    });
    expect(observations).toHaveLength(1);
    expect(observations[0]).toEqual(
      expect.objectContaining({
        subject_uid: "raw-uid",
        subject_name: "summary-name",
        quality: "observed",
        provenance: [
          expect.objectContaining({ metric_ref_id: "22:summary-status" }),
          expect.objectContaining({
            adapter_id: "rainbond.component.status-copy.v1",
          }),
        ],
      })
    );
  });

  it.each([
    [
      "name",
      { kind: "component", name: "summary-a" },
      "raw-b",
      /name/i,
    ],
    [
      "kind",
      { kind: "workload", name: "same-name" },
      "same-name",
      /kind/i,
    ],
  ])(
    "marks undeclared subject %s differences ambiguous",
    (_label, summarySubject, rawName, reasonPattern) => {
      const events: ScheduledTaskRunEventRecord[] = [
        {
          tenantId: "shared",
          taskRunId: "tr1",
          sequence: 27,
          eventType: "tool.finished",
          eventData: {
            tool_name: "rainbond_get_component_summary",
            output_summary: {
              structuredContent: {
                summary_metrics: [
                  {
                    metric_id: "summary-status",
                    metric_key: "component.status",
                    subject: summarySubject,
                    value: "closed",
                  },
                ],
                service: {
                  service_cname: rawName,
                  status: "closed",
                },
              },
            },
          },
          createdAt: "2026-07-17T01:01:20.261Z",
        },
      ];

      const observations = mapScheduledTaskObservations(events, {
        component_id: "unrelated-target",
      });
      expect(observations).toHaveLength(1);
      expect(observations[0]).toEqual(
        expect.objectContaining({
          quality: "ambiguous",
          identity_conflict_reason: expect.stringMatching(reasonPattern),
          provenance: [
            expect.objectContaining({ metric_ref_id: "27:summary-status" }),
            expect.objectContaining({
              adapter_id: "rainbond.component.status-copy.v1",
            }),
          ],
        })
      );
    }
  );

  it("allows name changes when summary and raw evidence share a stable uid", () => {
    const events: ScheduledTaskRunEventRecord[] = [
      {
        tenantId: "shared",
        taskRunId: "tr1",
        sequence: 28,
        eventType: "tool.finished",
        eventData: {
          tool_name: "rainbond_get_component_summary",
          output_summary: {
            structuredContent: {
              summary_metrics: [
                {
                  metric_id: "summary-status",
                  metric_key: "component.status",
                  subject: {
                    kind: "component",
                    uid: "stable-uid",
                    name: "old-name",
                  },
                  value: "closed",
                },
              ],
              service: {
                service_uid: "stable-uid",
                service_cname: "new-name",
                status: "closed",
              },
            },
          },
        },
        createdAt: "2026-07-17T01:01:20.261Z",
      },
    ];

    const observations = mapScheduledTaskObservations(events, {
      component_id: "unrelated-target",
    });
    expect(observations).toHaveLength(1);
    expect(observations[0]).toEqual(
      expect.objectContaining({
        subject_uid: "stable-uid",
        subject_name: "old-name",
        quality: "observed",
        identity_conflict_reason: undefined,
        provenance: [
          expect.objectContaining({ metric_ref_id: "28:summary-status" }),
          expect.objectContaining({
            adapter_id: "rainbond.component.status-copy.v1",
          }),
        ],
      })
    );
  });

  it("turns explicit summary and raw identity conflicts into one ambiguous evidence group", () => {
    const events: ScheduledTaskRunEventRecord[] = [
      {
        tenantId: "shared",
        taskRunId: "tr1",
        sequence: 24,
        eventType: "tool.finished",
        eventData: {
          tool_name: "rainbond_get_component_summary",
          output_summary: {
            structuredContent: {
              context_id: "raw-cluster",
              summary_metrics: [
                {
                  metric_id: "summary-status",
                  metric_key: "component.status",
                  subject: {
                    kind: "component",
                    uid: "summary-uid",
                    name: "component-a",
                    namespace: "summary-ns",
                    cluster: "summary-cluster",
                  },
                  value: "closed",
                },
              ],
              service: {
                service_uid: "raw-uid",
                service_cname: "component-a",
                namespace: "raw-ns",
                status: "closed",
              },
            },
          },
        },
        createdAt: "2026-07-17T01:01:20.261Z",
      },
    ];

    const observations = mapScheduledTaskObservations(events, {
      component_uid: "target-uid",
      component_id: "target-name",
      region_name: "target-cluster",
    });
    expect(observations).toHaveLength(1);
    expect(observations[0]).toEqual(
      expect.objectContaining({
        quality: "ambiguous",
        identity_conflict_reason: expect.stringMatching(/uid.*namespace.*cluster/i),
        provenance: [
          expect.objectContaining({ metric_ref_id: "24:summary-status" }),
          expect.objectContaining({
            adapter_id: "rainbond.component.status-copy.v1",
          }),
        ],
      })
    );
  });

  it("maps explicit batch metadata without inferring Kubernetes pagination completeness", () => {
    const events: ScheduledTaskRunEventRecord[] = [
      {
        tenantId: "shared",
        taskRunId: "tr1",
        sequence: 17,
        eventType: "tool.finished",
        eventData: {
          tool_name: "rainbond_kube_list_resources",
          output_summary: {
            structuredContent: {
              batch_id: "structured-batch",
              batch_complete: true,
              limit: 1,
              continue: "next-page",
              summary_metrics: [
                {
                  metric_id: "pod-a",
                  metric_key: "pod.ready",
                  subject: { kind: "pod", uid: "uid-a", name: "pod-a" },
                  value: true,
                  batch_id: "metric-batch",
                  batch_complete: true,
                },
                {
                  metric_id: "pod-b",
                  metric_key: "pod.ready",
                  subject: { kind: "pod", uid: "uid-b", name: "pod-b" },
                  value: true,
                },
              ],
            },
          },
        },
        createdAt: "2026-07-17T01:01:20.261Z",
      },
      {
        tenantId: "shared",
        taskRunId: "tr1",
        sequence: 18,
        eventType: "tool.finished",
        eventData: {
          tool_name: "rainbond_kube_list_resources",
          output_summary: {
            structuredContent: {
              limit: 100,
              continue: "",
              summary_metrics: [
                {
                  metric_id: "pod-c",
                  metric_key: "pod.ready",
                  subject: { kind: "pod", uid: "uid-c", name: "pod-c" },
                  value: true,
                },
              ],
            },
          },
        },
        createdAt: "2026-07-17T01:01:21.261Z",
      },
    ];

    const observations = mapScheduledTaskObservations(events);
    expect(observations.map((item) => [item.batch_id, item.batch_complete])).toEqual([
      ["metric-batch", false],
      ["structured-batch", false],
      [undefined, undefined],
    ]);
  });

  it("maps complete and partial batch envelopes as non-metric evidence", () => {
    const events: ScheduledTaskRunEventRecord[] = [
      {
        tenantId: "shared",
        taskRunId: "tr1",
        sequence: 25,
        eventType: "tool.finished",
        eventData: {
          tool_name: "rainbond_kube_list_resources",
          output_summary: {
            structuredContent: {
              context_id: "region-a",
              summary_metrics: [],
              summary_batches: [
                {
                  evidence_kind: "batch",
                  batch_id: "empty-pods",
                  batch_complete: true,
                  batch_metric_keys: ["pod.ready"],
                  subject_count: 0,
                  observed_subject_count: 0,
                  scope: {
                    cluster: "region-a",
                    kind: "Pod",
                    namespace: "default",
                  },
                },
              ],
            },
          },
        },
        createdAt: "2026-07-17T01:01:20.261Z",
      },
      {
        tenantId: "shared",
        taskRunId: "tr1",
        sequence: 26,
        eventType: "tool.finished",
        eventData: {
          tool_name: "rainbond_kube_list_resources",
          output_summary: {
            structuredContent: {
              context_id: "region-a",
              summary_metrics: [],
              summary_batches: [
                {
                  evidence_kind: "batch",
                  batch_id: "partial-pods",
                  batch_complete: false,
                  batch_metric_keys: ["pod.phase"],
                  subject_count: 2,
                  observed_subject_count: 1,
                  continue: "next-page",
                  scope: {
                    cluster: "region-a",
                    kind: "Pod",
                    namespace: "default",
                  },
                },
              ],
            },
          },
        },
        createdAt: "2026-07-17T01:01:21.261Z",
      },
    ];

    const observations = mapScheduledTaskObservations(events);
    expect(observations).toHaveLength(2);
    expect(observations).toEqual([
      expect.objectContaining({
        evidence_kind: "batch",
        batch_id: "empty-pods",
        batch_complete: true,
        batch_metric_keys: ["pod.ready"],
        subject_count: 0,
        observed_subject_count: 0,
      }),
      expect.objectContaining({
        evidence_kind: "batch",
        batch_id: "partial-pods",
        batch_complete: false,
        batch_metric_keys: ["pod.phase"],
        subject_count: 2,
        observed_subject_count: 1,
      }),
    ]);
  });

  it("keeps explicit summary cluster and fills only missing cluster identity", () => {
    const events: ScheduledTaskRunEventRecord[] = [
      {
        tenantId: "shared",
        taskRunId: "tr1",
        sequence: 19,
        eventType: "tool.finished",
        eventData: {
          tool_name: "rainbond_kube_list_resources",
          output_summary: {
            structuredContent: {
              context_id: "structured-cluster",
              summary_metrics: [
                {
                  metric_id: "pod-a",
                  metric_key: "pod.ready",
                  subject: { kind: "pod", uid: "uid-a", cluster: "metric-cluster" },
                  value: true,
                },
                {
                  metric_id: "pod-b",
                  metric_key: "pod.ready",
                  subject: { kind: "pod", uid: "uid-b" },
                  value: true,
                },
              ],
            },
          },
        },
        createdAt: "2026-07-17T01:01:20.261Z",
      },
    ];

    const observations = mapScheduledTaskObservations(events, {
      region_name: "target-cluster",
    });
    expect(observations.map((item) => item.subject_cluster)).toEqual([
      "metric-cluster",
      "structured-cluster",
    ]);
  });

  it("normalizes values with the frozen run field catalog snapshot", () => {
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
      ],
    };
    const events: ScheduledTaskRunEventRecord[] = [
      {
        tenantId: "shared",
        taskRunId: "tr1",
        sequence: 23,
        eventType: "tool.finished",
        eventData: {
          tool_name: "custom_tool",
          output_summary: {
            structuredContent: {
              summary_metrics: [
                {
                  metric_id: "a",
                  metric_key: "custom.status",
                  field_ref_id: "historical:custom-status",
                  subject: { kind: "resource", name: "resource-a" },
                  value: "online",
                },
                {
                  metric_id: "b",
                  metric_key: "custom.status",
                  field_ref_id: "historical:custom-status",
                  subject: { kind: "resource", name: "resource-a" },
                  value: "ONLINE",
                },
              ],
            },
          },
        },
        createdAt: "2026-07-17T01:01:20.261Z",
      },
    ];

    const observations = mapScheduledTaskObservations(events, undefined, snapshot);
    expect(observations).toHaveLength(1);
    expect(observations[0].quality).toBe("observed");
  });

  it("derives node disk usage percent from legacy node detail partition fields", () => {
    const events: ScheduledTaskRunEventRecord[] = [
      {
        tenantId: "shared",
        taskRunId: "tr1",
        sequence: 8,
        eventType: "tool.finished",
        eventData: {
          tool_name: "rainbond_get_region_node_detail",
          output_summary: {
            structuredContent: {
              name: "node",
              req_root_partition: 126.25462341308594,
              cap_root_partition: 147.3513221740723,
              req_docker_partition: 126.25462341308594,
              cap_docker_partition: 147.3513221740723,
              summary_metrics: [],
            },
          },
        },
        createdAt: "2026-07-17T01:01:20.261Z",
      },
    ];

    expect(mapScheduledTaskObservations(events)).toEqual([
      expect.objectContaining({
        subject: "node",
        subject_name: "node",
        field: "node.disk.usage_percent",
        metric_key: "node.disk.usage_percent",
        metric_ref_id: "8:node.disk.usage_percent:root",
        dimensions: { partition: "root" },
        actual: 85.68,
        unit: "%",
        quality: "observed",
        source_path: "/req_root_partition,/cap_root_partition",
        provenance: [
          expect.objectContaining({
            adapter_id: "rainbond.node.disk.partition-usage.v1",
            source_path: "/req_root_partition,/cap_root_partition",
          }),
        ],
      }),
      expect.objectContaining({
        dimensions: { partition: "docker" },
        metric_ref_id: "8:node.disk.usage_percent:docker",
        actual: 85.68,
        source_path: "/req_docker_partition,/cap_docker_partition",
      }),
    ]);
  });

  it("keeps root and docker adapter operands isolated", () => {
    const events: ScheduledTaskRunEventRecord[] = [
      {
        tenantId: "shared",
        taskRunId: "tr1",
        sequence: 10,
        eventType: "tool.finished",
        eventData: {
          tool_name: "rainbond_get_region_node_detail",
          output_summary: {
            structuredContent: {
              name: "node-a",
              req_root_partition: 20,
              cap_root_partition: 100,
              req_docker_partition: 90,
              cap_docker_partition: 120,
            },
          },
        },
        createdAt: "2026-07-17T01:01:20.261Z",
      },
    ];

    const observations = mapScheduledTaskObservations(events);
    expect(observations.map((item) => [item.dimensions?.partition, item.actual])).toEqual([
      ["root", 20],
      ["docker", 75],
    ]);
    expect(observations[0].batch_id).toBe(observations[1].batch_id);
    expect(observations.map((item) => item.batch_complete)).toEqual([true, true]);
    expect(observations.map((item) => item.subject_cluster)).toEqual([
      undefined,
      undefined,
    ]);
  });

  it("marks a partial adapter recipe set incomplete", () => {
    const events: ScheduledTaskRunEventRecord[] = [
      {
        tenantId: "shared",
        taskRunId: "tr1",
        sequence: 20,
        eventType: "tool.finished",
        eventData: {
          tool_name: "rainbond_get_region_node_detail",
          output_summary: {
            structuredContent: {
              name: "node-a",
              req_root_partition: 20,
              cap_root_partition: 100,
              req_docker_partition: 90,
              cap_docker_partition: 0,
            },
          },
        },
        createdAt: "2026-07-17T01:01:20.261Z",
      },
    ];

    const observations = mapScheduledTaskObservations(events, {
      region_name: "region-a",
    });
    expect(observations).toHaveLength(1);
    expect(observations[0]).toEqual(
      expect.objectContaining({
        dimensions: { partition: "root" },
        batch_id: expect.stringContaining("rainbond.node.disk.partition-usage.v1"),
        batch_complete: false,
        subject_cluster: "region-a",
        unit: "%",
      })
    );
  });

  it("merges summary and legacy component status for one target", () => {
    const events: ScheduledTaskRunEventRecord[] = [
      {
        tenantId: "shared",
        taskRunId: "tr1",
        sequence: 11,
        eventType: "tool.finished",
        eventData: {
          tool_name: "rainbond_get_component_summary",
          output_summary: {
            structuredContent: {
              summary_metrics: [
                {
                  metric_id: "component-status",
                  metric_key: "component.status",
                  subject: { kind: "component", name: "svc-a" },
                  value: "closed",
                  source_path: "/summary_metrics/0/value",
                },
              ],
              service: { service_id: "svc-a", status: "closed" },
            },
          },
        },
        createdAt: "2026-07-17T01:01:20.261Z",
      },
    ];

    const observations = mapScheduledTaskObservations(events, {
      component_id: "svc-a",
      region_name: "region-a",
    });
    expect(observations).toHaveLength(1);
    expect(observations[0]).toEqual(
      expect.objectContaining({
        logical_metric_id: expect.any(String),
        actual: "closed",
        quality: "observed",
        batch_complete: true,
        subject_cluster: "region-a",
        provenance: [
          expect.objectContaining({
            metric_ref_id: "11:component-status",
            source_path: "/summary_metrics/0/value",
          }),
          expect.objectContaining({
            adapter_id: "rainbond.component.status-copy.v1",
            source_path: "/service/status",
          }),
        ],
      })
    );
  });

  it("ignores structured content from non tool.finished events", () => {
    const events: ScheduledTaskRunEventRecord[] = [
      {
        tenantId: "shared",
        taskRunId: "tr1",
        sequence: 12,
        eventType: "tool.started",
        eventData: {
          tool_name: "rainbond_get_component_summary",
          output_summary: {
            structuredContent: {
              summary_metrics: [
                {
                  metric_key: "component.status",
                  subject: { kind: "component", name: "svc-a" },
                  value: "closed",
                },
              ],
            },
          },
        },
        createdAt: "2026-07-17T01:01:20.261Z",
      },
    ];

    expect(mapScheduledTaskObservations(events)).toEqual([]);
  });

  it("does not derive metrics from invalid adapter operands", () => {
    const events: ScheduledTaskRunEventRecord[] = [
      {
        tenantId: "shared",
        taskRunId: "tr1",
        sequence: 13,
        eventType: "tool.finished",
        eventData: {
          tool_name: "rainbond_get_region_node_detail",
          output_summary: {
            structuredContent: {
              name: "node-a",
              req_root_partition: "not-a-number",
              cap_root_partition: 100,
              req_docker_partition: 10,
              cap_docker_partition: 0,
            },
          },
        },
        createdAt: "2026-07-17T01:01:20.261Z",
      },
      {
        tenantId: "shared",
        taskRunId: "tr1",
        sequence: 14,
        eventType: "tool.finished",
        eventData: {
          tool_name: "rainbond_get_component_summary",
          output_summary: {
            structuredContent: { service: { status: { name: "closed" } } },
          },
        },
        createdAt: "2026-07-17T01:01:21.261Z",
      },
    ];

    expect(mapScheduledTaskObservations(events)).toEqual([]);
  });
});
