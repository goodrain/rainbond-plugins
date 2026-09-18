import { Ajv, type ErrorObject, type ValidateFunction } from "ajv";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import type { McpToolDefinition } from "./types.js";

const options = {
  allErrors: true,
  strict: false,
  coerceTypes: false,
  useDefaults: false,
  removeAdditional: false,
  addUsedSchema: false,
};
const draft7 = new Ajv(options);
const draft2020 = new Ajv2020(options);
addFormats.default(draft7);
addFormats.default(draft2020);
const cache = new WeakMap<
  object,
  Partial<Record<"raw" | "final", ValidateFunction>>
>();
const contextFields = new Set([
  "enterprise_id",
  "team_name",
  "region_name",
  "app_id",
  "service_id",
  "new_gpu", // Filled from the current component for vertical scaling.
]);

export interface ToolInputError {
  isError: true;
  error: { code: string; message: string };
  issues: Array<{ path: string; keyword: string }>;
  instruction: string;
}

function issue(error: ErrorObject): { path: string; keyword: string } {
  const field = error.params.missingProperty ?? error.params.additionalProperty;
  const suffix =
    typeof field === "string"
      ? "/" + field.replace(/~/g, "~0").replace(/\//g, "~1")
      : "";
  return { path: error.instancePath + suffix || "/", keyword: error.keyword };
}

/** Validate the advertised contract without repairing JSON or changing user values.
 * Raw validation permits only fields that the runtime can fill from session context.
 * Error output contains field paths, never argument values (which may be secrets).
 */
export function validateToolInput(
  tool: McpToolDefinition,
  input: unknown,
  phase: "raw" | "final" = "final"
): ToolInputError | null {
  const schema = tool.inputSchema;
  if (!schema) return null; // Legacy internal tools without an advertised contract.
  let validate: ValidateFunction;
  try {
    const entry = cache.get(schema) ?? {};
    if (!entry[phase]) {
      const contract =
        phase === "raw" && Array.isArray(schema.required)
          ? {
              ...schema,
              required: schema.required.filter(
                (key) => !contextFields.has(key)
              ),
            }
          : schema;
      const engine = String(schema.$schema || "").includes("2020-12")
        ? draft2020
        : draft7;
      entry[phase] = engine.compile(contract);
      cache.set(schema, entry);
    }
    validate = entry[phase]!;
  } catch {
    return {
      isError: true,
      error: {
        code: "tool_schema_unavailable",
        message: "工具参数契约无法校验，本次工具未执行。",
      },
      issues: [],
      instruction:
        "停止调用该工具，报告工具 schema 故障；不要通过试调用绕过校验。",
    };
  }
  if (validate(input)) return null;
  return {
    isError: true,
    error: {
      code: "invalid_tool_arguments_schema",
      message: "工具参数不符合 schema，本次工具未执行，也未请求审批。",
    },
    issues: (validate.errors ?? []).slice(0, 20).map(issue),
    instruction:
      "按 issues 中的 JSON 路径修正参数。业务字段必须放在工具参数顶层，resources 等按 schema 传对象；不要添加 arguments 字符串包裹，不要猜测或改写已经由查询确认的 model_key。",
  };
}

/** Runtime lookup helpers may add display names absent from a closed API schema.
 * Never remove supplied arguments; drop only undeclared runtime additions.
 */
export function constrainEnrichedToolInput(
  tool: McpToolDefinition,
  original: Record<string, unknown>,
  enriched: Record<string, unknown>
): Record<string, unknown> {
  const schema = tool.inputSchema;
  if (
    schema?.additionalProperties !== false ||
    !schema.properties ||
    typeof schema.properties !== "object"
  )
    return enriched;
  const properties = schema.properties as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(enriched).filter(
      ([key]) =>
        Object.prototype.hasOwnProperty.call(original, key) ||
        Object.prototype.hasOwnProperty.call(properties, key)
    )
  );
}
