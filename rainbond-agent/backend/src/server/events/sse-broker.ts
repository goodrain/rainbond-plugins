import {
  createInMemoryEventStore,
  type EventRecord,
  type EventStore,
} from "../stores/event-store.js";

type Subscriber = (event: EventRecord) => void | Promise<void>;

export interface ReplayOptions {
  afterSequence?: number;
}

export interface SseBroker {
  publish(event: EventRecord): Promise<void>;
  replay(
    runId: string,
    tenantId: string,
    options?: ReplayOptions
  ): Promise<EventRecord[]>;
  subscribe(
    runId: string,
    tenantId: string,
    listener: Subscriber
  ): () => void;
}

function streamKey(tenantId: string, runId: string): string {
  return `${tenantId}:${runId}`;
}

export function createSseBroker(eventStore: EventStore = createInMemoryEventStore()): SseBroker {
  const subscribers = new Map<string, Set<Subscriber>>();

  return {
    async publish(event: EventRecord): Promise<void> {
      // Push to live SSE subscribers FIRST so streaming tokens reach the
      // browser without waiting on the persistence layer. Awaiting
      // eventStore.append() per token added a round-trip between every
      // chunk and made replies drip out. In-memory append below is a
      // synchronous Array.push, so replay after publish() still sees
      // the event without an extra tick.
      const listeners = subscribers.get(streamKey(event.tenantId, event.runId));
      if (listeners) {
        for (const listener of listeners) {
          await listener(event);
        }
      }

      eventStore.append(event).catch((err) => {
        console.error("[sse-broker] event append failed", {
          eventType: event.eventType,
          runId: event.runId,
          sequence: event.sequence,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    },

    replay(
      runId: string,
      tenantId: string,
      options?: ReplayOptions
    ): Promise<EventRecord[]> {
      return eventStore.listByRun(runId, tenantId, {
        afterSequence: options?.afterSequence,
      });
    },

    subscribe(
      runId: string,
      tenantId: string,
      listener: Subscriber
    ): () => void {
      const key = streamKey(tenantId, runId);
      const listeners = subscribers.get(key) ?? new Set<Subscriber>();
      listeners.add(listener);
      subscribers.set(key, listeners);

      return () => {
        const current = subscribers.get(key);
        if (!current) {
          return;
        }

        current.delete(listener);
        if (current.size === 0) {
          subscribers.delete(key);
        }
      };
    },
  };
}
