import { describe, expect, it, vi } from "vitest";
import { KubeDiagnosticService } from "./kube-diagnostic-service.js";

function list(items: unknown[]) {
  return { items };
}

describe("KubeDiagnosticService", () => {
  it("confirms DiskPressure and correlates Evicted Pods on the same node", async () => {
    const request = vi.fn(async (_method: string, path: string) => {
      if (path === "/version") return { gitVersion: "v1.30.0" };
      if (path === "/api/v1/nodes") return list([{
        metadata: { name: "node-a", uid: "node-1" },
        status: { conditions: [
          { type: "Ready", status: "True" },
          { type: "DiskPressure", status: "True", lastTransitionTime: "2026-07-24T01:00:00Z" },
        ] },
      }]);
      if (path === "/api/v1/pods") return list([{
        metadata: { name: "old-api", namespace: "rbd-system", uid: "pod-1" },
        spec: { nodeName: "node-a" },
        status: { phase: "Failed", reason: "Evicted", message: "The node was low on resource: ephemeral-storage." },
      }]);
      if (path === "/api/v1/events") return list([{
        metadata: { name: "eviction", namespace: "rbd-system" },
        reason: "Evicted",
        message: "The node had condition: DiskPressure",
        involvedObject: { uid: "pod-1", kind: "Pod", name: "old-api", namespace: "rbd-system" },
      }]);
      return list([]);
    });
    const service = new KubeDiagnosticService({
      credentialProvider: { getClient: vi.fn(async () => ({ contextId: "prod", request })) },
    });

    const result = await service.diagnoseCluster({ context_id: "prod" });

    expect(result.status).toBe("root_cause_confirmed");
    expect(result.findings).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "NODE_DISK_PRESSURE", confidence: "confirmed" }),
      expect.objectContaining({ code: "POD_EVICTED", confidence: "confirmed" }),
    ]));
    expect(result.evidence).toEqual(expect.arrayContaining([
      expect.objectContaining({ resource: expect.objectContaining({ kind: "Node", name: "node-a" }) }),
      expect.objectContaining({ resource: expect.objectContaining({ kind: "Pod", name: "old-api" }) }),
    ]));
  });

  it("does not report healthy when a required scan is incomplete", async () => {
    const request = vi.fn(async (_method: string, path: string) => {
      if (path === "/version") return { gitVersion: "v1.30.0" };
      if (path === "/api/v1/events") throw new Error("forbidden");
      return list([]);
    });
    const service = new KubeDiagnosticService({
      credentialProvider: { getClient: vi.fn(async () => ({ contextId: "prod", request })) },
    });

    const result = await service.diagnoseCluster({ context_id: "prod" });

    expect(result.status).toBe("blocked_by_missing_capability");
    expect(result.status).not.toBe("healthy");
    expect(result.capability_gaps).toContain("events:list");
  });

  it("reports Kubernetes API failure without fabricating a root cause", async () => {
    const service = new KubeDiagnosticService({
      credentialProvider: {
        getClient: vi.fn(async () => ({
          contextId: "prod",
          request: vi.fn(async () => { throw new Error("connection refused"); }),
        })),
      },
    });

    const result = await service.diagnoseCluster({ context_id: "prod" });
    expect(result).toMatchObject({
      status: "blocked_by_kube_api",
      findings: [],
      evidence: [],
    });
  });

  it("detects missing Ingress and admission webhook backends plus an inactive HPA", async () => {
    const request = vi.fn(async (_method: string, path: string) => {
      if (path === "/version") return { gitVersion: "v1.30.0" };
      if (path.endsWith("/ingresses")) return list([{
        metadata: { name: "public", namespace: "default", uid: "ing-1" },
        spec: { rules: [{ http: { paths: [{ backend: { service: { name: "missing-api", port: { number: 80 } } } }] } }] },
      }]);
      if (path.endsWith("/horizontalpodautoscalers")) return list([{
        metadata: { name: "web", namespace: "default", uid: "hpa-1" },
        status: { conditions: [{ type: "ScalingActive", status: "False", reason: "FailedGetResourceMetric" }] },
      }]);
      if (path.endsWith("/validatingwebhookconfigurations")) return list([{
        metadata: { name: "policy", uid: "wh-1" },
        webhooks: [{ clientConfig: { service: { namespace: "policy", name: "missing-webhook" } } }],
      }]);
      return list([]);
    });
    const service = new KubeDiagnosticService({
      credentialProvider: { getClient: vi.fn(async () => ({ contextId: "prod", request })) },
    });

    const result = await service.diagnoseCluster({ context_id: "prod" });
    expect(result.findings.map((item) => item.code)).toEqual(expect.arrayContaining([
      "INGRESS_BACKEND_SERVICE_MISSING",
      "HPA_SCALING_INACTIVE",
      "WEBHOOK_BACKEND_UNAVAILABLE",
    ]));
  });
});
