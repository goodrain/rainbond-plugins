import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { RainSkillsAuditClient } from "./rainskills-audit-client.js";

describe("RainSkillsAuditClient", () => {
  it("uses the enterprise token and validates cursor pages", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      data: [], meta: { next_cursor: 0, has_more: false },
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    const client = new RainSkillsAuditClient({ consoleBaseUrl: "http://console", fetchImpl: fetchImpl as typeof fetch });
    await expect(client.listEvents("e1", 0)).resolves.toMatchObject({ nextCursor: 0, hasMore: false });
    expect(fetchImpl).toHaveBeenCalledWith(
      expect.stringContaining("after_cursor=0"),
      expect.objectContaining({ headers: expect.objectContaining({ "X-Internal-Token": "e1" }) })
    );
  });

  it("accepts a bounded optional operation descriptor without changing the v1 event schema", async () => {
    const event = {
      schema: "rainskills.operation.v1",
      event_id: "event-1",
      event_type: "operation_started",
      occurred_at: "2026-08-19T01:00:00.000Z",
      operation: {
        operation_id: "op-1", enterprise_id: "e1", user_id: "u1", username: "admin",
        deploy_client: "codex", tool_name: "rainbond_operate_app", operation_class: "write",
        risk: "medium", scope: "component", arguments_digest: "a".repeat(64),
        target_context: {}, input_json: { action: "restart", service_ids: ["service-1"] },
        operation_descriptor: {
          schema: "rainskills.audit-operation.v1", effect: "write", action: "restart",
          resource_type: "component_runtime", scope: "component", target_mode: "single",
          targets: [{
            type: "component", id: "service-1", navigation_id: "gr-one", name: "demo",
          }],
        },
        confirmation_type: "rainskills_cli", status: "executing", output_summary: null,
        error_code: null, error_message: null, started_at: "2026-08-19T01:00:00.000Z",
        finished_at: null,
      },
      skill: null,
    };
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      data: [{ cursor: 1, event }], meta: { next_cursor: 1, has_more: false },
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    const client = new RainSkillsAuditClient({
      consoleBaseUrl: "http://console", fetchImpl: fetchImpl as typeof fetch,
    });

    const page = await client.listEvents("e1", 0);

    expect(page.data[0].event.operation.operation_descriptor?.targets[0]).toEqual({
      type: "component", id: "service-1", navigation_id: "gr-one", name: "demo",
    });
  });

  it("rejects an invalid operation descriptor while legacy events remain optional", async () => {
    const event = {
      schema: "rainskills.operation.v1", event_id: "event-invalid",
      event_type: "operation_started", occurred_at: "2026-08-19T01:00:00.000Z",
      operation: {
        operation_id: "op-1", enterprise_id: "e1", user_id: "u1", deploy_client: "codex",
        tool_name: "rainbond_operate_app", operation_class: "write", risk: "medium",
        scope: "component", arguments_digest: "a".repeat(64), target_context: {}, input_json: {},
        operation_descriptor: {
          schema: "rainskills.audit-operation.v1", effect: "write", action: "restart",
          resource_type: "component_runtime", scope: "component", target_mode: "everywhere",
          targets: [],
        },
        confirmation_type: "legacy_compat", status: "executing",
        started_at: "2026-08-19T01:00:00.000Z",
      }, skill: null,
    };
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      data: [{ cursor: 1, event }], meta: { next_cursor: 1, has_more: false },
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    const client = new RainSkillsAuditClient({
      consoleBaseUrl: "http://console", fetchImpl: fetchImpl as typeof fetch,
    });

    await expect(client.listEvents("e1", 0)).rejects.toThrow();
  });

  it("returns a snapshot only when its identity and content digest match the request", async () => {
    const content = "# Verified skill\n";
    const digest = createHash("sha256").update(content).digest("hex");
    const response = (overrides: Record<string, unknown> = {}) =>
      new Response(JSON.stringify({
        data: {
          skill_id: "rainbond-app-assistant",
          profile: "cli",
          package_version: "1.0.0",
          source_revision: null,
          content_sha256: digest,
          bundle_sha256: null,
          provenance: "client_manifest_verified",
          content,
          ...overrides,
        },
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(response())
      .mockResolvedValueOnce(response({ skill_id: "other-skill" }))
      .mockResolvedValueOnce(response({ content: "tampered" }));
    const client = new RainSkillsAuditClient({
      consoleBaseUrl: "http://console",
      fetchImpl: fetchImpl as typeof fetch,
    });

    await expect(client.getSnapshot(
      "e1", "rainbond-app-assistant", "cli", digest
    )).resolves.toMatchObject({ content, content_sha256: digest });
    await expect(client.getSnapshot(
      "e1", "rainbond-app-assistant", "cli", digest
    )).resolves.toBeNull();
    await expect(client.getSnapshot(
      "e1", "rainbond-app-assistant", "cli", digest
    )).resolves.toBeNull();
  });
});
