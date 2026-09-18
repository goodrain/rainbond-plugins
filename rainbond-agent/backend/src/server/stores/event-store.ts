export interface EventRecord {
  tenantId: string;
  sessionId: string;
  runId: string;
  sequence: number;
  eventType: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface CreateEventRecordInput {
  tenantId: string;
  sessionId: string;
  runId: string;
  sequence: number;
  eventType: string;
  payload: Record<string, unknown>;
  createdAt?: string;
}

export interface EventStore {
  append(event: EventRecord): Promise<void>;
  listByRun(
    runId: string,
    tenantId: string,
    options?: { afterSequence?: number; limit?: number; order?: "asc" | "desc" }
  ): Promise<EventRecord[]>;
  /**
   * P0-3 step 2: bulk-delete all events that belong to a session (any of
   * its runs). Called by the async hard-delete worker. Idempotent.
   */
  deleteBySession(sessionId: string, tenantId: string): Promise<number>;
  reserveSequences(
    runId: string,
    tenantId: string,
    count: number
  ): Promise<{ start: number; end: number }>;
}

export function createEventRecord(input: CreateEventRecordInput): EventRecord {
  return {
    tenantId: input.tenantId,
    sessionId: input.sessionId,
    runId: input.runId,
    sequence: input.sequence,
    eventType: input.eventType,
    payload: input.payload,
    createdAt: input.createdAt ?? new Date().toISOString(),
  };
}

export class InMemoryEventStore implements EventStore {
  private events: EventRecord[] = [];
  private readonly sequenceLastByRun = new Map<string, number>();

  async append(event: EventRecord): Promise<void> {
    this.events.push(event);
  }

  async listByRun(
    runId: string,
    tenantId: string,
    options?: { afterSequence?: number; limit?: number; order?: "asc" | "desc" }
  ): Promise<EventRecord[]> {
    const matched = this.events.filter((event) => {
      if (event.runId !== runId || event.tenantId !== tenantId) {
        return false;
      }

      if (
        options?.afterSequence !== undefined &&
        event.sequence <= options.afterSequence
      ) {
        return false;
      }

      return true;
    });

    const ordered =
      options?.order === "desc"
        ? matched.slice().sort((a, b) => b.sequence - a.sequence)
        : matched.slice().sort((a, b) => a.sequence - b.sequence);

    if (typeof options?.limit === "number" && options.limit >= 0) {
      return ordered.slice(0, options.limit);
    }
    return ordered;
  }

  async deleteBySession(
    sessionId: string,
    tenantId: string
  ): Promise<number> {
    let removed = 0;
    this.events = this.events.filter((event) => {
      if (event.sessionId === sessionId && event.tenantId === tenantId) {
        removed += 1;
        return false;
      }
      return true;
    });
    return removed;
  }

  async reserveSequences(
    runId: string,
    tenantId: string,
    count: number
  ): Promise<{ start: number; end: number }> {
    if (!Number.isInteger(count) || count <= 0) {
      throw new Error(`reserveSequences: count must be positive, got ${count}`);
    }
    const key = `${tenantId}:${runId}`;
    const previous = this.sequenceLastByRun.get(key) ?? 0;
    const end = previous + count;
    this.sequenceLastByRun.set(key, end);
    return { start: previous + 1, end };
  }
}

export function createInMemoryEventStore(): EventStore {
  return new InMemoryEventStore();
}
