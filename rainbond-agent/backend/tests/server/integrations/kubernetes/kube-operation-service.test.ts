// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { KubeOperationService } from "../../../../src/server/integrations/kubernetes/kube-operation-service";

function pod(name: string) {
  return {
    kind: "Pod",
    metadata: {
      name,
      namespace: "default",
      uid: `${name}-uid`,
    },
    status: {
      phase: "Running",
      conditions: [{ type: "Ready", status: "True" }],
    },
  };
}

describe("KubeOperationService list summary metric batches", () => {
  it.each([
    ["next-page-token", false],
    ["", true],
  ])(
    "publishes continuation %j with trusted completeness %j",
    async (continuation, expectedComplete) => {
      const request = vi.fn(async () => ({
        metadata: {
          continue: continuation,
          resourceVersion: "resource-version-1",
        },
        items: [pod("pod-a")],
      }));
      const service = new KubeOperationService({
        credentialProvider: {
          getClient: vi.fn(async () => ({
            contextId: "region-a",
            defaultNamespace: "default",
            request,
          })),
        },
      });

      const result = await service.listResources({
        context_id: "region-a",
        namespace: "default",
        kind: "Pod",
        limit: 1,
      });

      expect(request).toHaveBeenCalledWith(
        "GET",
        "/api/v1/namespaces/default/pods?limit=1"
      );
      expect(result).toEqual(
        expect.objectContaining({
          continue: continuation,
        })
      );
      const metrics = result.summary_metrics as Array<Record<string, unknown>>;
      expect(metrics.length).toBeGreaterThan(0);
      const batches = result.summary_batches as Array<Record<string, unknown>>;
      expect(batches).toEqual([
        expect.objectContaining({
          evidence_kind: "batch",
          metric_key: "pod.phase",
          batch_complete: expectedComplete,
          continue: continuation,
          batch_metric_keys: ["pod.phase"],
          subject_count: 1,
          observed_subject_count: 1,
        }),
        expect.objectContaining({
          metric_key: "pod.ready",
          batch_complete: expectedComplete,
          batch_metric_keys: ["pod.ready"],
          subject_count: 1,
          observed_subject_count: 1,
        }),
        expect.objectContaining({
          metric_key: "pod.restart_count",
          batch_complete: false,
          batch_metric_keys: ["pod.restart_count"],
          subject_count: 1,
          observed_subject_count: 0,
        }),
      ]);
      for (const metric of metrics) {
        const batch = batches.find(
          (candidate) => candidate.metric_key === metric.metric_key
        );
        expect(metric).toEqual(
          expect.objectContaining({
            batch_id: batch?.batch_id,
            batch_complete: batch?.batch_complete,
            subject_count: batch?.subject_count,
            observed_subject_count: batch?.observed_subject_count,
            continue: continuation,
          })
        );
      }
    }
  );

  it("publishes a complete batch envelope when a list is empty", async () => {
    const service = new KubeOperationService({
      credentialProvider: {
        getClient: vi.fn(async () => ({
          contextId: "region-a",
          defaultNamespace: "default",
          request: vi.fn(async () => ({
            metadata: { continue: "", resourceVersion: "rv-empty" },
            items: [],
          })),
        })),
      },
    });

    const result = await service.listResources({
      context_id: "region-a",
      namespace: "default",
      kind: "Pod",
    });

    expect(result.summary_metrics).toEqual([]);
    expect(result.summary_batches).toHaveLength(3);
    expect(result.summary_batches).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          evidence_kind: "batch",
          metric_key: "pod.phase",
          batch_complete: true,
          batch_metric_keys: ["pod.phase"],
          subject_count: 0,
          observed_subject_count: 0,
        }),
        expect.objectContaining({
          metric_key: "pod.ready",
          batch_complete: true,
          subject_count: 0,
          observed_subject_count: 0,
        }),
        expect.objectContaining({
          metric_key: "pod.restart_count",
          batch_complete: true,
          subject_count: 0,
          observed_subject_count: 0,
        }),
      ])
    );
  });

  it("marks only Pod metrics covering every subject as complete", async () => {
    const incompletePod = pod("pod-a");
    incompletePod.status.conditions = [];
    (incompletePod.status as any).containerStatuses = [{ restartCount: 2 }];
    const service = new KubeOperationService({
      credentialProvider: {
        getClient: vi.fn(async () => ({
          contextId: "region-a",
          defaultNamespace: "default",
          request: vi.fn(async () => ({
            metadata: { continue: "", resourceVersion: "rv-incomplete" },
            items: [incompletePod],
          })),
        })),
      },
    });

    const result = await service.listResources({
      context_id: "region-a",
      namespace: "default",
      kind: "Pod",
    });
    const batches = result.summary_batches as Array<Record<string, unknown>>;

    expect(batches).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          metric_key: "pod.phase",
          batch_complete: true,
          observed_subject_count: 1,
        }),
        expect.objectContaining({
          metric_key: "pod.ready",
          batch_complete: false,
          observed_subject_count: 0,
        }),
        expect.objectContaining({
          metric_key: "pod.restart_count",
          batch_complete: true,
          observed_subject_count: 1,
        }),
      ])
    );
  });
});
