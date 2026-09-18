import { describe, expect, it, vi } from "vitest";
import { KubeDiscoveryService } from "./kube-discovery-service.js";

function createService(responses: Record<string, unknown>) {
  const request = vi.fn(async (_method: string, path: string) => {
    if (!(path in responses)) throw new Error(`unexpected path ${path}`);
    return responses[path];
  });
  return {
    request,
    service: new KubeDiscoveryService({
      credentialProvider: {
        getClient: vi.fn(async () => ({ contextId: "prod", request })),
      },
    }),
  };
}

describe("KubeDiscoveryService", () => {
  it("discovers core and grouped API resources", async () => {
    const { service } = createService({
      "/api": { versions: ["v1"] },
      "/api/v1": {
        groupVersion: "v1",
        resources: [{ name: "pods", kind: "Pod", namespaced: true, verbs: ["get", "list"] }],
      },
      "/apis": {
        groups: [{ name: "apps", preferredVersion: { groupVersion: "apps/v1" } }],
      },
      "/apis/apps/v1": {
        groupVersion: "apps/v1",
        resources: [{ name: "deployments", kind: "Deployment", namespaced: true, verbs: ["get", "list", "patch"] }],
      },
    });

    const result = await service.discoverApiResources({ context_id: "prod" });

    expect(result.resources).toEqual(expect.arrayContaining([
      expect.objectContaining({ group_version: "v1", resource: "pods", kind: "Pod" }),
      expect.objectContaining({ group_version: "apps/v1", resource: "deployments", kind: "Deployment" }),
    ]));
  });

  it("queries only discovered resources and redacts Secret values", async () => {
    const { service, request } = createService({
      "/api/v1": {
        groupVersion: "v1",
        resources: [{ name: "secrets", kind: "Secret", namespaced: true, verbs: ["get", "list"] }],
      },
      "/api/v1/namespaces/default/secrets/db": {
        apiVersion: "v1",
        kind: "Secret",
        metadata: { name: "db", namespace: "default" },
        type: "Opaque",
        data: { password: "c2VjcmV0", username: "cm9vdA==" },
      },
    });

    const result = await service.queryResources({
      context_id: "prod",
      group_version: "v1",
      resource: "secrets",
      namespace: "default",
      name: "db",
    });

    expect(request).toHaveBeenLastCalledWith("GET", "/api/v1/namespaces/default/secrets/db");
    expect(result.items).toEqual([
      expect.objectContaining({
        type: "Opaque",
        data_keys: ["password", "username"],
      }),
    ]);
    expect(JSON.stringify(result)).not.toContain("c2VjcmV0");
  });

  it.each([
    { group_version: "v1", resource: "pods/exec" },
    { group_version: "../../version", resource: "pods" },
    { group_version: "v1", resource: "secrets", name: "../token" },
  ])("rejects unsafe generic query input: %j", async (unsafe) => {
    const { service, request } = createService({});
    await expect(service.queryResources({ context_id: "prod", ...unsafe })).rejects.toThrow("invalid");
    expect(request).not.toHaveBeenCalled();
  });
});
