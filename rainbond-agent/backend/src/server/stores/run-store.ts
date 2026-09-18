import { cloneChatMessages } from "./session-store.js";
import type { SerializedRunExecutionState } from "../runtime/run-execution-state.js";

export type RunRecordStatus =
  | "pending"
  | "running"
  | "waiting_approval"
  | "completed"
  | "failed"
  | "cancelled";

export interface RunRecord {
  runId: string;
  tenantId: string;
  sessionId: string;
  messageText: string;
  executionState?: SerializedRunExecutionState;
  status: RunRecordStatus;
  errorMessage?: string;
  startedAt: string;
  finishedAt?: string;
  // P0-3 step 1: persisted intent that user requested abort. The actual
  // status only flips to 'cancelled' after the executor reaches a
  // checkpoint and runs the truncation protocol. Defaults to false.
  cancelRequested?: boolean;
}

export interface CreateRunRecordInput {
  runId: string;
  tenantId: string;
  sessionId: string;
  messageText: string;
  executionState?: SerializedRunExecutionState;
  status?: RunRecordStatus;
  errorMessage?: string;
  startedAt?: string;
  finishedAt?: string;
  cancelRequested?: boolean;
}

export interface RunStore {
  create(run: RunRecord): Promise<void>;
  /** Atomically inserts a run and returns false when the tenant/run key exists. */
  createIfAbsent(run: RunRecord): Promise<boolean>;
  getById(runId: string, tenantId: string): Promise<RunRecord | null>;
  update(run: RunRecord): Promise<void>;
  listBySession(sessionId: string, tenantId: string): Promise<RunRecord[]>;
  /**
   * P0-3 step 1: persist abort intent.
   * MUST be implemented atomically by stores that support concurrent writes.
   * For the file/in-memory stores used today this is a simple field flip.
   */
  setCancelRequested(
    runId: string,
    tenantId: string,
    value: boolean
  ): Promise<boolean>;
  /**
   * Returns false when run does not exist or cancelRequested is unset.
   */
  getCancelRequested(runId: string, tenantId: string): Promise<boolean>;
  /**
   * P0-3 step 2: bulk-delete all runs for a session. Used by the async
   * hard-delete worker after the session has been soft-deleted and any
   * in-flight run has settled (or the 35s timeout expired). Idempotent.
   */
  deleteBySession(sessionId: string, tenantId: string): Promise<number>;
  /**
   * P0-3 step 6: scan for runs whose `cancelRequested=1` was set long ago
   * but whose status is still `running` or `waiting_approval` — i.e. the
   * executor crashed before reaching its checkpoint catch path. The
   * recovery cron flips them to `cancelled` after re-running the
   * truncation protocol on the session.
   */
  findStaleAbortRequested(options: {
    olderThanMs: number;
    statusIn: RunRecordStatus[];
  }): Promise<RunRecord[]>;
  /**
   * Z1 (post-B3): scan for runs that started long ago and whose status is
   * still in `statusIn` (typically `pending` / `running`). Used by the
   * recovery cron to detect zombies whose terminal `run.status` event was
   * persisted but whose RunRecord.status was never flipped (legacy bug).
   */
  findByStatusOlderThan(options: {
    olderThanMs: number;
    statusIn: RunRecordStatus[];
  }): Promise<RunRecord[]>;
}

export function cloneRunExecutionState(
  state?: SerializedRunExecutionState
): SerializedRunExecutionState | undefined {
  if (!state) {
    return undefined;
  }

  return {
    ...state,
    messages: cloneChatMessages(state.messages),
    pendingApprovals: state.pendingApprovals.map((approval) => ({
      ...approval,
      arguments: { ...approval.arguments },
      followUpActions: approval.followUpActions?.map((item) => ({
        ...item,
        arguments: { ...item.arguments },
      })),
    })),
    deferredAction: state.deferredAction
      ? {
          ...state.deferredAction,
          arguments: { ...state.deferredAction.arguments },
          resolutionTool: state.deferredAction.resolutionTool
            ? {
                ...state.deferredAction.resolutionTool,
                arguments: { ...state.deferredAction.resolutionTool.arguments },
              }
            : undefined,
        }
      : state.deferredAction,
    completedToolCallIds: [...state.completedToolCallIds],
    completedMutationTargets: state.completedMutationTargets?.map((target) => ({
      ...target,
    })),
  };
}

export function createRunRecord(input: CreateRunRecordInput): RunRecord {
  return {
    runId: input.runId,
    tenantId: input.tenantId,
    sessionId: input.sessionId,
    messageText: input.messageText,
    executionState: input.executionState,
    status: input.status ?? "pending",
    errorMessage: input.errorMessage,
    startedAt: input.startedAt ?? new Date().toISOString(),
    finishedAt: input.finishedAt,
    cancelRequested: input.cancelRequested ?? false,
  };
}

export class InMemoryRunStore implements RunStore {
  private runs = new Map<string, RunRecord>();

  async create(run: RunRecord): Promise<void> {
    this.runs.set(this.key(run.runId, run.tenantId), run);
  }

  async createIfAbsent(run: RunRecord): Promise<boolean> {
    const key = this.key(run.runId, run.tenantId);
    if (this.runs.has(key)) return false;
    this.runs.set(key, run);
    return true;
  }

  async getById(runId: string, tenantId: string): Promise<RunRecord | null> {
    return this.runs.get(this.key(runId, tenantId)) ?? null;
  }

  async update(run: RunRecord): Promise<void> {
    this.runs.set(this.key(run.runId, run.tenantId), run);
  }

  async listBySession(
    sessionId: string,
    tenantId: string
  ): Promise<RunRecord[]> {
    return Array.from(this.runs.values()).filter(
      (run) => run.sessionId === sessionId && run.tenantId === tenantId
    );
  }

  async setCancelRequested(
    runId: string,
    tenantId: string,
    value: boolean
  ): Promise<boolean> {
    const existing = this.runs.get(this.key(runId, tenantId));
    if (!existing) return false;
    this.runs.set(this.key(runId, tenantId), {
      ...existing,
      cancelRequested: value,
    });
    return true;
  }

  async getCancelRequested(
    runId: string,
    tenantId: string
  ): Promise<boolean> {
    const existing = this.runs.get(this.key(runId, tenantId));
    return existing?.cancelRequested === true;
  }

  async deleteBySession(
    sessionId: string,
    tenantId: string
  ): Promise<number> {
    let removed = 0;
    for (const [key, run] of this.runs.entries()) {
      if (run.sessionId === sessionId && run.tenantId === tenantId) {
        this.runs.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  async findStaleAbortRequested(options: {
    olderThanMs: number;
    statusIn: RunRecordStatus[];
  }): Promise<RunRecord[]> {
    const cutoff = Date.now() - options.olderThanMs;
    const statusSet = new Set<RunRecordStatus>(options.statusIn);
    return Array.from(this.runs.values()).filter((run) => {
      if (!run.cancelRequested) return false;
      if (!statusSet.has(run.status)) return false;
      const startedAtMs = new Date(run.startedAt).getTime();
      return Number.isFinite(startedAtMs) && startedAtMs <= cutoff;
    });
  }

  async findByStatusOlderThan(options: {
    olderThanMs: number;
    statusIn: RunRecordStatus[];
  }): Promise<RunRecord[]> {
    if (options.statusIn.length === 0) return [];
    const cutoff = Date.now() - options.olderThanMs;
    const statusSet = new Set<RunRecordStatus>(options.statusIn);
    return Array.from(this.runs.values()).filter((run) => {
      if (!statusSet.has(run.status)) return false;
      const startedAtMs = new Date(run.startedAt).getTime();
      return Number.isFinite(startedAtMs) && startedAtMs <= cutoff;
    });
  }

  private key(runId: string, tenantId: string): string {
    return `${tenantId}:${runId}`;
  }
}

export function createInMemoryRunStore(): RunStore {
  return new InMemoryRunStore();
}
