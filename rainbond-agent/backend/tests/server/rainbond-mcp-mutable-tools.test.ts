// @vitest-environment node
import { describe, expect, it } from "vitest";
import { buildMutableMcpToolDefinitions } from "../../src/server/integrations/rainbond-mcp/mutable-tools";
import type { McpToolDefinition } from "../../src/server/integrations/rainbond-mcp/types";

describe("rainbond mutable MCP tool definitions", () => {
  it("hides console-only delete-app confirmation fields from the LLM schema", () => {
    const tools: McpToolDefinition[] = [
      {
        name: "rainbond_delete_app",
        description: "Delete an application",
        inputSchema: {
          type: "object",
          properties: {
            app_id: { type: "integer" },
            team_name: { type: "string" },
            confirm: { type: "boolean" },
            confirmation_token: { type: "string" },
          },
          required: ["app_id"],
        },
      },
    ];

    const [toolDefinition] = buildMutableMcpToolDefinitions(tools);
    const parameters = toolDefinition.function.parameters as {
      properties?: Record<string, unknown>;
    };

    expect(parameters.properties).toMatchObject({
      app_id: { type: "integer" },
      team_name: { type: "string" },
    });
    expect(parameters.properties).not.toHaveProperty("confirm");
    expect(parameters.properties).not.toHaveProperty("confirmation_token");
  });
});
