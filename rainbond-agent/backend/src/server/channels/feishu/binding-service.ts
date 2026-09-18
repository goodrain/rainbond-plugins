import { createHash, randomBytes as cryptoRandomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import type { RequestActor } from "../../../shared/types.js";
import type { FeishuConfig } from "../../config/feishu-config.js";
import type {
  FeishuStore,
  FeishuUserBindingRecord,
} from "../../stores/feishu-store.js";
import type {
  FeishuBindingCodeResponse,
  FeishuBindingOverview,
  FeishuBindingStatus,
  FeishuBindingSummary,
} from "./types.js";

const consumeInputSchema = z
  .object({
    code: z.string().regex(/^RB-[A-Z2-9]{4}-[A-Z2-9]{4}$/),
    tenantKey: z.string().min(1).max(64),
    openId: z.string().min(1).max(128),
  })
  .strict();
const consumeHashInputSchema = z
  .object({
    codeHash: z.string().regex(/^[a-f0-9]{64}$/),
    tenantKey: z.string().min(1).max(64),
    openId: z.string().min(1).max(128),
  })
  .strict();
const bindingIdSchema = z.string().min(1).max(64);
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export class FeishuBindingError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly statusCode: number
  ) {
    super(message);
    this.name = "FeishuBindingError";
  }
}

interface FixedWindowEntry {
  windowStartedAt: number;
  count: number;
}

class FixedWindowRateLimiter {
  private readonly entries = new Map<string, FixedWindowEntry>();
  private readonly maxEntries = 10_000;

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => Date
  ) {}

  consume(key: string): boolean {
    const now = this.now().getTime();
    if (this.entries.size >= this.maxEntries && !this.entries.has(key)) {
      for (const [entryKey, entry] of this.entries) {
        if (now - entry.windowStartedAt >= this.windowMs) this.entries.delete(entryKey);
      }
      if (this.entries.size >= this.maxEntries) {
        const oldestKey = this.entries.keys().next().value as string | undefined;
        if (oldestKey) this.entries.delete(oldestKey);
      }
    }
    const current = this.entries.get(key);
    if (!current || now - current.windowStartedAt >= this.windowMs) {
      this.entries.set(key, { windowStartedAt: now, count: 1 });
      return true;
    }
    if (current.count >= this.limit) return false;
    current.count += 1;
    return true;
  }
}

export interface BindingServiceOptions {
  store: FeishuStore;
  config: FeishuConfig;
  connectionStatus?: () => {
    state: string;
    reconnectAttempts?: number;
    lastConnectTime?: number;
    nextConnectTime?: number;
  };
  now?: () => Date;
  randomBytes?: (size: number) => Buffer;
  randomId?: () => string;
  onUnbound?: (binding: FeishuUserBindingRecord) => Promise<void>;
  resolveEmployee?: (actor: RequestActor, userId: string) => Promise<{
    userId: string;
    username: string;
    enterpriseId: string;
    roles: string[];
  } | null>;
}

export interface ConsumeBindingCodeInput {
  code: string;
  tenantKey: string;
  openId: string;
}

export interface ConsumeBindingCodeHashInput {
  codeHash: string;
  tenantKey: string;
  openId: string;
}

export type FeishuNotificationReadinessReason =
  | "feishu_disabled"
  | "feishu_not_configured"
  | "feishu_binding_missing"
  | "feishu_binding_expired"
  | "feishu_connection_unavailable";

export interface FeishuNotificationReadiness {
  notification_ready: boolean;
  notification_reason: FeishuNotificationReadinessReason | null;
  handoff_ready: boolean;
  handoff_reason: FeishuNotificationReadinessReason | null;
  binding?: FeishuUserBindingRecord;
}

export class BindingService {
  private readonly store: FeishuStore;
  private readonly config: FeishuConfig;
  private readonly connectionStatus?: BindingServiceOptions["connectionStatus"];
  private readonly now: () => Date;
  private readonly randomBytes: (size: number) => Buffer;
  private readonly randomId: () => string;
  private readonly onUnbound?: BindingServiceOptions["onUnbound"];
  private readonly resolveEmployee?: BindingServiceOptions["resolveEmployee"];
  private readonly codeLimiter: FixedWindowRateLimiter;

  constructor(options: BindingServiceOptions) {
    this.store = options.store;
    this.config = options.config;
    this.connectionStatus = options.connectionStatus;
    this.now = options.now ?? (() => new Date());
    this.randomBytes = options.randomBytes ?? cryptoRandomBytes;
    this.randomId = options.randomId ?? randomUUID;
    this.onUnbound = options.onUnbound;
    this.resolveEmployee = options.resolveEmployee;
    this.codeLimiter = new FixedWindowRateLimiter(
      this.config.bindingCodeRateLimitPerMinute,
      60_000,
      this.now
    );
  }

  async createBindingCode(actor: RequestActor, targetUserId?: string): Promise<FeishuBindingCodeResponse> {
    this.assertCanonicalAdmin(actor);
    this.assertEnabled();
    const target = targetUserId && targetUserId !== actor.userId
      ? await this.resolveEmployee?.(actor, targetUserId)
      : {
          userId: actor.userId,
          username: actor.username,
          enterpriseId: actor.enterpriseId!,
          roles: [...actor.roles],
        };
    if (!target || target.enterpriseId !== actor.enterpriseId) {
      throw new FeishuBindingError("Employee not found", "employee_not_found", 404);
    }
    const ownerKey = `${actor.enterpriseId}:${target.userId}`;
    if (!this.codeLimiter.consume(ownerKey)) {
      throw new FeishuBindingError(
        "Too many binding code requests",
        "rate_limit_exceeded",
        429
      );
    }

    const now = this.now();
    const code = this.generateCode();
    const invitationId = this.randomId();
    const created = await this.store.replaceBindingCode({
      codeId: invitationId,
      codeHash: hashBindingCode(code),
      tenantId: actor.tenantId,
      userId: target.userId,
      username: target.username,
      enterpriseId: actor.enterpriseId!,
      rolesSnapshot: [...target.roles],
      expiresAt: new Date(now.getTime() + this.config.bindingCodeTtlMs).toISOString(),
      createdAt: now.toISOString(),
    });
    if (!created) {
      throw new FeishuBindingError(
        "Unable to create binding code",
        "binding_code_conflict",
        409
      );
    }
    return {
      invitation_id: invitationId,
      code,
      expires_at: new Date(now.getTime() + this.config.bindingCodeTtlMs).toISOString(),
      enterprise_id: actor.enterpriseId!,
      region_name: null,
      user_id: target.userId,
      username: target.username,
    };
  }

  async revokeInvitation(actor: RequestActor, invitationId: string): Promise<void> {
    this.assertCanonicalAdmin(actor);
    if (!bindingIdSchema.safeParse(invitationId).success ||
        !(await this.store.revokeBindingCode(invitationId, actor.enterpriseId!, this.now().toISOString()))) {
      throw new FeishuBindingError("Invitation not found", "binding_invitation_not_found", 404);
    }
  }

  async consumeBindingCode(input: ConsumeBindingCodeInput): Promise<FeishuBindingSummary> {
    this.assertEnabled();
    const parsed = consumeInputSchema.safeParse({
      ...input,
      code: typeof input.code === "string" ? input.code.trim().toUpperCase() : input.code,
    });
    if (!parsed.success) throw invalidBindingCode();
    return this.consumeBindingCodeHash({
      codeHash: hashBindingCode(parsed.data.code),
      tenantKey: parsed.data.tenantKey,
      openId: parsed.data.openId,
    });
  }

  async consumeBindingCodeHash(
    input: ConsumeBindingCodeHashInput
  ): Promise<FeishuBindingSummary> {
    this.assertEnabled();
    const parsed = consumeHashInputSchema.safeParse(input);
    if (!parsed.success) throw invalidBindingCode();
    const now = this.now();
    const record = await this.store.consumeBindingCodeAndCreateUserBinding({
      codeHash: parsed.data.codeHash,
      consumedAt: now.toISOString(),
      binding: {
        bindingId: this.randomId(),
        tenantKey: parsed.data.tenantKey,
        openId: parsed.data.openId,
        snapshotExpiresAt: new Date(
          now.getTime() + this.config.identitySnapshotTtlMs
        ).toISOString(),
        boundAt: now.toISOString(),
        updatedAt: now.toISOString(),
      },
    });
    if (!record) throw invalidBindingCode();
    const policies = await this.store.listGroupPolicies(record.enterpriseId);
    for (const policy of policies) {
      const grants = await this.store.listGroupMemberGrants(policy.policyId);
      let changed = false;
      const next = grants.map((grant) => {
        if (grant.userId !== record.userId || grant.status !== "pending_binding") return grant;
        changed = true;
        return {
          ...grant,
          bindingId: record.bindingId,
          status: "active" as const,
          updatedAt: now.toISOString(),
        };
      });
      if (changed) await this.store.replaceGroupMemberGrants(policy.policyId, next);
    }
    return toBindingSummary(record);
  }

  async listBindings(actor: RequestActor): Promise<FeishuBindingSummary[]> {
    this.assertCanonicalAdmin(actor);
    const records = await this.store.listEnterpriseBindings(actor.enterpriseId!);
    return records.map(toBindingSummary);
  }

  async getBindingOverview(actor: RequestActor): Promise<FeishuBindingOverview> {
    const items = await this.listBindings(actor);
    return {
      current_account: {
        user_id: actor.userId,
        username: actor.username,
        role: "enterprise_admin",
        binding: items.find((item) => item.user_id === actor.userId) ?? null,
      },
      items,
    };
  }

  async unbind(actor: RequestActor, bindingId: string): Promise<void> {
    this.assertCanonicalAdmin(actor);
    const parsedId = bindingIdSchema.safeParse(bindingId);
    if (!parsedId.success) throw bindingNotFound();
    const enterpriseBindings = await this.store.listEnterpriseBindings(
      actor.enterpriseId!
    );
    const binding = enterpriseBindings.find(
      (item) => item.bindingId === parsedId.data
    );
    if (!binding) throw bindingNotFound();
    const disabled = await this.store.disableUserBinding({
      bindingId: parsedId.data,
      enterpriseId: actor.enterpriseId!,
      userId: binding.userId,
      updatedAt: this.now().toISOString(),
    });
    if (!disabled) throw bindingNotFound();
    await this.onUnbound?.(binding);
  }

  async getStatus(actor: RequestActor): Promise<FeishuBindingStatus> {
    this.assertCanonicalAdmin(actor);
    const readiness = await this.getNotificationReadiness(
      actor.enterpriseId!,
      actor.userId
    );
    const active = readiness.binding;
    return {
      enabled: this.config.enabled,
      configured: Boolean(
        this.config.enabled && this.config.appId && this.config.appSecret
      ),
      bound: Boolean(active),
      notification_ready: readiness.notification_ready,
      notification_reason: readiness.notification_reason,
      handoff_ready: readiness.handoff_ready,
      handoff_reason: readiness.handoff_reason,
      ...(this.connectionStatus
        ? { connection: toConnectionStatus(this.connectionStatus()) }
        : {}),
      ...(active ? { binding: toBindingSummary(active) } : {}),
    };
  }

  async getNotificationReadiness(
    enterpriseId: string,
    userId: string
  ): Promise<FeishuNotificationReadiness> {
    if (!this.config.enabled) {
      return notReady("feishu_disabled");
    }
    if (!this.config.appId || !this.config.appSecret) {
      return notReady("feishu_not_configured");
    }
    const bindings = await this.store.listUserBindings(enterpriseId, userId);
    const active = bindings.find((item) => item.status === "active");
    if (!active) return notReady("feishu_binding_missing");
    if (Date.parse(active.snapshotExpiresAt) <= this.now().getTime()) {
      return notReady("feishu_binding_expired", active);
    }
    const connection = this.connectionStatus?.();
    const handoffReady = connection?.state === "connected";
    return {
      notification_ready: true,
      notification_reason: null,
      handoff_ready: handoffReady,
      handoff_reason: handoffReady ? null : "feishu_connection_unavailable",
      binding: active,
    };
  }

  private assertCanonicalAdmin(actor: RequestActor): void {
    if (actor.authMode !== "user_jwt") {
      throw new FeishuBindingError(
        "Feishu binding requires canonical user authentication",
        "binding_forbidden",
        403
      );
    }
    if (!actor.roles.includes("enterprise_admin")) {
      throw new FeishuBindingError(
        "Only enterprise administrators can manage Feishu bindings",
        "binding_forbidden",
        403
      );
    }
    if (!actor.enterpriseId) {
      throw new FeishuBindingError(
        "Feishu binding requires enterprise context",
        "missing_enterprise_context",
        400
      );
    }
  }

  private assertEnabled(): void {
    if (!this.config.enabled) {
      throw new FeishuBindingError(
        "Feishu integration is disabled",
        "feishu_disabled",
        503
      );
    }
  }

  private generateCode(): string {
    const bytes = this.randomBytes(8);
    if (bytes.length < 8) throw new Error("Binding code entropy source returned too few bytes");
    const value = [...bytes.subarray(0, 8)]
      .map((byte) => CODE_ALPHABET[byte & 31])
      .join("");
    return `RB-${value.slice(0, 4)}-${value.slice(4)}`;
  }
}

function notReady(
  reason: FeishuNotificationReadinessReason,
  binding?: FeishuUserBindingRecord
): FeishuNotificationReadiness {
  return {
    notification_ready: false,
    notification_reason: reason,
    handoff_ready: false,
    handoff_reason: reason,
    ...(binding ? { binding } : {}),
  };
}

function toConnectionStatus(
  status: ReturnType<NonNullable<BindingServiceOptions["connectionStatus"]>>
): NonNullable<FeishuBindingStatus["connection"]> {
  return {
    state: status.state,
    ...(status.reconnectAttempts === undefined
      ? {}
      : { reconnect_attempts: status.reconnectAttempts }),
    ...(status.lastConnectTime === undefined
      ? {}
      : { last_connect_time: status.lastConnectTime }),
    ...(status.nextConnectTime === undefined
      ? {}
      : { next_connect_time: status.nextConnectTime }),
  };
}

export function hashBindingCode(code: string): string {
  return createHash("sha256").update(code, "utf8").digest("hex");
}

function invalidBindingCode(): FeishuBindingError {
  return new FeishuBindingError(
    "Binding code is invalid or expired",
    "invalid_binding_code",
    400
  );
}

function bindingNotFound(): FeishuBindingError {
  return new FeishuBindingError("Binding not found", "binding_not_found", 404);
}

function maskOpenId(openId: string): string {
  if (openId.length <= 7) return "*".repeat(Math.max(3, openId.length));
  return `${openId.slice(0, 4)}${"*".repeat(openId.length - 7)}${openId.slice(-3)}`;
}

function toBindingSummary(record: FeishuUserBindingRecord): FeishuBindingSummary {
  return {
    binding_id: record.bindingId,
    user_id: record.userId,
    username: record.username,
    open_id_masked: maskOpenId(record.openId),
    status: record.status,
    bound_at: record.boundAt,
    snapshot_expires_at: record.snapshotExpiresAt,
  };
}
