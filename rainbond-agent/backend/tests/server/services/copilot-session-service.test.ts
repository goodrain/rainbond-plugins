// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { CopilotSessionService } from "../../../src/server/services/copilot-session-service";
import {
  SessionUniqueConstraintViolation,
  WEB_SESSION_SCOPE,
  createInMemorySessionStore,
  createSessionRecord,
  type SessionRecord,
  type SessionStore,
} from "../../../src/server/stores/session-store";

describe("CopilotSessionService", () => {
  it("does not turn the shared Feishu persistence tenant into a team default", async () => {
    const sessionStore = createInMemorySessionStore();
    const service = new CopilotSessionService(sessionStore);

    const session = await service.createSession({
      actor: {
        tenantId: "shared",
        userId: "u_1",
        username: "alice",
        enterpriseId: "enterprise-1",
        sourceSystem: "feishu",
        roles: ["enterprise_admin"],
        authMode: "internal",
      },
      context: { enterprise_id: "enterprise-1" },
      scope: { channel: "feishu", conversationKey: "cli:tenant:chat" },
    });

    expect(session.teamName).toBeUndefined();
    expect(session.context).toEqual({ enterprise_id: "enterprise-1" });
  });

  it("removes legacy team scope when an existing Feishu session is refreshed", async () => {
    const sessionStore = createInMemorySessionStore();
    const service = new CopilotSessionService(sessionStore);
    await sessionStore.create(createSessionRecord({
      sessionId: "cs_feishu_legacy",
      tenantId: "shared",
      userId: "u_1",
      channel: "feishu",
      conversationKey: "cli:tenant:chat",
      username: "alice",
      sourceSystem: "feishu",
      authMode: "internal",
      teamName: "legacy-team",
      context: {
        enterprise_id: "enterprise-1",
        team_name: "legacy-team",
        region_name: "legacy-region",
      },
    }));

    const session = await service.updateSessionContext(
      "cs_feishu_legacy",
      { tenantId: "shared", userId: "u_1" },
      { enterprise_id: "enterprise-1" },
      { channel: "feishu", conversationKey: "cli:tenant:chat" }
    );

    expect(session.teamName).toBeUndefined();
    expect(session.context).toEqual({ enterprise_id: "enterprise-1" });
  });

  it("stores auth binding and UI context signature when creating a session", async () => {
    const sessionStore = createInMemorySessionStore();
    const service = new CopilotSessionService(sessionStore);

    const session = await service.createSession({
      actor: {
        tenantId: "team-a",
        userId: "u_1",
        username: "alice",
        sourceSystem: "rainbond-ui",
        roles: [],
        authMode: "user_jwt",
        tenantName: "team-a",
      },
      context: {
        teamName: "team-a",
        regionName: "region-a",
        appId: "app-a",
        componentId: "component-a",
      },
    });

    expect(session.userId).toBe("u_1");
    expect(session.username).toBe("alice");
    expect(session.authMode).toBe("user_jwt");
    expect(session.teamName).toBe("team-a");
    expect(session.contextSignature).toBe(
      "team-a|region-a|app-a|component-a|candidate"
    );
    expect(session.context).toMatchObject({
      teamName: "team-a",
      regionName: "region-a",
      appId: "app-a",
      componentId: "component-a",
    });
  });

  it("updates session context from snake_case payloads and refreshes the scope signature", async () => {
    const sessionStore = createInMemorySessionStore();
    const service = new CopilotSessionService(sessionStore);

    const session = await service.createSession({
      actor: {
        tenantId: "team-a",
        userId: "u_1",
        username: "alice",
        sourceSystem: "rainbond-ui",
        roles: [],
        authMode: "user_jwt",
        tenantName: "team-a",
      },
      context: {
        team_name: "team-a",
        region_name: "region-a",
      },
    });

    const updated = await service.updateSessionContext(
      session.sessionId,
      {
        tenantId: "team-a",
        userId: "u_1",
        tenantName: "team-a",
      },
      {
        enterprise_id: "eid-1",
        team_name: "team-a",
        region_name: "region-a",
        app_id: "134",
        component_id: "gr71871f",
      }
    );

    expect(updated.contextSignature).toBe("team-a|region-a|134|gr71871f|candidate");
    expect(updated.context).toMatchObject({
      enterprise_id: "eid-1",
      app_id: "134",
      component_id: "gr71871f",
    });
  });

  describe("updateSessionContext clears history on cross-component switch", () => {
    const baseActor = {
      tenantId: "team-a",
      userId: "u_1",
      username: "alice",
      sourceSystem: "rainbond-ui" as const,
      roles: [],
      authMode: "user_jwt" as const,
      tenantName: "team-a",
    };

    const componentAContext = {
      team_name: "team-a",
      region_name: "region-a",
      app_id: "app-1",
      component_id: "comp-A",
    };

    async function seedSessionWithHistory(componentId: string) {
      const sessionStore = createInMemorySessionStore();
      const service = new CopilotSessionService(sessionStore);
      const session = await service.createSession({
        actor: baseActor,
        context: {
          team_name: "team-a",
          region_name: "region-a",
          app_id: "app-1",
          component_id: componentId,
        },
      });
      const seeded = await sessionStore.getById(session.sessionId, "team-a");
      if (!seeded) throw new Error("missing seeded session");
      await sessionStore.update({
        ...seeded,
        priorTurnMessages: [
          { role: "user" as const, content: "排查组件 A 的构建失败" },
          { role: "assistant" as const, content: "service_id=svc-A 来自 comp-A" },
        ],
        priorTurnMessagesRaw: "[]",
        priorTurnChars: 42,
        priorTurnTokenEstimate: 12,
        compactionState: "summarized",
        compactionCount: 1,
        pendingWorkflowAction: {
          toolName: "rainbond_update_component_build_source",
          arguments: { service_id: "svc-A" },
          requiresApproval: true,
        } as never,
      });
      return { sessionStore, service, sessionId: session.sessionId };
    }

    it("clears priorTurnMessages when user navigates from comp-A to comp-B within the same app", async () => {
      const { service, sessionId, sessionStore } = await seedSessionWithHistory(
        "comp-A"
      );

      const updated = await service.updateSessionContext(
        sessionId,
        {
          tenantId: "team-a",
          userId: "u_1",
          tenantName: "team-a",
        },
        { ...componentAContext, component_id: "comp-B" }
      );

      expect(updated.priorTurnMessages).toBeUndefined();
      expect(updated.priorTurnChars).toBe(0);
      expect(updated.pendingWorkflowAction).toBeUndefined();
      expect(updated.compactionState).toBe("none");
      expect(updated.compactionCount).toBe(0);

      const persisted = await sessionStore.getById(sessionId, "team-a");
      expect(persisted?.priorTurnMessages).toBeUndefined();
    });

    it("preserves priorTurnMessages when navigating from comp-A to no-component (overview/check page)", async () => {
      const { service, sessionId } = await seedSessionWithHistory("comp-A");

      const updated = await service.updateSessionContext(
        sessionId,
        {
          tenantId: "team-a",
          userId: "u_1",
          tenantName: "team-a",
        },
        {
          team_name: "team-a",
          region_name: "region-a",
          app_id: "app-1",
        }
      );

      expect(updated.priorTurnMessages).toBeDefined();
      expect(updated.priorTurnMessages?.length).toBe(2);
      expect(updated.pendingWorkflowAction).toBeDefined();
    });

    it("preserves priorTurnMessages when comp-A re-arrives identical", async () => {
      const { service, sessionId } = await seedSessionWithHistory("comp-A");

      const updated = await service.updateSessionContext(
        sessionId,
        {
          tenantId: "team-a",
          userId: "u_1",
          tenantName: "team-a",
        },
        componentAContext
      );

      expect(updated.priorTurnMessages?.length).toBe(2);
      expect(updated.pendingWorkflowAction).toBeDefined();
    });
  });

  describe("createSession is idempotent per (tenant, user)", () => {
    const baseActor = {
      tenantId: "t-multi-tab",
      userId: "u-1",
      username: "alice",
      sourceSystem: "rainbond-ui",
      roles: [],
      authMode: "user_jwt" as const,
      tenantName: "t-multi-tab",
    };

    it("returns the existing active session when one already exists for the user (multi-tab convergence)", async () => {
      const sessionStore = createInMemorySessionStore();
      const service = new CopilotSessionService(sessionStore);

      const first = await service.createSession({ actor: baseActor });
      const second = await service.createSession({ actor: baseActor });

      expect(second.sessionId).toBe(first.sessionId);
    });

    it("creates a fresh session after the previous one was cleared", async () => {
      const sessionStore = createInMemorySessionStore();
      const service = new CopilotSessionService(sessionStore);

      const first = await service.createSession({ actor: baseActor });
      const cleared = await sessionStore.markCleared(
        first.sessionId,
        baseActor.tenantId
      );
      expect(cleared).toBe(true);

      const second = await service.createSession({ actor: baseActor });
      expect(second.sessionId).not.toBe(first.sessionId);
    });

    it("returns different sessions for different users in the same tenant", async () => {
      const sessionStore = createInMemorySessionStore();
      const service = new CopilotSessionService(sessionStore);

      const sessionA = await service.createSession({ actor: baseActor });
      const sessionB = await service.createSession({
        actor: { ...baseActor, userId: "u-2", username: "bob" },
      });

      expect(sessionA.sessionId).not.toBe(sessionB.sessionId);
    });

    it("keeps web and Feishu singleton sessions separate", async () => {
      const sessionStore = createInMemorySessionStore();
      const service = new CopilotSessionService(sessionStore);
      const feishuScope = {
        channel: "feishu" as const,
        conversationKey: "app:tenant:chat-1",
      };

      const web = await service.createSession({ actor: baseActor });
      const feishu = await service.createSession({
        actor: baseActor,
        scope: feishuScope,
      });

      expect(feishu.sessionId).not.toBe(web.sessionId);
      expect(feishu.channel).toBe("feishu");
      expect(feishu.conversationKey).toBe(feishuScope.conversationKey);
      await expect(
        service.createSession({ actor: baseActor })
      ).resolves.toMatchObject({ sessionId: web.sessionId });
      await expect(
        service.createSession({ actor: baseActor, scope: feishuScope })
      ).resolves.toMatchObject({ sessionId: feishu.sessionId });
    });

    it("rejects reads from a different session scope", async () => {
      const sessionStore = createInMemorySessionStore();
      const service = new CopilotSessionService(sessionStore);
      const feishu = await service.createSession({
        actor: baseActor,
        scope: {
          channel: "feishu",
          conversationKey: "app:tenant:chat-2",
        },
      });

      await expect(
        service.getSession(feishu.sessionId, baseActor)
      ).rejects.toMatchObject({ message: "Session not found" });
      await expect(
        service.getSession(feishu.sessionId, baseActor, {
          channel: "feishu",
          conversationKey: "app:tenant:chat-2",
        })
      ).resolves.toMatchObject({ sessionId: feishu.sessionId });
    });

    it("does not reclaim a tombstone from another scope", async () => {
      const sessionStore = createInMemorySessionStore();
      const service = new CopilotSessionService(sessionStore);
      const web = await service.createSession({ actor: baseActor });
      await sessionStore.markCleared(web.sessionId, baseActor.tenantId);

      const feishu = await service.createSession({
        actor: baseActor,
        scope: {
          channel: "feishu",
          conversationKey: "app:tenant:chat-3",
        },
      });

      expect(feishu.channel).toBe("feishu");
      await expect(
        sessionStore.findClearedByUserScope(
          baseActor.tenantId,
          baseActor.userId,
          WEB_SESSION_SCOPE
        )
      ).resolves.toMatchObject([{ sessionId: web.sessionId }]);
    });

    it("returns the exact concurrently-created session after a duplicate", async () => {
      const sessionStore = createInMemorySessionStore();
      const service = new CopilotSessionService(sessionStore);
      const realCreate = sessionStore.create.bind(sessionStore);
      const realGetByUserScope = sessionStore.getByUserScope.bind(sessionStore);

      vi.spyOn(sessionStore, "getByUserScope")
        .mockResolvedValueOnce(null)
        .mockImplementation(realGetByUserScope);
      vi.spyOn(sessionStore, "create").mockImplementationOnce(
        async (candidate) => {
          await realCreate(
            createSessionRecord({
              ...candidate,
              sessionId: "cs_concurrent_winner",
            })
          );
          throw new SessionUniqueConstraintViolation(
            candidate.tenantId,
            candidate.userId,
            candidate
          );
        }
      );

      await expect(
        service.createSession({ actor: baseActor })
      ).resolves.toMatchObject({ sessionId: "cs_concurrent_winner" });
    });
  });

  describe("createSession recovers from a stale soft-cleared placeholder", () => {
    // Reproduces the MySQL bug: `copilot_session.uk_tenant_user` includes
    // soft-cleared rows. After DELETE /sessions/:id sets cleared_at, the
    // row still occupies the (tenant_id, user_id) unique slot. The async
    // hard-delete worker hasn't completed (or failed silently), so the
    // next createSession call sees listByUser=[] (cleared rows filtered)
    // and tries INSERT — which fails with ER_DUP_ENTRY → 500. The
    // service must hard-delete the placeholder and retry.

    const baseActor = {
      tenantId: "shared",
      userId: "5",
      username: "user-5",
      sourceSystem: "rainbond-ui",
      roles: [],
      authMode: "user_jwt" as const,
      tenantName: "shared",
    };

    function makeStaleClearedRow(): SessionRecord {
      return createSessionRecord({
        sessionId: "cs_stale",
        tenantId: baseActor.tenantId,
        userId: baseActor.userId,
        sourceSystem: baseActor.sourceSystem,
        clearedAt: new Date(Date.now() - 5_000).toISOString(),
      });
    }

    function makeMysqlLikeStore(
      stale: SessionRecord
    ): SessionStore & {
      createCalls: SessionRecord[];
      hardDeleteCalls: Array<{ sessionId: string; tenantId: string }>;
    } {
      // Simulates MySQL: a single row occupies the (tenant, user) slot
      // regardless of cleared_at. `listByUser` hides cleared rows
      // (matches MysqlSessionStore.listByUser). `create` throws on
      // collision (matches the ER_DUP_ENTRY translation in
      // MysqlSessionStore.create). `findClearedByUser` and `hardDelete`
      // are how the service is expected to reclaim the slot.
      let placeholder: SessionRecord | null = stale;
      let active: SessionRecord | null = null;
      const createCalls: SessionRecord[] = [];
      const hardDeleteCalls: Array<{
        sessionId: string;
        tenantId: string;
      }> = [];

      const matchesSlot = (row: SessionRecord | null) =>
        row !== null &&
        row.tenantId === baseActor.tenantId &&
        row.userId === baseActor.userId;

      const store: SessionStore = {
        async create(session) {
          createCalls.push(session);
          const occupied = matchesSlot(placeholder) || matchesSlot(active);
          if (occupied) {
            throw new SessionUniqueConstraintViolation(
              session.tenantId,
              session.userId
            );
          }
          active = session;
        },
        async getById(sessionId, tenantId) {
          if (
            active &&
            active.sessionId === sessionId &&
            active.tenantId === tenantId
          ) {
            return active;
          }
          return null;
        },
        async getByUserScope(tenantId, userId, scope) {
          if (
            active &&
            active.tenantId === tenantId &&
            active.userId === userId &&
            active.channel === scope.channel &&
            active.conversationKey === scope.conversationKey
          ) {
            return active;
          }
          return null;
        },
        async update(session) {
          if (
            active &&
            active.sessionId === session.sessionId &&
            active.tenantId === session.tenantId
          ) {
            active = session;
          }
        },
        async updateWithVersion() {
          return false;
        },
        async listByUser(tenantId, userId) {
          if (
            active &&
            active.tenantId === tenantId &&
            active.userId === userId
          ) {
            return [active];
          }
          return [];
        },
        async delete() {
          return false;
        },
        async markCleared() {
          return false;
        },
        async hardDelete(sessionId, tenantId) {
          hardDeleteCalls.push({ sessionId, tenantId });
          if (
            placeholder &&
            placeholder.sessionId === sessionId &&
            placeholder.tenantId === tenantId
          ) {
            placeholder = null;
            return true;
          }
          if (
            active &&
            active.sessionId === sessionId &&
            active.tenantId === tenantId
          ) {
            active = null;
            return true;
          }
          return false;
        },
        async findClearedByUser(tenantId, userId) {
          if (
            placeholder &&
            placeholder.tenantId === tenantId &&
            placeholder.userId === userId
          ) {
            return [placeholder];
          }
          return [];
        },
        async findClearedByUserScope(tenantId, userId, scope) {
          if (
            placeholder &&
            placeholder.tenantId === tenantId &&
            placeholder.userId === userId &&
            placeholder.channel === scope.channel &&
            placeholder.conversationKey === scope.conversationKey
          ) {
            return [placeholder];
          }
          return [];
        },
        async findStaleCleared() {
          return placeholder ? [placeholder] : [];
        },
        async findIdle() {
          return [];
        },
      };
      return Object.assign(store, { createCalls, hardDeleteCalls });
    }

    it("hard-deletes the soft-cleared placeholder row and retries create once", async () => {
      const stale = makeStaleClearedRow();
      const store = makeMysqlLikeStore(stale);
      const service = new CopilotSessionService(store);

      const session = await service.createSession({ actor: baseActor });

      expect(session.sessionId).not.toBe(stale.sessionId);
      expect(session.tenantId).toBe(baseActor.tenantId);
      expect(session.userId).toBe(baseActor.userId);

      expect(store.hardDeleteCalls).toEqual([
        { sessionId: stale.sessionId, tenantId: stale.tenantId },
      ]);
      // First create races into the unique slot and throws; second
      // succeeds after the placeholder is reclaimed. We must not retry
      // more than once.
      expect(store.createCalls).toHaveLength(2);
    });

    it("re-throws when the unique violation persists after one cleanup attempt", async () => {
      const stale = makeStaleClearedRow();
      const store = makeMysqlLikeStore(stale);
      // Force hardDelete to be a no-op so the retry still collides.
      store.hardDelete = vi.fn(async () => false);
      const service = new CopilotSessionService(store);

      await expect(
        service.createSession({ actor: baseActor })
      ).rejects.toBeInstanceOf(SessionUniqueConstraintViolation);
      expect(store.createCalls).toHaveLength(2);
    });
  });
});
