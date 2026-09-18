import type { ApprovalRecord } from "../stores/approval-store.js";

export interface ResumeRunInput {
  tenantId: string;
  runId: string;
  approval: ApprovalRecord;
}

export type RunResumeHandler = (input: ResumeRunInput) => Promise<void>;
export type RunRecoveryHandler = (input: ResumeRunInput) => Promise<boolean>;

export interface RunResumer {
  register(tenantId: string, runId: string, handler: RunResumeHandler): void;
  unregister(tenantId: string, runId: string): void;
  resume(input: ResumeRunInput): Promise<boolean>;
}

function runKey(tenantId: string, runId: string): string {
  return `${tenantId}:${runId}`;
}

export class InMemoryRunResumer implements RunResumer {
  private handlers = new Map<string, RunResumeHandler>();

  register(tenantId: string, runId: string, handler: RunResumeHandler): void {
    this.handlers.set(runKey(tenantId, runId), handler);
  }

  unregister(tenantId: string, runId: string): void {
    this.handlers.delete(runKey(tenantId, runId));
  }

  async resume(input: ResumeRunInput): Promise<boolean> {
    const key = runKey(input.tenantId, input.runId);
    const handler = this.handlers.get(key);

    if (!handler) {
      return false;
    }

    await handler(input);
    return true;
  }
}

export class RecoverableRunResumer extends InMemoryRunResumer {
  constructor(private fallback?: RunRecoveryHandler) {
    super();
  }

  setFallback(fallback: RunRecoveryHandler): void {
    this.fallback = fallback;
  }

  override async resume(input: ResumeRunInput): Promise<boolean> {
    const resumed = await super.resume(input);
    if (resumed || !this.fallback) return resumed;
    return this.fallback(input);
  }
}

export function createInMemoryRunResumer(): RunResumer {
  return new InMemoryRunResumer();
}

export function createRecoverableRunResumer(): RecoverableRunResumer {
  return new RecoverableRunResumer();
}
