// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { compileScheduledTaskAssertionContract } from "../../../src/server/scheduled-tasks/inspection-assertion-compiler";

describe("compileScheduledTaskAssertionContract", () => {
  it.each([
    "检查组件是否运行正常",
    "看看这个服务有没有问题",
    "确认当前工作负载活着",
  ])("uses the component health profile for semantic wording: %s", async (prompt) => {
    const chat = vi.fn(async () => ({
      content: JSON.stringify({
        assertions: [],
        health_profile_id: "component.default_health",
      }),
      finish_reason: "stop" as const,
    }));

    const contract = await compileScheduledTaskAssertionContract({
      prompt,
      targetContext: { component_id: "component-a" },
      resultMode: "assertion",
      llmClient: { chat },
    });

    expect(contract.assertionExtraction).toMatchObject({
      status: "resolved",
      source: "health_profile",
      contract_hash: expect.any(String),
    });
    expect(contract.assertions).toEqual([
      expect.objectContaining({
        metric_key: "component.status",
        operator: "in",
        expected: ["running", "ready", "healthy"],
        source: "health_profile",
      }),
    ]);
  });

  it("returns a stable contract hash for equivalent component health tasks", async () => {
    const llmClient = {
      chat: vi.fn(async () => ({
        content: JSON.stringify({
          assertions: [],
          health_profile_id: "component.default_health",
        }),
        finish_reason: "stop" as const,
      })),
    };

    const first = await compileScheduledTaskAssertionContract({
      prompt: "检查组件是否运行正常",
      targetContext: { component_id: "component-a" },
      resultMode: "assertion",
      llmClient,
    });
    const second = await compileScheduledTaskAssertionContract({
      prompt: "看看这个服务有没有问题",
      targetContext: { component_id: "component-a" },
      resultMode: "assertion",
      llmClient,
    });

    expect(first.assertionExtraction.contract_hash).toBe(
      second.assertionExtraction.contract_hash
    );
  });

  it("keeps an assertion task unresolved when no semantic or profile assertion exists", async () => {
    const contract = await compileScheduledTaskAssertionContract({
      prompt: "检查未知业务规则",
      targetContext: {},
      resultMode: "assertion",
      llmClient: {
        chat: async () => ({
          content: JSON.stringify({ assertions: [] }),
          finish_reason: "stop" as const,
        }),
      },
    });

    expect(contract.assertions).toEqual([]);
    expect(contract.assertionExtraction).toMatchObject({
      status: "unresolved",
      warnings: ["no_assertions_compiled"],
    });
  });

  it("does not apply a component health profile unless semantic compilation selects it", async () => {
    const contract = await compileScheduledTaskAssertionContract({
      prompt: "检查组件的未知业务规则",
      targetContext: { component_id: "component-a" },
      resultMode: "assertion",
      llmClient: {
        chat: async () => ({
          content: JSON.stringify({ assertions: [] }),
          finish_reason: "stop" as const,
        }),
      },
    });

    expect(contract.assertions).toEqual([]);
    expect(contract.assertionExtraction.status).toBe("unresolved");
  });

  it("resolves report tasks without assertions or an LLM call", async () => {
    const chat = vi.fn();

    const contract = await compileScheduledTaskAssertionContract({
      prompt: "生成集群日报",
      targetContext: {},
      resultMode: "report",
      llmClient: { chat } as any,
    });

    expect(chat).not.toHaveBeenCalled();
    expect(contract.assertions).toEqual([]);
    expect(contract.assertionExtraction).toMatchObject({
      status: "resolved",
      source: "report",
      warnings: ["result_mode_report"],
    });
  });
});
