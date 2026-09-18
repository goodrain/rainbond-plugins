import { describe, expect, it, vi } from "vitest";
import { preflightKubernetesCreateResource } from "./kubernetes-create-preflight.js";

describe("preflightKubernetesCreateResource", () => {
  it("blocks create approval when the same Kubernetes resource is terminating", async () => {
    const callTool = vi.fn(async () => ({
      isError: false,
      structuredContent: {
        object: {
          kind: "Pod",
          metadata: {
            name: "ai-kube-smoke-test",
            namespace: "rbd-plugins",
            deletionTimestamp: "2026-07-15T02:43:00Z",
          },
        },
      },
      content: [],
    }));

    const result = await preflightKubernetesCreateResource({
      toolName: "rainbond_kube_create_resource",
      args: {
        context_id: "rainbond",
        namespace: "rbd-plugins",
        manifest: {
          kind: "Pod",
          metadata: { name: "ai-kube-smoke-test" },
        },
      },
      callTool,
    });

    expect(callTool).toHaveBeenCalledWith("rainbond_kube_describe_resource", {
      context_id: "rainbond",
      namespace: "rbd-plugins",
      kind: "Pod",
      name: "ai-kube-smoke-test",
    });
    expect(result).toMatchObject({
      blocked: true,
      reason: "resource_terminating",
      target: {
        context_id: "rainbond",
        namespace: "rbd-plugins",
        kind: "Pod",
        name: "ai-kube-smoke-test",
      },
    });
  });
});
