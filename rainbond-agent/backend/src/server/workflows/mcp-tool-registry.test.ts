import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  getMcpToolRegistry,
  resetMcpToolRegistryForTests,
} from "./mcp-tool-registry.js";

describe("MCP tool registry", () => {
  beforeEach(() => {
    resetMcpToolRegistryForTests();
  });

  it("does not cache a failed tools/list response", async () => {
    const listTools = vi
      .fn()
      .mockRejectedValueOnce(new Error("MCP HTTP session not found"))
      .mockResolvedValueOnce([
        {
          name: "rainbond_query_enterprises",
          inputSchema: { type: "object" },
        },
      ]);

    await expect(getMcpToolRegistry({ listTools })).resolves.toEqual(new Map());
    await expect(getMcpToolRegistry({ listTools })).resolves.toEqual(
      new Map([
        [
          "rainbond_query_enterprises",
          {
            name: "rainbond_query_enterprises",
            inputSchema: { type: "object" },
          },
        ],
      ])
    );
    expect(listTools).toHaveBeenCalledTimes(2);
  });

  it("does not cache an empty tools/list response", async () => {
    const listTools = vi
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          name: "rainbond_query_enterprises",
          inputSchema: { type: "object" },
        },
      ]);

    await expect(getMcpToolRegistry({ listTools })).resolves.toEqual(new Map());
    await expect(getMcpToolRegistry({ listTools })).resolves.toEqual(
      new Map([
        [
          "rainbond_query_enterprises",
          {
            name: "rainbond_query_enterprises",
            inputSchema: { type: "object" },
          },
        ],
      ])
    );
    expect(listTools).toHaveBeenCalledTimes(2);
  });
});
