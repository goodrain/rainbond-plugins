import type { RequestActor } from "../../../shared/types.js";
import type { CallToolOptions } from "../../integrations/rainbond-mcp/client.js";
import type { RainbondQueryToolClient } from "../../integrations/rainbond-mcp/query-tools.js";
import type {
  McpToolDefinition,
  McpToolResult,
} from "../../integrations/rainbond-mcp/types.js";

const FORBIDDEN_ARGUMENT_KEYS = [
  "authorization",
  "cookie",
  "token",
  "kubeconfig",
  "credentialprofile",
];

export const FEISHU_DENIED_CONSOLE_TOOL_NAMES = new Set([
  "rainbond_analyze_env_conflicts",
  "rainbond_exec",
  "rainbond_wait_for_build_completion",
  "rainbond_rewrite_snapshot_images",
  "rainbond_publish_snapshot_to_store",
]);

interface ServiceMcpCredentials {
  authorization: string;
  cookie: string;
}

interface ScopeField {
  aliases: readonly string[];
  value: string | undefined;
}

export function isInternalFeishuActor(
  actor: { authMode?: RequestActor["authMode"]; sourceSystem?: string }
): boolean {
  return actor.authMode === "internal" && actor.sourceSystem === "feishu";
}

export function requireFeishuMcpCredentials(
  actor: { authMode?: RequestActor["authMode"]; sourceSystem?: string },
  credentials: ServiceMcpCredentials | null
): ServiceMcpCredentials {
  if (
    !isInternalFeishuActor(actor) ||
    !credentials?.authorization ||
    !credentials.cookie
  ) {
    throw new Error("feishu_credential_unavailable");
  }
  return credentials;
}

/**
 * Feishu uses the same catalog as the Web Agent. This wrapper is only a
 * channel boundary: it pins enterprise scope and blocks credential injection.
 * Mutating tools continue through the shared approval gate in the controller.
 */
export function createFeishuScopedToolClient(input: {
  delegate: RainbondQueryToolClient;
  actor: RequestActor;
}): RainbondQueryToolClient {
  const definitions = new Map<string, McpToolDefinition>();
  let catalogLoaded = false;
  let catalogLoading: Promise<McpToolDefinition[]> | undefined;

  const loadCatalog = (refresh = false): Promise<McpToolDefinition[]> => {
    if (!refresh && catalogLoaded) return Promise.resolve([...definitions.values()]);
    if (catalogLoading) return catalogLoading;
    catalogLoading = input.delegate.listTools().then((tools) => {
      definitions.clear();
      for (const tool of tools) {
        if (!FEISHU_DENIED_CONSOLE_TOOL_NAMES.has(tool.name)) {
          definitions.set(tool.name, tool);
        }
      }
      catalogLoaded = true;
      return [...definitions.values()];
    }).finally(() => {
      catalogLoading = undefined;
    });
    return catalogLoading;
  };

  return {
    async listTools() {
      return loadCatalog(true);
    },
    async getAvailability() {
      return input.delegate.getAvailability
        ? input.delegate.getAvailability()
        : { consoleMcp: { status: "available" as const } };
    },
    async callTool<T = unknown>(
      name: string,
      arguments_: Record<string, unknown>,
      options?: CallToolOptions
    ): Promise<McpToolResult<T>> {
      if (FEISHU_DENIED_CONSOLE_TOOL_NAMES.has(name)) {
        return denied<T>("feishu_tool_denied");
      }
      if (hasForbiddenArgument(arguments_)) {
        return denied<T>("feishu_tool_denied");
      }
      if (!catalogLoaded) {
        try {
          await loadCatalog();
        } catch {
          return denied<T>("feishu_tool_failed");
        }
      }
      const definition = definitions.get(name);
      if (!definition) return denied<T>("feishu_tool_denied");
      const scoped = applyActorScope(arguments_, definition, input.actor);
      if (!scoped) return denied<T>("feishu_scope_denied");
      try {
        return await input.delegate.callTool<T>(name, scoped, options);
      } catch {
        return denied<T>("feishu_tool_failed");
      }
    },
  };
}

function applyActorScope(
  raw: Record<string, unknown>,
  definition: McpToolDefinition | undefined,
  actor: RequestActor
): Record<string, unknown> | null {
  const scoped = { ...raw };
  const fields: ScopeField[] = [
    { aliases: ["enterprise_id", "enterpriseId"], value: actor.enterpriseId },
  ];
  const properties = readSchemaProperties(definition);
  for (const field of fields) {
    for (const alias of field.aliases) {
      if (!(alias in scoped)) continue;
      const value = scoped[alias];
      if (typeof value !== "string" || !field.value || value !== field.value) {
        return null;
      }
    }
    if (!field.value) continue;
    const schemaAlias = field.aliases.find((alias) => alias in properties);
    if (schemaAlias && !(schemaAlias in scoped)) scoped[schemaAlias] = field.value;
  }
  return scoped;
}

function readSchemaProperties(
  definition: McpToolDefinition | undefined
): Record<string, unknown> {
  const value = definition?.inputSchema?.properties;
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function hasForbiddenArgument(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some(hasForbiddenArgument);
  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    const normalized = key.toLowerCase().replace(/[-_]/g, "");
    if (FORBIDDEN_ARGUMENT_KEYS.some((item) => normalized.includes(item))) return true;
    if (hasForbiddenArgument(nested)) return true;
  }
  return false;
}

function denied<T>(code: string): McpToolResult<T> {
  return {
    isError: true,
    structuredContent: { error: { code, message: code } } as T,
    content: [{ type: "text", text: code }],
  };
}

/** @deprecated Use the full-catalog enterprise scoped client. */
export const createFeishuReadOnlyToolClient = createFeishuScopedToolClient;

/** @deprecated Use delegated Feishu credentials. */
export const requireFeishuServiceMcpCredentials = requireFeishuMcpCredentials;
