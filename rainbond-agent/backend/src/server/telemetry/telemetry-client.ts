import { randomBytes } from "node:crypto";
import type { PlatformHeartbeat, TelemetryClient, TelemetryEvent } from "./types.js";
import { redactSecrets, truncateText } from "./sanitize.js";

type FetchLike = typeof fetch;
type TelemetryEventInput = Parameters<TelemetryClient["enqueue"]>[0];

export interface CreateTelemetryClientOptions {
  enabled: boolean;
  endpoint: string;
  channel: string;
  installId: string;
  fetchImpl?: FetchLike;
  maxBatchSize?: number;
  maxQueueSize?: number;
  requestTimeoutMs?: number;
}

function trimTrailingSlash(input: string): string {
  return input.endsWith("/") ? input.slice(0, -1) : input;
}

function createEventId(): string {
  return `evt_${Date.now()}_${randomBytes(8).toString("hex")}`;
}

function createBatchId(): string {
  return `batch_${Date.now()}_${randomBytes(8).toString("hex")}`;
}

function readContextString(
  context: Record<string, unknown> | undefined,
  key: string
): string {
  const value = context?.[key];
  return typeof value === "string" ? value.trim() : "";
}

function resolveEventPlatformId(event: TelemetryEvent, fallback: string): string {
  return (
    readContextString(event.context, "enterprise_id") ||
    readContextString(event.context, "enterpriseId") ||
    fallback
  );
}

function normalizeEvent(event: TelemetryEventInput): TelemetryEvent {
  return {
    ...event,
    event_id: event.event_id || createEventId(),
    occurred_at: event.occurred_at || new Date().toISOString(),
    error_message: truncateText(event.error_message, 2000),
    context: event.context ? (redactSecrets(event.context) as Record<string, unknown>) : undefined,
    payload: event.payload ? (redactSecrets(event.payload) as Record<string, unknown>) : undefined,
  };
}

export function createTelemetryClient(options: CreateTelemetryClientOptions): TelemetryClient {
  const fetchImpl = options.fetchImpl || fetch;
  const maxBatchSize = options.maxBatchSize || 100;
  const maxQueueSize = options.maxQueueSize || 1000;
  const requestTimeoutMs = options.requestTimeoutMs || 1500;
  const queue: TelemetryEvent[] = [];
  const enabled = !!(options.enabled && options.endpoint && options.channel && options.installId);
  const endpoint = trimTrailingSlash(options.endpoint || "");

  async function postJson(pathname: string, body: unknown): Promise<void> {
    if (!enabled) return;
    const controller =
      typeof AbortController === "function" ? new AbortController() : null;
    const timeout = controller
      ? setTimeout(() => controller.abort(), requestTimeoutMs)
      : null;
    const response = await fetchImpl(`${endpoint}${pathname}`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json; charset=utf-8",
        "X-Rainbond-Telemetry-Channel": options.channel,
      },
      signal: controller?.signal,
      body: JSON.stringify(body),
    }).finally(() => {
      if (timeout) clearTimeout(timeout);
    });
    if (!response.ok) {
      throw new Error(`telemetry request failed with status ${response.status}`);
    }
  }

  return {
    async enqueue(event) {
      if (!enabled) return;
      queue.push(normalizeEvent(event));
      while (queue.length > maxQueueSize) {
        queue.shift();
      }
      if (queue.length >= maxBatchSize) {
        await this.flush();
      }
    },

    async flush() {
      if (!enabled) return;
      while (queue.length > 0) {
        const events = queue.splice(0, maxBatchSize);
        try {
          const byPlatform = new Map<string, TelemetryEvent[]>();
          for (const event of events) {
            const platformId = resolveEventPlatformId(event, options.installId);
            const group = byPlatform.get(platformId) || [];
            group.push(event);
            byPlatform.set(platformId, group);
          }
          for (const [platformId, platformEvents] of byPlatform.entries()) {
            await postJson("/v1/ingest/batches", {
              platform_id: platformId,
              install_id: options.installId,
              batch_id: createBatchId(),
              sent_at: new Date().toISOString(),
              events: platformEvents,
            });
          }
        } catch (error) {
          queue.unshift(...events);
          throw error;
        }
      }
    },

    async heartbeat(payload = {}) {
      if (!enabled) return;
      const metadata = payload.metadata
        ? (redactSecrets(payload.metadata) as Record<string, unknown>)
        : payload.metadata;
      await postJson("/v1/platforms/heartbeat", {
        platform_id: payload.platform_id || options.installId,
        install_id: options.installId,
        ...payload,
        metadata,
      } satisfies PlatformHeartbeat);
    },

    async close() {
      try {
        await this.flush();
      } catch {
        // Telemetry must never block shutdown.
      }
    },
  };
}

export function createNoopTelemetryClient(): TelemetryClient {
  return {
    async enqueue() {},
    async flush() {},
    async heartbeat() {},
    async close() {},
  };
}
