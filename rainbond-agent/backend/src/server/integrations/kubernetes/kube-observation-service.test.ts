import { describe, expect, it, vi } from "vitest";
import { KubeObservationService } from "./kube-observation-service.js";

describe("KubeObservationService", () => {
  it("reads Pod metrics from metrics.k8s.io", async () => {
    const request = vi.fn(async () => ({
      kind: "PodMetricsList",
      items: [{ metadata: { name: "web-0", namespace: "default" }, containers: [] }],
    }));
    const service = new KubeObservationService({
      credentialProvider: { getClient: vi.fn(async () => ({ contextId: "prod", request })) },
    });

    const result = await service.getResourceMetrics({
      context_id: "prod",
      namespace: "default",
      kind: "Pod",
    });

    expect(request).toHaveBeenCalledWith("GET", "/apis/metrics.k8s.io/v1beta1/namespaces/default/pods");
    expect(result).toMatchObject({ available: true, kind: "Pod", items: [{ metadata: { name: "web-0" } }] });
  });

  it("reports rollout convergence and failed progress", async () => {
    const request = vi.fn(async () => ({
      metadata: { name: "web", namespace: "default", generation: 4 },
      spec: { replicas: 3 },
      status: {
        observedGeneration: 4,
        readyReplicas: 1,
        updatedReplicas: 1,
        conditions: [{ type: "Progressing", status: "False", reason: "ProgressDeadlineExceeded" }],
      },
    }));
    const service = new KubeObservationService({
      credentialProvider: { getClient: vi.fn(async () => ({ contextId: "prod", request })) },
    });

    const result = await service.getRolloutStatus({
      context_id: "prod",
      namespace: "default",
      kind: "Deployment",
      name: "web",
    });

    expect(result).toMatchObject({ converged: false, reason: "ProgressDeadlineExceeded", desired_replicas: 3, ready_replicas: 1 });
  });

  it("verifies an already satisfied resource condition", async () => {
    const request = vi.fn(async () => ({
      metadata: { name: "web", namespace: "default", generation: 2 },
      status: { observedGeneration: 2, conditions: [{ type: "Available", status: "True" }] },
    }));
    const service = new KubeObservationService({
      credentialProvider: { getClient: vi.fn(async () => ({ contextId: "prod", request })) },
      sleep: vi.fn(),
    });

    const result = await service.waitCondition({
      context_id: "prod",
      namespace: "default",
      kind: "Deployment",
      name: "web",
      condition_type: "Available",
      condition_status: "True",
      timeout_seconds: 1,
    });

    expect(result).toMatchObject({ verified: true, condition_type: "Available", condition_status: "True" });
  });

  it("reports progress while waiting for a resource condition", async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce({
        status: { conditions: [{ type: "Available", status: "False" }] },
      })
      .mockResolvedValueOnce({
        status: { conditions: [{ type: "Available", status: "True" }] },
      });
    const onProgress = vi.fn();
    const service = new KubeObservationService({
      credentialProvider: {
        getClient: vi.fn(async () => ({ contextId: "prod", request })),
      },
      sleep: vi.fn(),
    });

    const result = await service.waitCondition(
      {
        context_id: "prod",
        namespace: "default",
        kind: "Deployment",
        name: "web",
        condition_type: "Available",
        timeout_seconds: 1,
      },
      { onProgress }
    );

    expect(onProgress).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "running",
        phase: "waiting_condition",
        attempt: 1,
        condition_type: "Available",
      })
    );
    expect(result).toMatchObject({ verified: true });
  });
});
