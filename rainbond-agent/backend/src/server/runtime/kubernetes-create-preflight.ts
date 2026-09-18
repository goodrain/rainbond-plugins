import type { McpToolResult } from "../integrations/rainbond-mcp/types.js";

const CREATE_RESOURCE_TOOL = "rainbond_kube_create_resource";
const DESCRIBE_RESOURCE_TOOL = "rainbond_kube_describe_resource";

export interface KubernetesCreatePreflightTarget {
  context_id?: string;
  region_name?: string;
  namespace: string;
  kind: string;
  name: string;
}

export interface KubernetesCreatePreflightBlock {
  blocked: true;
  isError: true;
  preflight: true;
  tool_name: string;
  reason:
    | "resource_already_exists"
    | "resource_terminating"
    | "preflight_failed";
  error: string;
  remediation: string;
  target: KubernetesCreatePreflightTarget;
}

export async function preflightKubernetesCreateResource(params: {
  toolName: string;
  args: Record<string, unknown>;
  callTool: (
    name: string,
    args: Record<string, unknown>
  ) => Promise<McpToolResult<Record<string, unknown>>>;
}): Promise<KubernetesCreatePreflightBlock | null> {
  if (params.toolName !== CREATE_RESOURCE_TOOL) {
    return null;
  }

  const target = extractCreateTarget(params.args);
  if (!target) {
    return null;
  }

  const describeArgs: Record<string, unknown> = {
    namespace: target.namespace,
    kind: target.kind,
    name: target.name,
  };
  if (target.context_id) {
    describeArgs.context_id = target.context_id;
  }
  if (target.region_name) {
    describeArgs.region_name = target.region_name;
  }

  const describeResult = await params.callTool(
    DESCRIBE_RESOURCE_TOOL,
    describeArgs
  );

  if (describeResult.isError) {
    const errorText = stringifyToolError(describeResult);
    if (isNotFoundError(errorText)) {
      return null;
    }
    return buildBlock({
      reason: "preflight_failed",
      target,
      detail: errorText,
    });
  }

  const object = readObject(describeResult.structuredContent);
  const metadata = readRecord(object?.metadata);
  const reason = metadata?.deletionTimestamp
    ? "resource_terminating"
    : "resource_already_exists";
  return buildBlock({ reason, target });
}

function extractCreateTarget(
  args: Record<string, unknown>
): KubernetesCreatePreflightTarget | null {
  const manifest = readRecord(args.manifest);
  const metadata = readRecord(manifest?.metadata);
  const kind = readString(manifest?.kind) || readString(args.kind);
  const name = readString(metadata?.name) || readString(args.name);
  const namespace =
    readString(args.namespace) ||
    readString(metadata?.namespace);
  if (!kind || !name || !namespace) {
    return null;
  }
  const contextId = readString(args.context_id) || readString(args.contextId);
  const regionName =
    readString(args.region_name) || readString(args.regionName);
  return {
    ...(contextId ? { context_id: contextId } : {}),
    ...(regionName ? { region_name: regionName } : {}),
    namespace,
    kind,
    name,
  };
}

function readObject(
  structuredContent: Record<string, unknown> | undefined
): Record<string, unknown> | null {
  const direct = readRecord(structuredContent?.object);
  if (direct) {
    return direct;
  }
  return readRecord(structuredContent?.output_summary);
}

function buildBlock(input: {
  reason: KubernetesCreatePreflightBlock["reason"];
  target: KubernetesCreatePreflightTarget;
  detail?: string;
}): KubernetesCreatePreflightBlock {
  const targetText = `${input.target.namespace}/${input.target.kind}/${input.target.name}`;
  const error =
    input.reason === "resource_terminating"
      ? `Kubernetes ${targetText} 正在删除中，暂不发起创建审批。`
      : input.reason === "resource_already_exists"
        ? `Kubernetes ${targetText} 已存在，暂不发起创建审批。`
        : `创建 Kubernetes ${targetText} 前的存在性检查失败，暂不发起创建审批。`;
  const remediation =
    input.reason === "preflight_failed"
      ? `请先用只读查询确认目标资源状态，排除凭据或 API 错误后再创建。${input.detail ? `原始错误：${input.detail}` : ""}`
      : "请先使用 rainbond_kube_describe_resource 或 rainbond_kube_list_resources 轮询确认该资源不存在（404/not found）后，再发起一次创建审批；不要在删除完成前重复请求创建审批。";
  return {
    blocked: true,
    isError: true,
    preflight: true,
    tool_name: CREATE_RESOURCE_TOOL,
    reason: input.reason,
    error,
    remediation,
    target: input.target,
  };
}

function stringifyToolError(
  result: McpToolResult<Record<string, unknown>>
): string {
  const structured = result.structuredContent || {};
  const error = structured.error;
  if (typeof error === "string") {
    return error;
  }
  if (error) {
    return JSON.stringify(error);
  }
  return result.content
    .map((item) => item.text)
    .filter(Boolean)
    .join("\n");
}

function isNotFoundError(text: string): boolean {
  return /not\s*found|404|does not exist|notfound/i.test(text);
}

function readRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}
