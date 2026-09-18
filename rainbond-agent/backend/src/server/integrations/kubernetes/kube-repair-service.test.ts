import { describe, expect, it, vi } from "vitest";
import { KubeRepairService } from "./kube-repair-service.js";

function createService(handler: (method: string, path: string, body?: unknown, contentType?: string) => unknown) {
  const request = vi.fn(async (method: string, path: string, body?: unknown, contentType?: string) =>
    handler(method, path, body, contentType)
  );
  return {
    request,
    service: new KubeRepairService({
      credentialProvider: { getClient: vi.fn(async () => ({ contextId: "prod", request })) },
      now: () => new Date("2026-07-24T04:00:00.000Z"),
    }),
  };
}

describe("KubeRepairService", () => {
  it("requires a current precheck hash before restarting a rollout", async () => {
    const deployment = {
      metadata: { name: "web", namespace: "default", uid: "uid-1", resourceVersion: "10" },
      spec: { replicas: 2 },
      status: { readyReplicas: 1 },
    };
    const { service, request } = createService((method, path) => {
      if (method === "GET" && path.endsWith("/deployments/web")) return deployment;
      if (method === "PATCH" && path.endsWith("/deployments/web")) return deployment;
      throw new Error(`unexpected ${method} ${path}`);
    });

    const dryRun = await service.manageRollout({
      context_id: "prod", namespace: "default", kind: "Deployment", name: "web",
      operation: "restart", dry_run: true,
    });
    expect(dryRun).toMatchObject({ dry_run: true, executable: true, precheck_hash: expect.any(String) });
    expect(request).toHaveBeenCalledTimes(1);

    await service.manageRollout({
      context_id: "prod", namespace: "default", kind: "Deployment", name: "web",
      operation: "restart", precheck_hash: dryRun.precheck_hash,
    });
    expect(request).toHaveBeenLastCalledWith(
      "PATCH",
      "/apis/apps/v1/namespaces/default/deployments/web",
      expect.objectContaining({ spec: { template: { metadata: { annotations: expect.any(Object) } } } }),
      "application/strategic-merge-patch+json"
    );
  });

  it("invalidates an approved repair when resourceVersion changes", async () => {
    let resourceVersion = "10";
    const { service } = createService(() => ({
      metadata: { name: "web", namespace: "default", uid: "uid-1", resourceVersion },
      spec: { replicas: 2 },
    }));
    const dryRun = await service.manageRollout({
      context_id: "prod", namespace: "default", kind: "Deployment", name: "web",
      operation: "scale", replicas: 3, dry_run: true,
    });
    resourceVersion = "11";
    await expect(service.manageRollout({
      context_id: "prod", namespace: "default", kind: "Deployment", name: "web",
      operation: "scale", replicas: 3, precheck_hash: dryRun.precheck_hash,
    })).rejects.toThrow("precheck");
  });

  it("marks a rollout rollback precheck as blocked when the revision does not exist", async () => {
    const deployment = {
      metadata: { name: "web", namespace: "default", uid: "uid-1", resourceVersion: "10" },
      spec: { selector: { matchLabels: { app: "web" } } },
    };
    const { service } = createService((_method, path) => {
      if (path.endsWith("/deployments/web")) return deployment;
      if (path.includes("/replicasets?")) return { items: [] };
      throw new Error(`unexpected path ${path}`);
    });

    await expect(service.manageRollout({
      context_id: "prod", namespace: "default", kind: "Deployment", name: "web",
      operation: "rollback", revision: 3, dry_run: true,
    })).resolves.toMatchObject({
      executable: false,
      blockers: ["Deployment revision 3 not found"],
    });
  });

  it("blocks drain when a non-DaemonSet Pod uses emptyDir", async () => {
    const { service, request } = createService((_method, path) => {
      if (path === "/api/v1/nodes/node-a") return { metadata: { name: "node-a", uid: "node-1", resourceVersion: "5" }, spec: {} };
      if (path.includes("/pods?fieldSelector=")) return { items: [{
        metadata: { name: "db-0", namespace: "default", uid: "pod-1" },
        spec: { nodeName: "node-a", volumes: [{ name: "cache", emptyDir: {} }] },
      }] };
      if (path.includes("poddisruptionbudgets")) return { items: [] };
      throw new Error(`unexpected path ${path}`);
    });
    const result = await service.manageNode({
      context_id: "prod", name: "node-a", operation: "drain", dry_run: true,
    });
    expect(result).toMatchObject({ executable: false, blockers: [expect.stringContaining("emptyDir")] });
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("blocks drain when a matching PDB expression allows no disruptions", async () => {
    const { service } = createService((_method, path) => {
      if (path === "/api/v1/nodes/node-a") {
        return { metadata: { name: "node-a", uid: "node-1", resourceVersion: "5" }, spec: {} };
      }
      if (path.includes("/pods?fieldSelector=")) return { items: [{
        metadata: { name: "web-0", namespace: "default", uid: "pod-1", labels: { app: "web", tier: "api" } },
        spec: { nodeName: "node-a" },
      }] };
      if (path.includes("poddisruptionbudgets")) return { items: [{
        metadata: { name: "web-pdb", namespace: "default" },
        spec: { selector: { matchExpressions: [{ key: "tier", operator: "In", values: ["api"] }] } },
        status: { disruptionsAllowed: 0 },
      }] };
      throw new Error(`unexpected path ${path}`);
    });

    await expect(service.manageNode({
      context_id: "prod", name: "node-a", operation: "drain", dry_run: true,
    })).resolves.toMatchObject({
      executable: false,
      blockers: [expect.stringContaining("web-pdb")],
    });
  });

  it("cordons a node before evicting Pods during an approved drain", async () => {
    const calls: string[] = [];
    const { service, request } = createService((method, path) => {
      calls.push(`${method} ${path}`);
      if (path === "/api/v1/nodes/node-a" && method === "GET") {
        return { metadata: { name: "node-a", uid: "node-1", resourceVersion: "5" }, spec: {} };
      }
      if (path.includes("/pods?fieldSelector=")) return { items: [{
        metadata: { name: "web-0", namespace: "default", uid: "pod-1", resourceVersion: "8" },
        spec: { nodeName: "node-a" },
      }] };
      if (path.includes("poddisruptionbudgets")) return { items: [] };
      if (method === "PATCH" || method === "POST") return {};
      throw new Error(`unexpected ${method} ${path}`);
    });
    const dryRun = await service.manageNode({
      context_id: "prod", name: "node-a", operation: "drain", dry_run: true,
    });
    calls.length = 0;

    await service.manageNode({
      context_id: "prod", name: "node-a", operation: "drain",
      precheck_hash: dryRun.precheck_hash,
    });

    expect(calls.findIndex((call) => call.startsWith("PATCH /api/v1/nodes/node-a"))).toBeLessThan(
      calls.findIndex((call) => call.includes("POST /api/v1/namespaces/default/pods/web-0/eviction"))
    );
    expect(request).toHaveBeenCalledWith(
      "PATCH",
      "/api/v1/nodes/node-a",
      { spec: { unschedulable: true } },
      "application/merge-patch+json"
    );
  });

  it("cleans only terminal Pods selected by the approved precheck", async () => {
    const pods = { items: [
      { metadata: { name: "done", namespace: "default", uid: "p1" }, status: { phase: "Succeeded" } },
      { metadata: { name: "evicted", namespace: "default", uid: "p2" }, status: { phase: "Failed", reason: "Evicted" } },
      { metadata: { name: "running", namespace: "default", uid: "p3" }, status: { phase: "Running" } },
    ] };
    const { service, request } = createService((method) => method === "GET" ? pods : {});
    const dryRun = await service.cleanupPods({
      context_id: "prod", namespace: "default", dry_run: true,
    });
    expect(dryRun.targets).toHaveLength(2);
    await service.cleanupPods({
      context_id: "prod", namespace: "default", precheck_hash: dryRun.precheck_hash,
    });
    expect(request.mock.calls.filter((call) => call[0] === "DELETE")).toHaveLength(2);
    expect(request.mock.calls.some((call) => String(call[1]).includes("/running"))).toBe(false);
  });

  it("allows PVC growth only when the StorageClass supports expansion", async () => {
    const pvc = {
      metadata: { name: "data", namespace: "default", uid: "pvc-1", resourceVersion: "8" },
      spec: { storageClassName: "fast", resources: { requests: { storage: "10Gi" } } },
    };
    const { service, request } = createService((method, path) => {
      if (path.endsWith("/persistentvolumeclaims/data") && method === "GET") return pvc;
      if (path.endsWith("/storageclasses/fast")) return { allowVolumeExpansion: true };
      if (method === "PATCH") return pvc;
      throw new Error(`unexpected ${method} ${path}`);
    });
    await expect(service.expandPvc({
      context_id: "prod", namespace: "default", name: "data", size: "5Gi", dry_run: true,
    })).rejects.toThrow("greater");

    const dryRun = await service.expandPvc({
      context_id: "prod", namespace: "default", name: "data", size: "20Gi", dry_run: true,
    });
    await service.expandPvc({
      context_id: "prod", namespace: "default", name: "data", size: "20Gi", precheck_hash: dryRun.precheck_hash,
    });
    expect(request).toHaveBeenLastCalledWith(
      "PATCH",
      "/api/v1/namespaces/default/persistentvolumeclaims/data",
      { spec: { resources: { requests: { storage: "20Gi" } } } },
      "application/merge-patch+json"
    );
  });

  it("suspends a CronJob through an approved structured operation", async () => {
    const cronJob = { metadata: { name: "backup", namespace: "default", uid: "c1", resourceVersion: "3" }, spec: { suspend: false } };
    const { service, request } = createService((method) => method === "GET" ? cronJob : cronJob);
    const dryRun = await service.manageJob({
      context_id: "prod", namespace: "default", kind: "CronJob", name: "backup", operation: "suspend", dry_run: true,
    });
    await service.manageJob({
      context_id: "prod", namespace: "default", kind: "CronJob", name: "backup", operation: "suspend", precheck_hash: dryRun.precheck_hash,
    });
    expect(request).toHaveBeenLastCalledWith(
      "PATCH",
      "/apis/batch/v1/namespaces/default/cronjobs/backup",
      { spec: { suspend: true } },
      "application/merge-patch+json"
    );
  });
});
