import { describe, expect, it } from "vitest";
import { validateToolInput } from "./tool-input-validator.js";
const schema = {
  type: "object",
  additionalProperties: false,
  required: ["team_name", "model_key", "resources"],
  properties: {
    team_name: { type: "string" },
    model_key: { type: "string", minLength: 1 },
    resources: {
      type: "object",
      additionalProperties: false,
      properties: {
        gpu_count: { type: "integer", minimum: 1 },
      },
    },
  },
};
const tool = {
  name: "rainbond_create_ai_engine_instance",
  inputSchema: schema,
};
describe("validateToolInput", () => {
  it("rejects wrapped arguments without parsing their contents", () => {
    const input = { arguments: '{"model_key":"secret"}' };
    const result = validateToolInput(tool, input);
    expect(result?.error.code).toBe("invalid_tool_arguments_schema");
    expect(JSON.stringify(result)).not.toContain("secret");
    expect(result?.issues.some((i) => i.path === "/model_key")).toBe(true);
  });
  it("rejects nested type errors and unknown fields", () => {
    const result = validateToolInput(tool, {
      team_name: "default",
      model_key: "m",
      resources: { gpu_count: "1", bogus: true },
    });
    expect(result?.issues.map((i) => i.path)).toContain("/resources/gpu_count");
    expect(result?.issues.map((i) => i.path)).toContain("/resources/bogus");
  });
  it("does not coerce, remove or add values", () => {
    const input = {
      team_name: "default",
      model_key: "modelscope:Qwen/Qwen3-1.7B",
      resources: { gpu_count: 1 },
    };
    const before = structuredClone(input);
    expect(validateToolInput(tool, input)).toBeNull();
    expect(input).toEqual(before);
  });
  it("allows missing context only in the raw input phase", () => {
    const input = { model_key: "m", resources: { gpu_count: 1 } };
    expect(validateToolInput(tool, input, "raw")).toBeNull();
    expect(validateToolInput(tool, input)?.issues.map((i) => i.path)).toContain(
      "/team_name"
    );
  });
  it("still rejects missing business fields in the raw phase", () => {
    expect(
      validateToolInput(tool, {}, "raw")?.issues.map((i) => i.path)
    ).toContain("/model_key");
  });
  it("fails closed for invalid schemas", () => {
    expect(
      validateToolInput({ name: "bad", inputSchema: { type: "invalid" } }, {})
        ?.error.code
    ).toBe("tool_schema_unavailable");
  });
  it("supports open dictionaries and composition without closing them", () => {
    const open = {
      name: "open",
      inputSchema: {
        type: "object",
        properties: {
          env: { type: "object", additionalProperties: { type: "string" } },
        },
        required: ["env"],
      },
    };
    expect(validateToolInput(open, { env: { A: "value" } })).toBeNull();
    expect(validateToolInput(open, { env: { A: 2 } })).not.toBeNull();
  });
});

it("validates draft 2020 and format constraints", () => {
  const tool = {
    name: "schema2020",
    inputSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: { url: { type: "string", format: "uri" } },
      required: ["url"],
    },
  };
  expect(validateToolInput(tool, { url: "https://example.com" })).toBeNull();
  expect(validateToolInput(tool, { url: "bad" })).not.toBeNull();
});
it("permits legacy tools without a schema and rejects nonobjects against object schemas", () => {
  expect(validateToolInput({ name: "legacy" }, {})).toBeNull();
  expect(validateToolInput(tool, null)?.issues[0].path).toBe("/");
});

it("drops only runtime-injected display fields outside a closed schema", async () => {
  const { constrainEnrichedToolInput } = await import(
    "./tool-input-validator.js"
  );
  const supplied = { model_key: "m" };
  const enriched = {
    model_key: "m",
    team_name: "default",
    group_name: "display",
  };
  expect(constrainEnrichedToolInput(tool, supplied, enriched)).toEqual({
    model_key: "m",
    team_name: "default",
  });
  expect(
    constrainEnrichedToolInput(tool, { group_name: "supplied" }, enriched)
  ).toEqual(enriched);
  expect(
    constrainEnrichedToolInput({ name: "open" }, supplied, enriched)
  ).toEqual(enriched);
});
