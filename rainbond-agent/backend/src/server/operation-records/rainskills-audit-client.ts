import { createHash } from "node:crypto";
import { z } from "zod";

type FetchLike = typeof fetch;

const SkillSchema = z.object({
  id: z.string().min(1).max(128),
  root_skill_id: z.string().max(128).nullable().optional(),
  profile: z.literal("cli"),
  package_version: z.string().min(1).max(64),
  source_revision: z.string().max(128).nullable().optional(),
  content_sha256: z.string().regex(/^[a-f0-9]{64}$/),
  bundle_sha256: z.string().regex(/^[a-f0-9]{64}$/).nullable().optional(),
  provenance: z.string().max(32),
}).nullable();

const OperationTargetSchema = z.object({
  type: z.literal("component"),
  id: z.string().min(1).max(512),
  navigation_id: z.string().min(1).max(512).optional(),
  name: z.string().min(1).max(512).optional(),
});

const OperationDescriptorSchema = z.object({
  schema: z.literal("rainskills.audit-operation.v1"),
  effect: z.enum(["write", "destructive"]),
  action: z.string().min(1).max(128),
  resource_type: z.string().min(1).max(128),
  scope: z.enum(["enterprise", "team", "app", "component"]),
  target_mode: z.enum(["none", "single", "multiple", "all"]),
  targets: z.array(OperationTargetSchema).max(100),
});

const OperationSchema = z.object({
  operation_id: z.string().min(1).max(64),
  enterprise_id: z.string().min(1).max(64),
  user_id: z.string().max(64),
  username: z.string().max(128).nullable().optional(),
  deploy_client: z.string().max(32),
  tool_name: z.string().min(1).max(128),
  operation_class: z.string().max(16),
  risk: z.enum(["none", "low", "medium", "high"]),
  scope: z.string().max(16),
  arguments_digest: z.string().regex(/^[a-f0-9]{64}$/),
  target_context: z.record(z.unknown()).nullable().optional(),
  input_json: z.record(z.unknown()).nullable().optional(),
  operation_descriptor: OperationDescriptorSchema.nullable().optional(),
  confirmation_type: z.enum(["rainskills_cli", "legacy_compat"]),
  status: z.enum(["executing", "succeeded", "failed", "unknown"]),
  output_summary: z.string().nullable().optional(),
  error_code: z.string().max(64).nullable().optional(),
  error_message: z.string().nullable().optional(),
  started_at: z.string(),
  finished_at: z.string().nullable().optional(),
});

const EventPayloadSchema = z.object({
  schema: z.literal("rainskills.operation.v1"),
  event_id: z.string().min(1).max(128),
  event_type: z.enum([
    "operation_started", "operation_succeeded", "operation_failed", "operation_unknown",
  ]),
  occurred_at: z.string(),
  operation: OperationSchema,
  skill: SkillSchema,
});

const EventsResponseSchema = z.object({
  data: z.array(z.object({ cursor: z.number().int().nonnegative(), event: EventPayloadSchema })),
  meta: z.object({ next_cursor: z.number().int().nonnegative(), has_more: z.boolean() }),
});

const SnapshotResponseSchema = z.object({
  data: z.object({
    skill_id: z.string(), profile: z.literal("cli"), package_version: z.string(),
    source_revision: z.string().nullable().optional(),
    content_sha256: z.string().regex(/^[a-f0-9]{64}$/),
    bundle_sha256: z.string().nullable().optional(), provenance: z.string(), content: z.string().max(128 * 1024),
  }),
});

export type RainSkillsAuditEvent = z.infer<typeof EventPayloadSchema>;
export type RainSkillsSkillSnapshot = z.infer<typeof SnapshotResponseSchema>["data"];

export interface RainSkillsAuditPage {
  data: Array<{ cursor: number; event: RainSkillsAuditEvent }>;
  nextCursor: number;
  hasMore: boolean;
}

export class RainSkillsAuditClient {
  constructor(private readonly options: {
    consoleBaseUrl: string;
    fetchImpl?: FetchLike;
    timeoutMs?: number;
  }) {}

  private async get(
    enterpriseId: string,
    pathname: string,
    timeoutMs = this.options.timeoutMs ?? 3_000
  ): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(10, timeoutMs));
    timer.unref?.();
    try {
      const response = await (this.options.fetchImpl || fetch)(
        `${this.options.consoleBaseUrl.replace(/\/$/, "")}${pathname}`,
        { method: "GET", headers: { Accept: "application/json", "X-Internal-Token": enterpriseId }, signal: controller.signal }
      );
      if (!response.ok) throw new Error(`Console RainSkills audit returned ${response.status}`);
      return await response.json();
    } finally {
      clearTimeout(timer);
    }
  }

  async listEvents(
    enterpriseId: string,
    afterCursor: number,
    limit = 100,
    timeoutMs?: number
  ): Promise<RainSkillsAuditPage> {
    const payload = EventsResponseSchema.parse(await this.get(
      enterpriseId,
      `/console/internal/agent-rainskills-audit/events?after_cursor=${afterCursor}&limit=${limit}`,
      timeoutMs
    ));
    for (const item of payload.data) {
      if (item.event.operation.enterprise_id !== enterpriseId) {
        throw new Error("Console RainSkills audit enterprise mismatch");
      }
    }
    return { data: payload.data, nextCursor: payload.meta.next_cursor, hasMore: payload.meta.has_more };
  }

  async getSnapshot(enterpriseId: string, skillId: string, profile: string,
                    digest: string): Promise<RainSkillsSkillSnapshot | null> {
    try {
      const query = `skill_id=${encodeURIComponent(skillId)}&profile=${encodeURIComponent(profile)}`;
      const snapshot = SnapshotResponseSchema.parse(await this.get(
        enterpriseId,
        `/console/internal/agent-rainskills-audit/skill-snapshots/${encodeURIComponent(digest)}?${query}`
      )).data;
      const actualDigest = createHash("sha256").update(snapshot.content).digest("hex");
      if (
        snapshot.skill_id !== skillId ||
        snapshot.profile !== profile ||
        snapshot.content_sha256 !== digest ||
        actualDigest !== digest
      ) {
        return null;
      }
      return snapshot;
    } catch {
      return null;
    }
  }
}
