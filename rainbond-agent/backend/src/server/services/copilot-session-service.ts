import type { RequestActor } from "../../shared/types.js";
import { createHash } from "node:crypto";
import { NotFoundError } from "../errors.js";
import { createServerId } from "../utils/id.js";
import {
  buildAppScopeSignature,
  buildExecutionScopeCandidate,
  buildScopeSignature,
} from "../workflows/context-resolver.js";
import {
  SessionUniqueConstraintViolation,
  WEB_SESSION_SCOPE,
  applyMessageUpdate,
  createSessionRecord,
  normalizeSessionScope,
  type SessionRecord,
  type SessionScope,
  type SessionStore,
} from "../stores/session-store.js";

export interface CreateSessionInput {
  actor: RequestActor;
  scope?: SessionScope;
  context?: Record<string, unknown>;
}

type SessionOwnerActor = Pick<RequestActor, "userId" | "groupDelegation">;

export function sessionUserIdForActor(actor: SessionOwnerActor): string {
  const policyId = actor.groupDelegation?.groupPolicyId;
  if (!policyId) return actor.userId;
  return `fg_${createHash("sha256").update(policyId, "utf8").digest("hex").slice(0, 48)}`;
}

export function isSessionOwnedByActor(
  session: Pick<SessionRecord, "userId">,
  actor: SessionOwnerActor
): boolean {
  return session.userId === sessionUserIdForActor(actor);
}

export class CopilotSessionService {
  constructor(private readonly sessionStore: SessionStore) {}

  async createSession(input: CreateSessionInput): Promise<SessionRecord> {
    const scope = normalizeSessionScope(input.scope);
    const sessionUserId = sessionUserIdForActor(input.actor);
    // Multi-tab coordination: enforce single active session per
    // trusted (tenantId, userId, channel, conversationKey) scope. Web tabs
    // still converge on web/default while each Feishu chat remains isolated.
    const existing = await this.sessionStore.getByUserScope(
      input.actor.tenantId,
      sessionUserId,
      scope
    );
    if (existing) {
      // Fix E (Strategy 2): defensive scrub when the inbound context
      // doesn't match the existing session's scope. Multi-tab reuse
      // requires the same sessionId (preserves 409-conflict check), but
      // we MUST NOT replay another scope's priorTurnMessages into the
      // LLM — that's how stale service_id / git_url / app context from
      // the previous app or component leaks into the new turn. The
      // updateSessionContext path also clears this (P0a), but a fresh
      // createSession call after a failed DELETE can land here before
      // any updateSessionContext fires, so we re-check at the create
      // boundary as belt-and-suspenders. sessionId is preserved.
      const inbound = input.context && Object.keys(input.context).length > 0
        ? input.context
        : null;
      if (inbound) {
        const candidateScope = buildExecutionScopeCandidate({
          uiContext: inbound as Record<string, unknown>,
        });
        // Use the coarse app-scope signature for the cleanup decision.
        // Otherwise navigating within the same app (overview -> create
        // page -> check page -> component logs) flips componentId on
        // every step and wipes the user's earlier messages — they then
        // see the LLM "forget" the original URL or which subdirectories
        // were already tried. Cleanup should only fire when the user
        // actually moves to a different app / team / region.
        const inboundAppScope = buildAppScopeSignature(candidateScope);
        const existingScope = existing.context
          ? buildAppScopeSignature(
              buildExecutionScopeCandidate({
                uiContext: existing.context as Record<string, unknown>,
              })
            )
          : "";
        // Mirror the conservative rule from updateSessionContext: only
        // treat this as a scope change when both sides have a real
        // app id present. The frontend's check-page route omits app_id
        // and would otherwise wipe priorTurnMessages on every
        // navigation step inside the same conversation.
        const hasAppSegment = (scope: string) => {
          const parts = scope.split("|");
          return parts.length >= 3 && parts[2] !== "";
        };
        if (
          hasAppSegment(existingScope) &&
          hasAppSegment(inboundAppScope) &&
          inboundAppScope !== existingScope
        ) {
          const scrubbed = applyMessageUpdate(existing, [], {
            priorTurnMessagesRaw: null,
            priorTurnTokenEstimate: null,
            compactionState: "none",
            compactionCount: 0,
            pendingLlmContinuation: undefined,
            pendingWorkflowAction: undefined,
          });
          scrubbed.pendingWorkflowContinuation = undefined;
          scrubbed.verifiedScope = undefined;
          scrubbed.lastVerifiedScopeSignature = undefined;
          // Note: NOT overwriting context / contextSignature here.
          // updateSessionContext is the authoritative path for scope
          // change and runs immediately after this returns. Touching
          // those fields here would double-clear and risk fighting
          // updateSessionContext over the canonical signature.
          scrubbed.updatedAt = new Date().toISOString();
          await this.sessionStore.update(scrubbed);
          return scrubbed;
        }
      }
      return existing;
    }

    const candidateScope = buildExecutionScopeCandidate({
      uiContext: input.context as Record<string, unknown>,
    });

    const session = createSessionRecord({
      sessionId: createServerId("cs"),
      tenantId: input.actor.tenantId,
      userId: sessionUserId,
      ...scope,
      username: input.actor.username,
      sourceSystem: input.actor.sourceSystem,
      authMode: input.actor.authMode,
      teamName: defaultActorTeamName(input.actor),
      context: input.context,
      contextSignature: buildScopeSignature(candidateScope),
    });

    try {
      await this.sessionStore.create(session);
    } catch (err) {
      // The scoped unique index does not exclude rows
      // with `cleared_at IS NOT NULL`, so a soft-deleted tombstone
      // keeps blocking new INSERTs until `performAsyncHardDelete`
      // finishes. If the worker is still waiting for an in-flight run,
      // crashed, or recovery-cron hasn't swept yet, listByUser sees no
      // active session but create still races into ER_DUP_ENTRY. A duplicate
      // may also be a concurrent successful create, so first converge on the
      // exact active row. Reclaim and retry only exact-scope tombstones.
      if (!(err instanceof SessionUniqueConstraintViolation)) throw err;
      const concurrent = await this.sessionStore.getByUserScope(
        input.actor.tenantId,
        sessionUserId,
        scope
      );
      if (concurrent) return concurrent;
      const stale = await this.sessionStore.findClearedByUserScope(
        input.actor.tenantId,
        sessionUserId,
        scope
      );
      if (stale.length === 0) throw err;
      for (const row of stale) {
        await this.sessionStore.hardDelete(row.sessionId, row.tenantId);
      }
      try {
        await this.sessionStore.create(session);
      } catch (retryError) {
        if (retryError instanceof SessionUniqueConstraintViolation) {
          const winner = await this.sessionStore.getByUserScope(
            input.actor.tenantId,
            sessionUserId,
            scope
          );
          if (winner) return winner;
        }
        throw retryError;
      }
    }
    return session;
  }

  async getSession(
    sessionId: string,
    actor: Pick<RequestActor, "tenantId" | "userId" | "groupDelegation">,
    expectedScope: SessionScope = WEB_SESSION_SCOPE
  ): Promise<SessionRecord> {
    const session = await this.sessionStore.getById(sessionId, actor.tenantId);
    const scope = normalizeSessionScope(expectedScope);

    if (
      !session ||
      !isSessionOwnedByActor(session, actor) ||
      session.channel !== scope.channel ||
      session.conversationKey !== scope.conversationKey
    ) {
      throw new NotFoundError("Session not found");
    }

    return session;
  }

  async updateSessionContext(
    sessionId: string,
    actor: Pick<RequestActor, "tenantId" | "userId" | "tenantName" | "groupDelegation">,
    context?: Record<string, unknown>,
    expectedScope: SessionScope = WEB_SESSION_SCOPE
  ): Promise<SessionRecord> {
    const session = await this.getSession(sessionId, actor, expectedScope);

    if (!context || Object.keys(context).length === 0) {
      return session;
    }

    const candidateScope = buildExecutionScopeCandidate({
      uiContext: context as Record<string, unknown>,
    });
    const previousScope = session.context
      ? buildExecutionScopeCandidate({
          uiContext: session.context as Record<string, unknown>,
        })
      : null;
    const nextContextSignature = buildScopeSignature(candidateScope);
    // The fine-grained signature is still stored on the session so
    // verifiedScope / lastVerifiedScopeSignature comparisons can tell
    // when a component selection actually moved. But the cleanup
    // trigger (which clears priorTurnMessages + pending state) uses the
    // coarse app-scope signature, so navigation inside the same app
    // doesn't wipe the conversation history. See buildAppScopeSignature
    // for the rationale.
    const nextAppScope = buildAppScopeSignature(candidateScope);
    const previousAppScope = previousScope
      ? buildAppScopeSignature(previousScope)
      : "";
    // Both sides must contain a non-empty app id (third "|"-segment)
    // before we treat a difference as a real scope change. The
    // frontend strips app_id from `context` when the user navigates to
    // routes like /create/create-check/<grxxx> where the URL doesn't
    // carry the parent app — that arrives here as
    // "tynwrm27|rainbond|", which lexically differs from
    // "tynwrm27|rainbond|3051" but represents the same conversation.
    // Wiping priorTurnMessages on this transition is what previously
    // erased the user's original git URL and turn history.
    const hasAppSegment = (scope: string) => {
      const parts = scope.split("|");
      return parts.length >= 3 && parts[2] !== "";
    };
    const appScopeChanged =
      hasAppSegment(previousAppScope) &&
      hasAppSegment(nextAppScope) &&
      nextAppScope !== previousAppScope;
    // In-app component switch: history holds component-A's service_id /
    // build-source diagnostics, and the [Follow-up turn] reminder in
    // session-context-prompt.ts will tell the LLM to reuse them. If
    // the user navigates to a *different* fully-identified component
    // inside the same app, those tool results are no longer applicable
    // and replaying them produces the "still troubleshooting comp-A
    // while user asks about comp-B" bug. BOTH sides must carry a
    // non-empty componentId — same-app navigation to overview / check
    // pages (no componentId) is intentionally preserved.
    const componentSwitched =
      !!previousScope?.componentId &&
      !!candidateScope.componentId &&
      previousScope.componentId !== candidateScope.componentId;
    const contextChanged = appScopeChanged || componentSwitched;

    const updatedSession: SessionRecord = {
      ...session,
      teamName:
        session.channel === "feishu"
          ? undefined
          : candidateScope.teamName ||
            actor.tenantName ||
            session.teamName ||
            session.tenantId,
      context,
      contextSignature: nextContextSignature,
      updatedAt: new Date().toISOString(),
      lastVerifiedScopeSignature: contextChanged
        ? undefined
        : session.lastVerifiedScopeSignature,
      verifiedScope: contextChanged ? undefined : session.verifiedScope,
      pendingWorkflowAction: contextChanged
        ? undefined
        : session.pendingWorkflowAction,
      pendingLlmContinuation: contextChanged
        ? undefined
        : session.pendingLlmContinuation,
      pendingWorkflowContinuation: contextChanged
        ? undefined
        : session.pendingWorkflowContinuation,
      // Clear priorTurnMessages when the scope changes so the next turn's
      // LLM does not re-ingest a previous app/component's tool results.
      // Without this, crossTurnContinuation would replay stale service_id
      // values from earlier components, and the LLM would try those wrong
      // ids before re-querying — see Iron Law 34 / priorTurnMessages
      // replay anti-pattern.
      priorTurnMessages: contextChanged ? undefined : session.priorTurnMessages,
      priorTurnMessagesRaw: contextChanged
        ? null
        : session.priorTurnMessagesRaw,
      priorTurnChars: contextChanged ? 0 : session.priorTurnChars,
      priorTurnTokenEstimate: contextChanged
        ? null
        : session.priorTurnTokenEstimate,
      compactionState: contextChanged ? "none" : session.compactionState,
      compactionCount: contextChanged ? 0 : session.compactionCount,
    };

    await this.sessionStore.update(updatedSession);
    return updatedSession;
  }
}

function defaultActorTeamName(actor: RequestActor): string | undefined {
  if (actor.authMode === "internal" && actor.sourceSystem === "feishu") {
    return actor.tenantName;
  }
  return actor.tenantName || actor.tenantId;
}
