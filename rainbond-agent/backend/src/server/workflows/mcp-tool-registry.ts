import type { McpToolDefinition } from "../integrations/rainbond-mcp/types.js";
import { classifyMcpError } from "../telemetry/mcp-error-classifier.js";

export interface ListToolsCapableClient {
  listTools(): Promise<McpToolDefinition[]>;
}

export type McpToolRegistry = Map<string, McpToolDefinition>;

let cachedRegistry: McpToolRegistry | null = null;
let inFlight: Promise<McpToolRegistry> | null = null;

/**
 * Process-lifetime cache for the MCP tools/list output.
 *
 * The compiled loop runner uses this so the LLM sees each MCP tool's real
 * description and inputSchema (with required fields), not a stripped-down
 * shape rebuilt from SKILL.md. First caller pays the round-trip; subsequent
 * callers — including ones from other request scopes — share the same map.
 *
 * If listTools fails (MCP unreachable, schema malformed) we return an empty
 * registry rather than throw, so the loop can still fall back to the legacy
 * SKILL.md-driven schema and not block the whole skill. Failed responses are
 * deliberately not cached so a transient outage cannot poison the process for
 * every later request.
 */
export async function getMcpToolRegistry(
  client: ListToolsCapableClient
): Promise<McpToolRegistry> {
  if (cachedRegistry) return cachedRegistry;
  if (inFlight) return inFlight;

  inFlight = (async () => {
    try {
      const tools = await client.listTools();
      const map: McpToolRegistry = new Map();
      for (const tool of tools) {
        if (tool && tool.name) {
          map.set(tool.name, tool);
        }
      }
      // An empty catalog is indistinguishable from a graceful transport
      // fallback. Do not let it poison the process-wide cache; a later request
      // must be able to repopulate the registry after the dependency recovers.
      if (map.size > 0) {
        cachedRegistry = map;
      }
      return map;
    } catch (error) {
      console.warn("[mcp-catalog] tools/list failed", {
        errorCode: classifyMcpError(
          error instanceof Error ? error.message : ""
        ),
      });
      return new Map();
    } finally {
      inFlight = null;
    }
  })();

  return inFlight;
}

export function resetMcpToolRegistryForTests(): void {
  cachedRegistry = null;
  inFlight = null;
}
