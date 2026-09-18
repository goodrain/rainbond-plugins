// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createCopilotController } from "../../../src/server/controllers/copilot-controller";
import {
  WEB_SESSION_SCOPE,
  createInMemorySessionStore,
  type SessionChannel,
  type SessionStore,
} from "../../../src/server/stores/session-store";

const baseActor = {
  tenantId: "t_1",
  userId: "u_1",
  username: "alice",
  sourceSystem: "ops-console",
  roles: [] as string[],
};

async function seedSession(
  store: SessionStore,
  overrides: {
    sessionId: string;
    tenantId: string;
    userId: string;
    createdAt?: string;
    updatedAt?: string;
    priorTurnMessages?: any[];
    channel?: SessionChannel;
    conversationKey?: string;
  }
) {
  const now = new Date().toISOString();
  await store.create({
    sessionId: overrides.sessionId,
    tenantId: overrides.tenantId,
    userId: overrides.userId,
    channel: overrides.channel ?? WEB_SESSION_SCOPE.channel,
    conversationKey:
      overrides.conversationKey ?? WEB_SESSION_SCOPE.conversationKey,
    sourceSystem: "ops-console",
    status: "active",
    createdAt: overrides.createdAt ?? now,
    updatedAt: overrides.updatedAt ?? now,
    priorTurnMessages: overrides.priorTurnMessages,
  });
}

describe("copilot controller — session history", () => {
  describe("listSessions", () => {
    it("returns sessions for actor's tenantId+userId only", async () => {
      const sessionStore = createInMemorySessionStore();
      const controller = createCopilotController({
        llmClient: null,
        sessionStore,
      });

      await seedSession(sessionStore, {
        sessionId: "cs_a",
        tenantId: "t_1",
        userId: "u_1",
      });
      await seedSession(sessionStore, {
        sessionId: "cs_feishu",
        tenantId: "t_1",
        userId: "u_1",
        channel: "feishu",
        conversationKey: "app:tenant:chat-1",
      });
      await seedSession(sessionStore, {
        sessionId: "cs_c",
        tenantId: "t_1",
        userId: "u_other",
      });

      const result = await controller.listSessions({ actor: baseActor });
      const ids = result.data.map((s: any) => s.session_id).sort();
      expect(ids).toEqual(["cs_a"]);
    });

    it("includes derived title from priorTurnMessages", async () => {
      const sessionStore = createInMemorySessionStore();
      const controller = createCopilotController({
        llmClient: null,
        sessionStore,
      });

      await seedSession(sessionStore, {
        sessionId: "cs_titled",
        tenantId: "t_1",
        userId: "u_1",
        priorTurnMessages: [
          { role: "user", content: "帮我部署一个 nginx" },
        ],
      });
      const result = await controller.listSessions({ actor: baseActor });
      const titled = result.data.find(
        (s: any) => s.session_id === "cs_titled"
      );
      expect(titled?.title).toBe("帮我部署一个 nginx");
    });

    it("honors limit and offset query strings", async () => {
      const sessionStore = createInMemorySessionStore();
      const controller = createCopilotController({
        llmClient: null,
        sessionStore,
      });

      await seedSession(sessionStore, {
        sessionId: "cs_web",
        tenantId: "t_1",
        userId: "u_1",
      });

      const limited = await controller.listSessions({
        actor: baseActor,
        query: { limit: "2" },
      });
      expect(limited.data).toHaveLength(1);

      const offsetted = await controller.listSessions({
        actor: baseActor,
        query: { limit: "2", offset: "1" },
      });
      expect(offsetted.data).toEqual([]);
    });
  });

  describe("deleteSession", () => {
    it("removes a matching session and excludes it from subsequent listing", async () => {
      const sessionStore = createInMemorySessionStore();
      const controller = createCopilotController({
        llmClient: null,
        sessionStore,
      });

      await seedSession(sessionStore, {
        sessionId: "cs_keep",
        tenantId: "t_1",
        userId: "u_1",
        channel: "feishu",
        conversationKey: "app:tenant:chat-keep",
      });
      await seedSession(sessionStore, {
        sessionId: "cs_drop",
        tenantId: "t_1",
        userId: "u_1",
      });

      const res: any = await controller.deleteSession({
        actor: baseActor,
        params: { sessionId: "cs_drop" },
      });
      // P0-3 step 2: soft-delete returns 202 with cleared_at + ack.
      expect(res.status).toBe(202);
      expect(res.body.ack).toBe(true);
      expect(typeof res.body.cleared_at).toBe("string");

      const list = await controller.listSessions({ actor: baseActor });
      expect(list.data).toEqual([]);
    });

    it("returns 204 idempotently when session is missing or already cleared", async () => {
      const sessionStore = createInMemorySessionStore();
      const controller = createCopilotController({
        llmClient: null,
        sessionStore,
      });
      const res: any = await controller.deleteSession({
        actor: baseActor,
        params: { sessionId: "cs_missing" },
      });
      expect(res.status).toBe(204);
    });

    it("throws not_found when session belongs to another user", async () => {
      const sessionStore = createInMemorySessionStore();
      const controller = createCopilotController({
        llmClient: null,
        sessionStore,
      });

      await seedSession(sessionStore, {
        sessionId: "cs_other",
        tenantId: "t_1",
        userId: "u_other",
      });

      await expect(
        controller.deleteSession({
          actor: baseActor,
          params: { sessionId: "cs_other" },
        })
      ).rejects.toMatchObject({
        message: "Session not found",
        code: "not_found",
      });
    });

    it("does not allow the Web endpoint to delete a Feishu session", async () => {
      const sessionStore = createInMemorySessionStore();
      const controller = createCopilotController({
        llmClient: null,
        sessionStore,
      });
      await seedSession(sessionStore, {
        sessionId: "cs_feishu",
        tenantId: "t_1",
        userId: "u_1",
        channel: "feishu",
        conversationKey: "app:tenant:chat-delete",
      });

      await expect(
        controller.deleteSession({
          actor: baseActor,
          params: { sessionId: "cs_feishu" },
        })
      ).rejects.toMatchObject({ message: "Session not found" });
      await expect(
        sessionStore.getByUserScope("t_1", "u_1", {
          channel: "feishu",
          conversationKey: "app:tenant:chat-delete",
        })
      ).resolves.toMatchObject({ sessionId: "cs_feishu" });
    });

    it("allows the internal clear path to delete only the matching Feishu scope", async () => {
      const sessionStore = createInMemorySessionStore();
      const controller = createCopilotController({ llmClient: null, sessionStore });
      await seedSession(sessionStore, {
        sessionId: "cs_feishu_clear",
        tenantId: "t_1",
        userId: "u_1",
        channel: "feishu",
        conversationKey: "app:tenant:chat-clear",
      });

      await expect(
        controller.clearSession({
          actor: baseActor,
          params: { sessionId: "cs_feishu_clear" },
          scope: { channel: "feishu", conversationKey: "app:tenant:other-chat" },
        })
      ).rejects.toMatchObject({ message: "Session not found" });

      const result = await controller.clearSession({
        actor: baseActor,
        params: { sessionId: "cs_feishu_clear" },
        scope: { channel: "feishu", conversationKey: "app:tenant:chat-clear" },
      });
      expect(result.status).toBe(202);
      await expect(
        sessionStore.getByUserScope("t_1", "u_1", {
          channel: "feishu",
          conversationKey: "app:tenant:chat-clear",
        })
      ).resolves.toBeNull();
    });

    it("allows the delegated administrator to clear a synthetic group session", async () => {
      const sessionStore = createInMemorySessionStore();
      const controller = createCopilotController({ llmClient: null, sessionStore });
      const groupActor = {
        ...baseActor,
        authMode: "internal" as const,
        sourceSystem: "feishu",
        groupDelegation: {
          groupPolicyId: "policy-1",
          memberGrantId: "admin-policy-1",
          delegatedByUserId: "u_1",
          policyRevision: 2,
        },
      };
      const session = await controller.createSession({
        actor: groupActor,
        body: { context: {} },
        scope: { channel: "feishu", conversationKey: "app:tenant:group-chat" },
      });

      const result = await controller.clearSession({
        actor: groupActor,
        params: { sessionId: session.data.session_id },
        scope: { channel: "feishu", conversationKey: "app:tenant:group-chat" },
      });

      expect(result.status).toBe(202);
    });
  });

  it("does not allow the Web endpoint to read a Feishu session", async () => {
    const sessionStore = createInMemorySessionStore();
    const controller = createCopilotController({ llmClient: null, sessionStore });
    await seedSession(sessionStore, {
      sessionId: "cs_feishu_read",
      tenantId: "t_1",
      userId: "u_1",
      channel: "feishu",
      conversationKey: "app:tenant:chat-read",
    });

    await expect(
      controller.getSession({
        actor: baseActor,
        params: { sessionId: "cs_feishu_read" },
      })
    ).rejects.toMatchObject({ message: "Session not found" });
  });
});
