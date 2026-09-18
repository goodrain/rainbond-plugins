// @vitest-environment node
import { describe, expect, it } from "vitest";
import { normalizeRainbondMcpToolInput } from "../../src/server/integrations/rainbond-mcp/tool-input-normalizers";

describe("rainbond MCP tool input normalizers", () => {
  it("normalizes a decimal app_id at every Rainbond Tool boundary", () => {
    expect(
      normalizeRainbondMcpToolInput("rainbond_query_components", {
        enterprise_id: "e-1",
        app_id: " 134 ",
      })
    ).toEqual({ enterprise_id: "e-1", app_id: 134 });
  });

  it.each(["app-123", "0", 0, -1, "9007199254740992"])(
    "rejects invalid app_id %j before invoking a Rainbond Tool",
    (appId) => {
      expect(() =>
        normalizeRainbondMcpToolInput("rainbond_query_components", {
          enterprise_id: "e-1",
          app_id: appId,
        })
      ).toThrow(/safe positive integer|positive integer/i);
    }
  );

  it("normalizes component port protocols without changing other fields", () => {
    const input = {
      operation: "update_protocol",
      port: 80,
      protocol: " HTTPS ",
      ports: [
        { port: 8080, protocol: " Grpc " },
        { port: 9090, protocol: "HTTP" },
      ],
    };

    expect(normalizeRainbondMcpToolInput("rainbond_manage_component_ports", input)).toEqual({
      operation: "update_protocol",
      port: 80,
      protocol: "https",
      ports: [
        { port: 8080, protocol: "grpc" },
        { port: 9090, protocol: "http" },
      ],
    });
  });

  it("leaves unrelated tools unchanged", () => {
    const input = { protocol: " HTTPS " };

    expect(normalizeRainbondMcpToolInput("rainbond_create_gateway_rules", input)).toEqual(input);
  });
});
