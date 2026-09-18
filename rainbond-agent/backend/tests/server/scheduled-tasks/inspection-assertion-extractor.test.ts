// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import {
  extractScheduledTaskAssertions,
  extractScheduledTaskAssertionsWithLlm,
  SCHEDULED_TASK_ASSERTION_LLM_TIMEOUT_MS,
  mergeScheduledTaskAssertions,
  parseScheduledTaskAssertionsFromLlmContent,
} from "../../../src/server/scheduled-tasks/inspection-assertion-extractor";
import type { ScheduledTaskAssertion } from "../../../src/server/scheduled-tasks/inspection-assertion-types";

function assertion(
  source: ScheduledTaskAssertion["source"],
  overrides: Partial<ScheduledTaskAssertion> = {}
): ScheduledTaskAssertion {
  return {
    assertion_id: `ast-${source}`,
    subject: "component",
    field: "component.status",
    metric_key: "component.status",
    selector: { labels: { tier: "api", app: "demo" }, name: "demo" },
    quantifier: "single",
    operator: "in",
    expected: ["running"],
    severity: "high",
    severity_policy: "critical",
    confidence: "high",
    source,
    description: `${source} assertion`,
    ...overrides,
  };
}

describe("extractScheduledTaskAssertions", () => {
  it("extracts a closed component status assertion from a shutdown check prompt", () => {
    const assertions = extractScheduledTaskAssertions({
      prompt: "检查当前组件是否是关闭状态",
      targetContext: { component_id: "gr-demo" },
    });

    expect(assertions).toEqual([
      expect.objectContaining({
        field: "component.status",
        metric_key: "component.status",
        schema_version: 1,
        field_catalog_version: expect.any(String),
        operator: "in",
        expected: ["closed", "stopped"],
        description: "组件应处于关闭状态",
      }),
    ]);
  });

  it("extracts a running component status assertion from a healthy running prompt", () => {
    const assertions = extractScheduledTaskAssertions({
      prompt: "检查组件是否正常运行",
      targetContext: { component_id: "gr-demo" },
    });

    expect(assertions).toEqual([
      expect.objectContaining({
        field: "component.status",
        operator: "in",
        expected: ["running", "ready", "healthy"],
      }),
    ]);
  });

  it("does not invent assertions for a generic status query", () => {
    const assertions = extractScheduledTaskAssertions({
      prompt: "查看组件当前状态",
      targetContext: { component_id: "gr-demo" },
    });

    expect(assertions).toEqual([]);
  });

  it("extracts a numeric inverse assertion for disk usage exceed checks", () => {
    const assertions = extractScheduledTaskAssertions({
      prompt: "检查集群节点磁盘占用是否超过80%",
      targetContext: { region_name: "rainbond" },
    });

    expect(assertions).toEqual([
      expect.objectContaining({
        field: "node.disk.usage_percent",
        operator: "lte",
        expected: 80,
        description: "节点磁盘使用率应不超过 80%",
      }),
    ]);
  });

  it("extracts low-than threshold checks as normal-condition lt assertions", () => {
    const assertions = extractScheduledTaskAssertions({
      prompt: "检查集群节点磁盘使用率是否低于80%",
      targetContext: { region_name: "rainbond" },
    });

    expect(assertions).toEqual([
      expect.objectContaining({
        field: "node.disk.usage_percent",
        metric_key: "node.disk.usage_percent",
        operator: "lt",
        expected: 80,
        description: "节点磁盘使用率应低于 80%",
      }),
    ]);
  });

  it("parses and validates LLM JSON assertions against the field catalog", () => {
    const assertions = parseScheduledTaskAssertionsFromLlmContent(
      JSON.stringify({
        assertions: [
          {
            subject: "pod",
            field: "pod.ready",
            operator: "equals",
            expected: true,
            severity: "high",
            confidence: "medium",
            description: "Pod 应处于 Ready 状态",
          },
          {
            subject: "pod",
            field: "pod.unknown",
            operator: "equals",
            expected: true,
          },
        ],
      })
    );

    expect(assertions).toEqual([
      expect.objectContaining({
        subject: "pod",
        field: "pod.ready",
        metric_key: "pod.ready",
        schema_version: 1,
        field_catalog_version: expect.any(String),
        operator: "equals",
        expected: true,
        source: "llm",
      }),
    ]);
  });

  it("normalizes common LLM operator aliases instead of dropping otherwise valid assertions", () => {
    const assertions = parseScheduledTaskAssertionsFromLlmContent(
      JSON.stringify({
        assertions: [
          {
            field: "component.status",
            metric_key: "component.status",
            quantifier: "any",
            operator: "eq",
            expected: "running",
            confidence: "medium",
            prompt_evidence: "检查组件是否运行正常",
            description: "组件状态应等于 running",
          },
        ],
      })
    );

    expect(assertions).toEqual([
      expect.objectContaining({
        metric_key: "component.status",
        quantifier: "any",
        operator: "equals",
        expected: "running",
        source: "llm",
      }),
    ]);
  });

  it("normalizes scalar in/not_in expected values from LLM output", () => {
    const assertions = parseScheduledTaskAssertionsFromLlmContent(
      JSON.stringify({
        assertions: [
          {
            field: "component.status",
            operator: "in",
            expected: "running",
          },
        ],
      })
    );

    expect(assertions).toEqual([
      expect.objectContaining({
        metric_key: "component.status",
        operator: "in",
        expected: ["running"],
      }),
    ]);
  });

  it.each(["none", "latest", "current", "default", "value", "scalar", "exact", "==", "", null])(
    "defaults invalid or single-value LLM quantifier %s by field catalog",
    (quantifier) => {
      const assertions = parseScheduledTaskAssertionsFromLlmContent(
        JSON.stringify({
          assertions: [
            {
              field: "component.status",
              operator: "eq",
              quantifier,
              expected: "running",
            },
          ],
        })
      );

      expect(assertions).toEqual([
        expect.objectContaining({
          metric_key: "component.status",
          operator: "equals",
          quantifier: "single",
          expected: "running",
        }),
      ]);
    }
  );

  it("defaults arbitrary unsupported LLM quantifiers to a catalog-safe quantifier", () => {
    const assertions = parseScheduledTaskAssertionsFromLlmContent(
      JSON.stringify({
        assertions: [
          {
            field: "component.status",
            operator: "eq",
            quantifier: "model-invented-current-value",
            expected: "running",
            description: "组件运行状态应为 running",
          },
        ],
      })
    );

    expect(assertions).toEqual([
      expect.objectContaining({
        metric_key: "component.status",
        operator: "equals",
        quantifier: "single",
        expected: "running",
      }),
    ]);
  });

  it("falls back to LLM JSON extraction when deterministic rules have no assertion", async () => {
    const assertions = await extractScheduledTaskAssertionsWithLlm({
      prompt: "检查测试 Pod 是否 Ready",
      targetContext: { region_name: "rainbond" },
      llmClient: {
        chat: async () => ({
          content: JSON.stringify({
            assertions: [
              {
                subject: "pod",
                field: "pod.ready",
                operator: "equals",
                expected: true,
                severity: "high",
                confidence: "medium",
                description: "Pod 应处于 Ready 状态",
              },
            ],
          }),
          finish_reason: "stop",
        }),
      },
    });

    expect(assertions).toEqual([
      expect.objectContaining({
        field: "pod.ready",
        expected: true,
        source: "llm",
      }),
    ]);
  });

  it("uses semantic LLM compilation for word orders not covered by deterministic rules", async () => {
    const chat = vi.fn(async () => ({
      content: JSON.stringify({
        assertions: [
          {
            field: "component.status",
            operator: "in",
            expected: ["running", "ready", "healthy"],
            description: "组件应处于运行状态",
          },
        ],
      }),
      finish_reason: "stop",
    }));

    expect(
      extractScheduledTaskAssertions({
        prompt: "组件是否运行正常",
        targetContext: { component_id: "gr-demo" },
      })
    ).toEqual([]);

    const assertions = await extractScheduledTaskAssertionsWithLlm({
      prompt: "组件是否运行正常",
      targetContext: { component_id: "gr-demo" },
      llmClient: { chat },
    });

    expect(chat).toHaveBeenCalledTimes(1);
    expect(assertions).toEqual([
      expect.objectContaining({
        metric_key: "component.status",
        operator: "in",
        expected: ["running", "ready", "healthy"],
        source: "llm",
      }),
    ]);
  });

  it("calls the LLM even when deterministic extraction succeeds and retains different assertions", async () => {
    const chat = vi.fn(async () => ({
      content: JSON.stringify({
        assertions: [
          {
            field: "pod.ready",
            quantifier: "all",
            operator: "equals",
            expected: true,
            description: "所有 Pod 应 Ready",
          },
        ],
      }),
      finish_reason: "stop",
    }));

    const assertions = await extractScheduledTaskAssertionsWithLlm({
      prompt: "检查集群节点磁盘占用是否超过80%，并确认所有 Pod Ready",
      targetContext: { region_name: "rainbond" },
      llmClient: { chat },
    });

    expect(chat).toHaveBeenCalledTimes(1);
    expect(assertions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          metric_key: "node.disk.usage_percent",
          source: "rule",
        }),
        expect.objectContaining({
          metric_key: "pod.ready",
          quantifier: "all",
          source: "llm",
        }),
      ])
    );
  });

  it("falls back to deterministic assertions when LLM output is invalid", async () => {
    const assertions = await extractScheduledTaskAssertionsWithLlm({
      prompt: "检查集群节点磁盘占用是否超过80%",
      targetContext: { region_name: "rainbond" },
      llmClient: {
        chat: async () => ({ content: "not json", finish_reason: "stop" }),
      },
    });

    expect(assertions).toEqual([
      expect.objectContaining({
        metric_key: "node.disk.usage_percent",
        expected: 80,
        source: "rule",
      }),
    ]);
  });

  it("aborts assertion compilation when the LLM exceeds the API latency budget", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const chat = vi.fn(
      async (
        _messages: unknown,
        _tools: unknown,
        options?: { signal?: AbortSignal }
      ) =>
        new Promise<never>((_resolve, reject) => {
          signal = options?.signal;
          signal?.addEventListener("abort", () => {
            const error = new Error("aborted");
            error.name = "AbortError";
            reject(error);
          });
        })
    );

    try {
      const pending = extractScheduledTaskAssertionsWithLlm({
        prompt: "检查集群节点磁盘占用是否超过80%",
        targetContext: { region_name: "rainbond" },
        llmClient: { chat } as any,
      });

      expect(signal).toBeInstanceOf(AbortSignal);
      expect(signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(SCHEDULED_TASK_ASSERTION_LLM_TIMEOUT_MS);

      await expect(pending).resolves.toEqual([
        expect.objectContaining({
          metric_key: "node.disk.usage_percent",
          expected: 80,
          source: "rule",
        }),
      ]);
      expect(signal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("merges semantic duplicates with stable selectors and source precedence", () => {
    const llm = assertion("llm", {
      assertion_id: "llm-id",
      selector: { name: "demo", labels: { app: "demo", tier: "api" } },
    });
    const rule = assertion("rule", { assertion_id: "rule-id" });
    const manual = assertion("manual", {
      assertion_id: "manual-id",
      selector: { labels: { tier: "api", app: "demo" }, name: "demo" },
    });
    const another = assertion("llm", {
      assertion_id: "pod-id",
      subject: "pod",
      field: "pod.ready",
      metric_key: "pod.ready",
      selector: undefined,
      quantifier: "all",
      operator: "equals",
      expected: true,
    });

    const merged = mergeScheduledTaskAssertions([llm, another], [manual], [rule]);

    expect(merged).toHaveLength(2);
    expect(merged).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ assertion_id: "manual-id", source: "manual" }),
        expect.objectContaining({ assertion_id: "pod-id", source: "llm" }),
      ])
    );
  });

  it.each([
    ["numeric strings", { field: "node.disk.usage_percent", operator: "lte", expected: "80", quantifier: "max" }],
    ["boolean strings", { field: "pod.ready", operator: "equals", expected: "true", quantifier: "all" }],
    ["mixed in values", { field: "component.status", operator: "in", expected: ["running", 1], quantifier: "single" }],
    ["mismatched units", { field: "node.disk.usage_percent", operator: "lte", expected: 80, quantifier: "max", unit: "bytes" }],
  ])("rejects LLM assertions with %s", (_name, invalid) => {
    const assertions = parseScheduledTaskAssertionsFromLlmContent(
      JSON.stringify({ assertions: [invalid] })
    );

    expect(assertions).toEqual([]);
  });

  it("ignores expected for existence operators and applies catalog metadata and platform severity", () => {
    const assertions = parseScheduledTaskAssertionsFromLlmContent(
      JSON.stringify({
        assertions: [
          {
            field: "resource.exists",
            operator: "exists",
            expected: "model supplied garbage",
            quantifier: "single",
            severity: "low",
            severity_policy: "warning",
          },
        ],
      })
    );

    expect(assertions).toEqual([
      expect.objectContaining({
        metric_key: "resource.exists",
        value_type: "boolean",
        expected: undefined,
        severity: "high",
        severity_policy: "critical",
        source: "llm",
      }),
    ]);
  });

  it("accepts count assertions only as numeric comparisons", () => {
    const assertions = parseScheduledTaskAssertionsFromLlmContent(
      JSON.stringify({
        assertions: [
          {
            field: "pod.ready",
            quantifier: "count",
            operator: "gte",
            expected: 2,
          },
        ],
      })
    );

    expect(assertions).toEqual([
      expect.objectContaining({
        metric_key: "pod.ready",
        quantifier: "count",
        operator: "gte",
        expected: 2,
        value_type: "number",
      }),
    ]);
  });

  it.each([
    ["in", [1, 2]],
    ["contains", 2],
    ["exists", undefined],
    ["gte", "2"],
    ["gte", -1],
    ["gte", 1.5],
  ])("rejects count operator/value pair %s", (operator, expected) => {
    const assertions = parseScheduledTaskAssertionsFromLlmContent(
      JSON.stringify({
        assertions: [
          { field: "pod.ready", quantifier: "count", operator, expected },
        ],
      })
    );

    expect(assertions).toEqual([]);
  });

  it("rebuilds duplicate LLM assertion IDs and keeps them globally unique", () => {
    const assertions = parseScheduledTaskAssertionsFromLlmContent(
      JSON.stringify({
        assertions: [
          {
            assertion_id: "duplicate-id",
            field: "pod.ready",
            quantifier: "all",
            operator: "equals",
            expected: true,
          },
          {
            assertion_id: "duplicate-id",
            field: "node.disk.usage_percent",
            quantifier: "max",
            operator: "lte",
            expected: 80,
          },
        ],
      })
    );

    expect(assertions).toHaveLength(2);
    expect(new Set(assertions.map((item) => item.assertion_id)).size).toBe(2);
  });

  it("canonicalizes evaluator-supported LLM selectors before semantic merging", () => {
    const assertions = parseScheduledTaskAssertionsFromLlmContent(
      JSON.stringify({
        assertions: [
          {
            field: "pod.ready",
            quantifier: "all",
            operator: "equals",
            expected: true,
            selector: {
              kind: " pod ",
              namespace: " team-a ",
              name: " demo ",
            },
          },
        ],
      })
    );

    expect(assertions[0]?.selector).toEqual({
      kind: "pod",
      namespace: "team-a",
      name: "demo",
    });
  });

  it.each([
    {},
    { cluster: "region-a" },
    { labels: { app: "demo" } },
    { dimensions: { mount: "/" } },
    { kind: " " },
    { namespace: null },
  ])("rejects LLM assertions with unsafe selector %j", (selector) => {
    const assertions = parseScheduledTaskAssertionsFromLlmContent(
      JSON.stringify({
        assertions: [{
          field: "pod.ready",
          quantifier: "all",
          operator: "equals",
          expected: true,
          selector,
        }],
      })
    );

    expect(assertions).toEqual([]);
  });

  it("makes duplicate IDs unique after merging different semantic assertions", () => {
    const merged = mergeScheduledTaskAssertions(
      [assertion("rule", { assertion_id: "same-id" })],
      [
        assertion("llm", {
          assertion_id: "same-id",
          field: "pod.ready",
          metric_key: "pod.ready",
          subject: "pod",
          quantifier: "all",
          operator: "equals",
          expected: true,
          selector: undefined,
        }),
      ]
    );

    expect(merged).toHaveLength(2);
    expect(new Set(merged.map((item) => item.assertion_id)).size).toBe(2);
  });

  it("does not merge assertions across current and legacy catalog field refs", () => {
    const current = assertion("llm", {
      assertion_id: "current-status",
      catalog_field_ref_id: "current:component.status",
      operator: "equals",
      expected: "healthy",
      selector: undefined,
    });
    const legacy = assertion("manual", {
      assertion_id: "legacy-status",
      catalog_field_ref_id: "legacy:component.status:legacy-status",
      operator: "equals",
      expected: "closed",
      selector: undefined,
    });

    const merged = mergeScheduledTaskAssertions([current], [legacy]);

    expect(merged).toHaveLength(2);
    expect(merged.map((item) => item.assertion_id)).toEqual(
      expect.arrayContaining(["current-status", "legacy-status"])
    );
  });
});
