// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { ServerLlmExecutor } from "../../../src/server/runtime/server-llm-executor";

function createExecutor(): any {
  const deps = {
    broker: {} as any,
    eventPublisher: {} as any,
  };
  return new ServerLlmExecutor(deps as any);
}

describe("ServerLlmExecutor mutable approval description", () => {
  it("uses the previously queried cloud template app_name for install-app-model approvals", () => {
    const executor = createExecutor();
    const toolResultCache = new Map([
      [
        "rainbond_query_cloud_app_models:{}",
        {
          traceOutput: {
            structuredContent: {
              items: [
                {
                  app_id: "7f0d0509699e4425964c71be4b0fa428",
                  app_name: "MySQL",
                },
              ],
            },
          },
          toolMessageContent: "{}",
        },
      ],
    ]);

    const decision = executor.normalizeMutableApprovalDecision(
      "rainbond_install_app_model",
      {
        source: "cloud",
        market_name: "RainbondMarket",
        app_model_id: "7f0d0509699e4425964c71be4b0fa428",
        app_model_version: "8.0.18",
      },
      toolResultCache
    );

    expect(decision.reason).toBe("安装模板 MySQL");
  });

  it("does not queue a Kubernetes create follow-up while the target still exists", async () => {
    const executor = createExecutor();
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

    const action = await executor.buildPendingActionFromToolCall(
      {
        id: "call_create",
        type: "function",
        function: {
          name: "rainbond_kube_create_resource",
          arguments: JSON.stringify({
            context_id: "rainbond",
            namespace: "rbd-plugins",
            manifest: {
              kind: "Pod",
              metadata: { name: "ai-kube-smoke-test" },
            },
          }),
        },
      },
      {
        message: "重启测试 Pod",
        actor: {},
        sessionContext: {},
      },
      {
        client: { callTool, listTools: vi.fn() },
        readOnlyDefinitions: [],
        mutableDefinitions: [],
        byName: new Map([
          [
            "rainbond_kube_create_resource",
            {
              name: "rainbond_kube_create_resource",
              inputSchema: {
                type: "object",
                properties: {
                  namespace: { type: "string" },
                  manifest: { type: "object" },
                },
              },
            },
          ],
        ]),
      }
    );

    expect(action).toBeNull();
    expect(callTool).toHaveBeenCalledWith(
      "rainbond_kube_describe_resource",
      {
        context_id: "rainbond",
        namespace: "rbd-plugins",
        kind: "Pod",
        name: "ai-kube-smoke-test",
      },
      { timeoutMs: expect.any(Number) }
    );
  });
});
