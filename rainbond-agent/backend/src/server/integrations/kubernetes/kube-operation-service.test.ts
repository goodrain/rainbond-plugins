import { describe, expect, it, vi } from "vitest";
import {
  KubeOperationService,
  type KubeRestClient,
} from "./kube-operation-service.js";

function createService() {
  const request = vi.fn(async () => ({
    items: [
      {
        metadata: { name: "pod-a", namespace: "default" },
        status: { phase: "Running" },
      },
    ],
  }));
  const client: KubeRestClient = {
    contextId: "rainbond:prod",
    defaultNamespace: "rainbond-system",
    request,
  };
  const service = new KubeOperationService({
    credentialProvider: {
      getClient: vi.fn(async () => client),
    },
  });
  return { service, request };
}

describe("KubeOperationService", () => {
  it("lists namespaced resources through the Kubernetes API", async () => {
    const { service, request } = createService();

    const result = await service.listResources({
      context_id: "rainbond:prod",
      namespace: "default",
      kind: "pod",
      selector: "app=web",
    });

    expect(request).toHaveBeenCalledWith("GET", "/api/v1/namespaces/default/pods?labelSelector=app%3Dweb");
    expect(result).toMatchObject({
      context_id: "rainbond:prod",
      namespace: "default",
      kind: "Pod",
      items: [{ name: "pod-a", namespace: "default" }],
      summary_metrics: [
        expect.objectContaining({
          field: "pod.phase",
          value: "Running",
        }),
      ],
    });
  });

  it("emits batch completeness and UID-backed pod metrics", async () => {
    const request = vi.fn(async () => ({
      metadata: { resourceVersion: "rv-1" },
      items: [
        {
          metadata: {
            uid: "pod-uid-a",
            name: "pod-a",
            namespace: "default",
            labels: { app: "web" },
          },
          status: {
            phase: "Running",
            conditions: [{ type: "Ready", status: "True" }],
            containerStatuses: [{ name: "web", restartCount: 1 }],
          },
        },
      ],
    }));
    const service = new KubeOperationService({
      credentialProvider: {
        getClient: vi.fn(async () => ({
          contextId: "rainbond:prod",
          defaultNamespace: "default",
          request,
        })),
      },
    });

    const result = await service.listResources({
      context_id: "rainbond:prod",
      namespace: "default",
      kind: "pod",
    });

    expect(result.summary_metrics_batch).toEqual([
      expect.objectContaining({
        metric_key: "pod.phase",
        batch_complete: true,
        subject_count: 1,
        observed_subject_count: 1,
      }),
      expect.objectContaining({
        metric_key: "pod.ready",
        batch_complete: true,
      }),
      expect.objectContaining({
        metric_key: "pod.restart_count",
        batch_complete: true,
      }),
    ]);
    expect(result.summary_metrics).toEqual([
      expect.objectContaining({
        metric_id: "pod.phase:uid:pod-uid-a",
        metric_key: "pod.phase",
        subject_uid: "pod-uid-a",
        subject_cluster: "rainbond:prod",
        subject_namespace: "default",
        labels: { app: "web" },
        batch_complete: true,
      }),
      expect.objectContaining({
        metric_id: "pod.ready:uid:pod-uid-a",
        value: true,
      }),
      expect.objectContaining({
        metric_id: "pod.restart_count:uid:pod-uid-a",
        value: 1,
      }),
    ]);
  });

  it("adds workload replica summary metrics for deployment lists", async () => {
    const request = vi.fn(async () => ({
      items: [
        {
          metadata: { name: "web", namespace: "default" },
          status: { readyReplicas: 1, replicas: 2 },
          spec: { replicas: 2 },
        },
      ],
    }));
    const service = new KubeOperationService({
      credentialProvider: {
        getClient: vi.fn(async () => ({
          contextId: "rainbond:prod",
          defaultNamespace: "default",
          request,
        })),
      },
    });

    const result = await service.listResources({
      context_id: "rainbond:prod",
      namespace: "default",
      kind: "Deployment",
    });

    expect(result.summary_metrics).toEqual([
      expect.objectContaining({
        field: "workload.desired_replicas",
        value: 2,
      }),
      expect.objectContaining({
        field: "workload.ready_replicas",
        value: 1,
      }),
    ]);
  });

  it("lists namespaced resources across all namespaces when namespace is omitted", async () => {
    const { service, request } = createService();

    const result = await service.listResources({
      context_id: "rainbond:prod",
      kind: "pod",
    });

    expect(request).toHaveBeenCalledWith("GET", "/api/v1/pods");
    expect(result).toMatchObject({
      context_id: "rainbond:prod",
      namespace: "all",
      kind: "Pod",
    });
  });

  it("treats namespace all as an all-namespaces list", async () => {
    const { service, request } = createService();

    await service.listResources({
      context_id: "rainbond:prod",
      namespace: "all",
      kind: "Deployment",
      selector: "purpose=ai-kube-smoke-test",
    });

    expect(request).toHaveBeenCalledWith(
      "GET",
      "/apis/apps/v1/deployments?labelSelector=purpose%3Dai-kube-smoke-test"
    );
  });

  it("restarts a deployment by patching restartedAt annotation", async () => {
    const { service, request } = createService();

    await service.restartWorkload({
      context_id: "rainbond:prod",
      namespace: "default",
      kind: "Deployment",
      name: "web",
    });

    expect(request).toHaveBeenCalledWith(
      "PATCH",
      "/apis/apps/v1/namespaces/default/deployments/web",
      expect.objectContaining({
        spec: {
          template: {
            metadata: {
              annotations: expect.objectContaining({
                "kubectl.kubernetes.io/restartedAt": expect.any(String),
              }),
            },
          },
        },
      }),
      "application/strategic-merge-patch+json"
    );
  });

  it("scales a workload through the scale subresource", async () => {
    const { service, request } = createService();

    await service.scaleWorkload({
      context_id: "rainbond:prod",
      namespace: "default",
      kind: "StatefulSet",
      name: "db",
      replicas: 3,
    });

    expect(request).toHaveBeenCalledWith(
      "PATCH",
      "/apis/apps/v1/namespaces/default/statefulsets/db/scale",
      { spec: { replicas: 3 } },
      "application/merge-patch+json"
    );
  });

  it("creates an allowed Deployment resource", async () => {
    const { service, request } = createService();

    const result = await service.createResource({
      context_id: "rainbond:prod",
      namespace: "default",
      manifest: {
        apiVersion: "apps/v1",
        kind: "Deployment",
        metadata: {
          name: "kube-ops-smoke-test",
          labels: {
            app: "kube-ops-smoke-test",
            purpose: "ai-kube-smoke-test",
          },
        },
        spec: {
          replicas: 1,
          selector: { matchLabels: { app: "kube-ops-smoke-test" } },
          template: {
            metadata: { labels: { app: "kube-ops-smoke-test" } },
            spec: {
              containers: [
                {
                  name: "sleep",
                  image: "busybox:1.36",
                  command: ["sleep", "3600"],
                },
              ],
            },
          },
        },
      },
    });

    expect(request).toHaveBeenCalledWith(
      "POST",
      "/apis/apps/v1/namespaces/default/deployments",
      expect.objectContaining({
        kind: "Deployment",
        metadata: expect.objectContaining({ name: "kube-ops-smoke-test" }),
      }),
      "application/json"
    );
    expect(result).toMatchObject({
      context_id: "rainbond:prod",
      namespace: "default",
      kind: "Deployment",
      name: "kube-ops-smoke-test",
      created: true,
    });
  });

  it("rejects creating sensitive Kubernetes resources", async () => {
    const { service, request } = createService();

    const result = await service.callTool("rainbond_kube_create_resource", {
      context_id: "rainbond:prod",
      namespace: "default",
      manifest: {
        apiVersion: "v1",
        kind: "Secret",
        metadata: { name: "do-not-create" },
        stringData: { token: "secret" },
      },
    });

    expect(request).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      isError: true,
      error: expect.stringContaining("not allowed"),
    });
  });

  it("rejects patching sensitive Kubernetes credential fields", async () => {
    const { service, request } = createService();

    const result = await service.callTool("rainbond_kube_patch_resource", {
      context_id: "rainbond:prod",
      namespace: "default",
      kind: "ConfigMap",
      name: "runtime-config",
      patch: {
        data: {
          kubeconfig: "apiVersion: v1\nusers: []",
        },
      },
    });

    expect(request).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      isError: true,
      error: expect.stringContaining("sensitive"),
    });
  });

  it("rejects patching Secret resources", async () => {
    const { service, request } = createService();

    const result = await service.callTool("rainbond_kube_patch_resource", {
      context_id: "rainbond:prod",
      namespace: "default",
      kind: "Secret",
      name: "registry-token",
      patch: { metadata: { labels: { managed: "true" } } },
    });

    expect(request).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      isError: true,
      error: expect.stringContaining("not allowed"),
    });
  });

  it("supports previous logs with bounded time and output options", async () => {
    const { service, request } = createService();

    await service.getLogs({
      context_id: "rainbond:prod",
      namespace: "default",
      name: "web-0",
      container: "web",
      previous: true,
      since_seconds: 600,
      tail_lines: 300,
      timestamps: true,
      max_bytes: 65536,
    });

    expect(request).toHaveBeenCalledWith(
      "GET",
      "/api/v1/namespaces/default/pods/web-0/log?container=web&tailLines=300&previous=true&sinceSeconds=600&timestamps=true"
    );
  });

  it.each([
    { securityContext: { privileged: true } },
    { hostNetwork: true },
    { hostPID: true },
    { volumes: [{ name: "host", hostPath: { path: "/" } }] },
  ])("rejects dangerous pod security fields: %j", async (podSpec) => {
    const { service, request } = createService();

    const result = await service.callTool("rainbond_kube_create_resource", {
      context_id: "rainbond:prod",
      namespace: "default",
      manifest: {
        apiVersion: "v1",
        kind: "Pod",
        metadata: { name: "unsafe" },
        spec: {
          containers: [
            {
              name: "main",
              image: "busybox",
              ...(podSpec.securityContext
                ? { securityContext: podSpec.securityContext }
                : {}),
            },
          ],
          ...podSpec,
        },
      },
    });

    expect(request).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      isError: true,
      error: expect.stringContaining("unsafe Kubernetes workload"),
    });
  });

  it("rejects patching dangerous workload security fields", async () => {
    const { service, request } = createService();
    const result = await service.callTool("rainbond_kube_patch_resource", {
      context_id: "rainbond:prod",
      namespace: "default",
      kind: "Deployment",
      name: "web",
      patch: { spec: { template: { spec: { hostNetwork: true } } } },
    });
    expect(request).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      isError: true,
      error: expect.stringContaining("unsafe Kubernetes workload"),
    });
  });

  it("rejects creating ConfigMaps containing credential-like keys", async () => {
    const { service, request } = createService();
    const result = await service.callTool("rainbond_kube_create_resource", {
      context_id: "rainbond:prod",
      namespace: "default",
      manifest: {
        apiVersion: "v1",
        kind: "ConfigMap",
        metadata: { name: "credentials" },
        data: { password: "do-not-store" },
      },
    });
    expect(request).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      isError: true,
      error: expect.stringContaining("sensitive"),
    });
  });
});
