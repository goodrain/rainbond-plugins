import type { McpToolResult } from "../integrations/rainbond-mcp/types.js";
import type { RainbondQueryToolClient } from "../integrations/rainbond-mcp/query-tools.js";
import { isAbortError } from "./abort-error.js";

// DNS-1035 label rules: lowercase + digits + hyphen, must start with a
// letter, must end with [a-z0-9], max 63 chars. The MCP create_app schema
// uses the same shape: ^[a-z]([-a-z0-9]*[a-z0-9])?$.
function normalizeK8sAppNameSeed(value: string): string {
  const lowered = (value || "").trim().toLowerCase();
  const replaced = lowered.replace(/[^a-z0-9-]+/g, "-").replace(/-+/g, "-");
  const trimmed = replaced.replace(/^-+|-+$/g, "");

  if (!trimmed) {
    return "app";
  }
  if (!/^[a-z]/.test(trimmed)) {
    return `app-${trimmed}`;
  }
  return trimmed;
}

// Build a unique, K8s-compliant app name seeded from the user-facing
// app_name. The base36 millisecond suffix makes the result effectively
// collision-free even across rapid retries.
export function buildGeneratedK8sAppName(value: string): string {
  const seed = normalizeK8sAppNameSeed(value);
  const suffix = Date.now().toString(36).slice(-6);
  const maxSeedLength = 63 - suffix.length - 1;
  const truncatedSeed =
    seed.slice(0, maxSeedLength).replace(/-+$/g, "") || "app";

  return `${truncatedSeed}-${suffix}`;
}

// Detect rainbond-console name-collision errors so the runtime can decide
// whether auto-retry (with a numeric suffix) is appropriate. Covers both
// the group_name path ("app name exist" / "应用名称已存在") and the k8s_app
// path (ErrK8sAppExists, error_code 21003 / "应用英文名已存在"). The MCP
// view returns these under structuredContent as { error_code, msg, msg_show }.
export function isAppNameCollisionError(
  output: McpToolResult<unknown> | null | undefined
): boolean {
  if (!output || !output.isError) return false;
  const sc = (output.structuredContent || {}) as {
    error_code?: number;
    msg?: string;
    msg_show?: string;
  };
  if (sc.error_code === 21003) return true;
  const msg = (sc.msg || "").toLowerCase();
  if (msg.includes("app name exist") || msg.includes("k8s app exist")) {
    return true;
  }
  const msgShow = sc.msg_show || "";
  return (
    msgShow.includes("应用名称已存在") || msgShow.includes("应用英文名已存在")
  );
}

export interface CollisionRetryResult {
  output: McpToolResult<unknown>;
  finalInput: Record<string, unknown>;
  // Non-null only when the retry resolved a collision via rename.
  renameNotice: string | null;
}

// Auto-retry rainbond_create_app on name collision. Re-approval is NOT
// requested: the user already approved the create-an-app intent on the
// first attempt, and the rename stays within that intent (suffix only).
// On success the returned structuredContent carries a rename_notice so
// the LLM tells the user about the rename.
export async function retryCreateAppOnNameCollision(params: {
  client: Pick<RainbondQueryToolClient, "callTool">;
  input: Record<string, unknown>;
  firstError: McpToolResult<unknown>;
  callOpts?: { signal?: AbortSignal; timeoutMs?: number };
  maxAttempts?: number;
}): Promise<CollisionRetryResult> {
  const { client, input, firstError, callOpts, maxAttempts = 3 } = params;
  const originalAppName =
    typeof input.app_name === "string" ? input.app_name : "";
  if (!originalAppName || !isAppNameCollisionError(firstError)) {
    return { output: firstError, finalInput: input, renameNotice: null };
  }

  let lastOutput: McpToolResult<unknown> = firstError;
  let lastInput: Record<string, unknown> = input;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const suffix = attempt + 2; // first retry is "-2"
    const candidateName = `${originalAppName}-${suffix}`;
    const candidateInput: Record<string, unknown> = {
      ...input,
      app_name: candidateName,
      k8s_app: buildGeneratedK8sAppName(candidateName),
    };
    let retryOutput: McpToolResult<unknown>;
    try {
      retryOutput = await client.callTool(
        "rainbond_create_app",
        candidateInput,
        callOpts
      );
    } catch (err) {
      if (isAbortError(err)) throw err;
      return { output: lastOutput, finalInput: lastInput, renameNotice: null };
    }
    lastOutput = retryOutput;
    lastInput = candidateInput;
    if (!retryOutput.isError) {
      const baseStructured =
        (retryOutput.structuredContent as Record<string, unknown>) || {};
      const notice = `原名 "${originalAppName}" 已被占用，已自动改用 "${candidateName}" 创建。请在回复用户时如实说明改名情况。`;
      const annotatedStructured = {
        ...baseStructured,
        rename_notice: notice,
        original_requested_app_name: originalAppName,
      };
      return {
        output: {
          ...retryOutput,
          structuredContent: annotatedStructured as unknown as never,
          content: [
            { type: "text", text: JSON.stringify(annotatedStructured) },
          ],
        },
        finalInput: candidateInput,
        renameNotice: notice,
      };
    }
    if (!isAppNameCollisionError(retryOutput)) {
      return {
        output: retryOutput,
        finalInput: candidateInput,
        renameNotice: null,
      };
    }
  }
  return { output: lastOutput, finalInput: lastInput, renameNotice: null };
}
