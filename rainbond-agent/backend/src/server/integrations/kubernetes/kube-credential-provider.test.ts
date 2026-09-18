import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { FileKubeCredentialProvider, validateKubeClientAccess } from "./kube-credential-provider.js";

describe("FileKubeCredentialProvider", () => {
  it("lists kubeconfig contexts without exposing credential material", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rainbond-agent-kube-"));
    const kubeconfigPath = join(dir, "config");
    writeFileSync(
      kubeconfigPath,
      [
        "apiVersion: v1",
        "kind: Config",
        "clusters:",
        "- name: prod-cluster",
        "  cluster:",
        "    server: https://kubernetes.example",
        "    certificate-authority-data: secret-ca",
        "users:",
        "- name: prod-user",
        "  user:",
        "    token: secret-token",
        "contexts:",
        "- name: rainbond:prod",
        "  context:",
        "    cluster: prod-cluster",
        "    user: prod-user",
        "    namespace: rainbond-system",
        "current-context: rainbond:prod",
      ].join("\n")
    );

    const provider = new FileKubeCredentialProvider({
      kubeconfigPath,
      contextPrefix: "rainbond",
    });

    const contexts = await provider.listContexts();

    expect(contexts).toEqual([
      {
        contextId: "rainbond:prod",
        name: "rainbond:prod",
        clusterName: "prod-cluster",
        namespace: "rainbond-system",
        current: true,
      },
    ]);
    expect(JSON.stringify(contexts)).not.toContain("secret-token");
    expect(JSON.stringify(contexts)).not.toContain("secret-ca");
  });
});

describe("validateKubeClientAccess", () => {
  it("marks credentials writable when Kubernetes allows creating pods", async () => {
    const request = vi.fn(async (method: string, path: string) => {
      if (method === "GET" && path === "/version") {
        return { gitVersion: "v1.29.0" };
      }
      if (method === "POST" && path === "/apis/authorization.k8s.io/v1/selfsubjectaccessreviews") {
        return { status: { allowed: true } };
      }
      throw new Error(`unexpected request ${method} ${path}`);
    });

    const result = await validateKubeClientAccess({
      contextId: "rainbond",
      request,
    });

    expect(request).toHaveBeenCalledWith("GET", "/version");
    expect(request).toHaveBeenCalledWith(
      "POST",
      "/apis/authorization.k8s.io/v1/selfsubjectaccessreviews",
      expect.objectContaining({
        spec: {
          resourceAttributes: {
            group: "",
            resource: "pods",
            verb: "create",
          },
        },
      })
    );
    expect(result).toMatchObject({
      contextId: "rainbond",
      readable: true,
      writable: true,
      serverVersion: "v1.29.0",
    });
  });

  it("accepts a readable credential when the write access review is denied", async () => {
    const request = vi.fn(async (method: string, path: string) => {
      if (method === "GET" && path === "/version") {
        return { gitVersion: "v1.29.0" };
      }
      throw new Error("forbidden");
    });

    await expect(
      validateKubeClientAccess({ contextId: "prod:readonly", request })
    ).resolves.toMatchObject({
      contextId: "prod:readonly",
      readable: true,
      writable: false,
    });
  });

  it("returns a capability matrix instead of treating one pod permission as universal write access", async () => {
    const request = vi.fn(async (_method: string, path: string, body?: any) => {
      if (path === "/version") return { gitVersion: "v1.30.0" };
      if (path === "/apis") return { groups: [] };
      if (path === "/api") return { versions: ["v1"] };
      const attrs = body?.spec?.resourceAttributes || {};
      return {
        status: {
          allowed:
            attrs.resource === "pods" &&
            ["get", "list"].includes(attrs.verb),
        },
      };
    });

    const validation = await validateKubeClientAccess({
      contextId: "prod",
      request,
    });

    expect(validation).toMatchObject({
      contextId: "prod",
      readable: true,
      writable: false,
      capabilities: {
        api_discovery: { allowed: true },
        pods_read: { allowed: true },
        pods_logs: { allowed: false },
        pods_exec: { allowed: false },
        pods_eviction: { allowed: false },
        workloads_patch: { allowed: false },
      },
    });
    expect(validation.gaps).toContain("pods/log:get");
  });
});
