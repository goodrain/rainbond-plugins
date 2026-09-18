// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { createCopilotController } from "../../../src/server/controllers/copilot-controller";
import type { RequestActor } from "../../../src/shared/types";

async function waitForTerminalEvents(
  controller: ReturnType<typeof createCopilotController>,
  actor: RequestActor,
  sessionId: string,
  runId: string
) {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const stream = await controller.streamRunEvents({
      actor,
      params: { sessionId, runId },
      query: { after_sequence: "0" },
    });
    if (stream.events.some((event) =>
      event.type === "run.status" && event.data.status === "done"
    )) {
      return stream.events;
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return [];
}

describe("Feishu group message run", () => {
  it("continues from the synthetic group session through workflow routing to assistant text", async () => {
    const llmClient = {
      chat: vi.fn(async () => ({
        content: "群聊回复正常",
        finish_reason: "stop",
      })),
    };
    const controller = createCopilotController({ llmClient });
    const actor: RequestActor = {
      tenantId: "shared",
      userId: "7",
      username: "employee",
      enterpriseId: "eid",
      sourceSystem: "feishu",
      authMode: "internal",
      roles: [],
      groupDelegation: {
        groupPolicyId: "policy-1",
        memberGrantId: "grant-7",
        delegatedByUserId: "1",
        policyRevision: 2,
      },
    };
    const scope = {
      channel: "feishu" as const,
      conversationKey: "cli:tenant:group-chat",
    };
    const session = await controller.createSession({
      actor,
      body: { context: { enterprise_id: "eid" } },
      scope,
    });
    const run = await controller.createMessageRun({
      actor,
      params: { sessionId: session.data.session_id },
      body: {
        message: "你好",
        stream: true,
        context: { enterprise_id: "eid" },
      },
      scope,
      internalRunId: `run_fs_${"a".repeat(48)}`,
    });

    const events = await waitForTerminalEvents(
      controller,
      actor,
      session.data.session_id,
      run.data.run_id
    );

    expect(llmClient.chat).toHaveBeenCalled();
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: "chat.message",
        data: expect.objectContaining({ content: "群聊回复正常" }),
      }),
      expect.objectContaining({
        type: "run.status",
        data: expect.objectContaining({ status: "done" }),
      }),
    ]));
  });
});
