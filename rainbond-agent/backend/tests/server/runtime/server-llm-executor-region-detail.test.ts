// @vitest-environment node
import { describe, expect, it } from "vitest";
import { ServerLlmExecutor } from "../../../src/server/runtime/server-llm-executor";

function createExecutor(): any {
  return new ServerLlmExecutor({
    broker: {} as any,
    eventPublisher: {} as any,
  } as any) as any;
}

describe("ServerLlmExecutor region detail input enrichment", () => {
  it("adds context region_name for region detail even when the cached schema only declares region_id", () => {
    const executor = createExecutor();

    const enrichedInput = executor.enrichQueryToolInput(
      "rainbond_get_region_detail",
      {
        region_id: "rainbond",
      },
      {
        region_name: "rainbond",
      },
      {
        tenantId: "demo-team",
        userId: "u_1",
        username: "alice",
        sourceSystem: "rainbond-ui",
      },
      {
        name: "rainbond_get_region_detail",
        inputSchema: {
          type: "object",
          properties: {
            region_id: { type: "string" },
            extend_info: { type: "boolean" },
          },
          required: ["region_id"],
        },
      }
    );

    expect(enrichedInput).toEqual({
      region_id: "rainbond",
      region_name: "rainbond",
    });
  });
});
