import { z } from "zod";

export const FEISHU_FIELD_LIMITS = {
  internalId: 64,
  appId: 64,
  tenantKey: 64,
  eventType: 64,
  externalId: 128,
  username: 128,
  dedupeKey: 191,
  lastError: 2048,
} as const;

export type FeishuAppId = string;
export type FeishuTenantKey = string;
export type FeishuOpenId = string;
export type FeishuChatId = string;
export type FeishuMessageId = string;
export type FeishuEventId = string;
export type FeishuBindingStatus = "active" | "disabled";
export type FeishuGroupPolicyStatus = "pending" | "active" | "disabled" | "revoked";
export type FeishuGroupMemberGrantStatus = "pending_binding" | "active" | "disabled" | "revoked";
export type FeishuInboundEventType =
  | "im.message.receive_v1"
  | "card.action.trigger";
export type FeishuInboundEventStatus =
  | "pending"
  | "processing"
  | "done"
  | "failed";
export type FeishuOutboxOperation =
  | "reply_text"
  | "reply_card"
  | "create_card"
  | "update_card"
  | "send_card";
export type FeishuOutboxStatus = "pending" | "sending" | "sent" | "failed";
export const FEISHU_INBOX_ATTEMPTS_EXHAUSTED =
  "feishu_inbox_attempts_exhausted";
export const FEISHU_OUTBOX_ATTEMPTS_EXHAUSTED =
  "feishu_outbox_attempts_exhausted";
export const FEISHU_OUTBOX_SUPERSEDED = "feishu_outbox_superseded";

export interface FeishuBindingCodeRecord {
  codeId: string;
  /** SHA-256 hex digest. The plaintext binding code is never persisted. */
  codeHash: string;
  tenantId: string;
  userId: string;
  username: string;
  enterpriseId: string;
  teamName?: string;
  rolesSnapshot: string[];
  regionName?: string;
  expiresAt: string;
  consumedAt?: string;
  createdAt: string;
}

export interface FeishuUserBindingRecord {
  bindingId: string;
  tenantKey: FeishuTenantKey;
  openId: FeishuOpenId;
  userId: string;
  username: string;
  enterpriseId: string;
  teamName?: string;
  rolesSnapshot: string[];
  regionName?: string;
  status: FeishuBindingStatus;
  snapshotExpiresAt: string;
  boundAt: string;
  updatedAt: string;
}

export interface FeishuGroupPolicyRecord {
  policyId: string;
  enterpriseId: string;
  tenantKey: FeishuTenantKey;
  chatId: FeishuChatId;
  displayName?: string;
  status: FeishuGroupPolicyStatus;
  grantMode: "enterprise_admin_equivalent";
  enabledByUserId: string;
  expiresAt?: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface FeishuGroupMemberGrantRecord {
  grantId: string;
  groupPolicyId: string;
  enterpriseId: string;
  userId: string;
  bindingId?: string;
  status: FeishuGroupMemberGrantStatus;
  grantedByUserId: string;
  expiresAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface FeishuRunActorRecord {
  runId: string;
  sessionId: string;
  bindingId: string;
  userId: string;
  openId: FeishuOpenId;
  groupPolicyId: string;
  memberGrantId: string;
  delegatedByUserId: string;
  policyRevision: number;
  authorizationMode: "group_admin_delegate";
  createdAt: string;
}

export interface FeishuInboundEventRecord {
  appId: FeishuAppId;
  eventId: FeishuEventId;
  eventType: FeishuInboundEventType;
  tenantKey: FeishuTenantKey;
  openId: FeishuOpenId;
  chatId: FeishuChatId;
  messageId: FeishuMessageId;
  payload: Record<string, unknown>;
  status: FeishuInboundEventStatus;
  attempts: number;
  availableAt: string;
  leaseUntil?: string;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

export interface FeishuConversationKey {
  tenantKey: FeishuTenantKey;
  openId: FeishuOpenId;
  chatId: FeishuChatId;
}

export interface FeishuConversationRecord extends FeishuConversationKey {
  sessionId: string;
  activeRunId?: string;
  cardId?: string;
  messageId?: FeishuMessageId;
  cardSequence: number;
  lastEventSequence: number;
  createdAt: string;
  updatedAt: string;
}

export interface FeishuConversationPatch {
  activeRunId?: string | null;
  cardId?: string | null;
  messageId?: FeishuMessageId | null;
  updatedAt: string;
}

export interface FeishuOutboxRecord {
  outboxId: string;
  dedupeKey: string;
  operation: FeishuOutboxOperation;
  target: Record<string, unknown>;
  payload: Record<string, unknown>;
  sequence: number;
  status: FeishuOutboxStatus;
  attempts: number;
  availableAt: string;
  leaseUntil?: string;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

export interface LeaseWorkOptions {
  now: string;
  leaseUntil: string;
  limit: number;
  maxAttempts?: number;
}

export interface ConsumeBindingCodeAndCreateUserBindingInput {
  codeHash: string;
  consumedAt: string;
  binding: Pick<
    FeishuUserBindingRecord,
    | "bindingId"
    | "tenantKey"
    | "openId"
    | "snapshotExpiresAt"
    | "boundAt"
    | "updatedAt"
  >;
}

export interface DisableUserBindingInput {
  bindingId: string;
  enterpriseId: string;
  userId: string;
  updatedAt: string;
}

export interface FailInboundEventInput {
  appId: FeishuAppId;
  eventId: FeishuEventId;
  availableAt: string;
  lastError: string;
  updatedAt: string;
}

export interface FailOutboxInput {
  outboxId: string;
  attempts: number;
  leaseUntil: string;
  availableAt: string;
  lastError: string;
  updatedAt: string;
}

export interface OutboxLeaseIdentity {
  outboxId: string;
  attempts: number;
  leaseUntil: string;
}

export interface StartConversationRunInput {
  key: FeishuConversationKey;
  runId: string;
  initialEventSequence?: number;
  record: FeishuOutboxRecord;
}

export interface EnqueueConversationCardUpdateInput {
  key: FeishuConversationKey;
  sessionId: string;
  runId: string;
  eventSequence: number;
  terminal: boolean;
  intervalMs: number;
  now: string;
  record: FeishuOutboxRecord;
}

export interface EnqueueConversationCardRecoveryInput {
  key: FeishuConversationKey;
  sessionId: string;
  runId: string;
  expectedEventSequence: number;
  now: string;
  record: FeishuOutboxRecord;
}

export interface FeishuStore {
  createBindingCode(record: FeishuBindingCodeRecord): Promise<boolean>;
  replaceBindingCode(record: FeishuBindingCodeRecord): Promise<boolean>;
  revokeBindingCode(codeId: string, enterpriseId: string, revokedAt: string): Promise<boolean>;
  consumeBindingCode(codeHash: string, consumedAt: string): Promise<FeishuBindingCodeRecord | null>;
  consumeBindingCodeAndCreateUserBinding(
    input: ConsumeBindingCodeAndCreateUserBindingInput
  ): Promise<FeishuUserBindingRecord | null>;

  createUserBinding(record: FeishuUserBindingRecord): Promise<boolean>;
  getUserBindingByFeishu(tenantKey: FeishuTenantKey, openId: FeishuOpenId): Promise<FeishuUserBindingRecord | null>;
  listUserBindings(enterpriseId: string, userId: string): Promise<FeishuUserBindingRecord[]>;
  listEnterpriseBindings(enterpriseId: string): Promise<FeishuUserBindingRecord[]>;
  disableUserBinding(input: DisableUserBindingInput): Promise<boolean>;
  disableEnterpriseBindings(enterpriseId: string, updatedAt: string): Promise<number>;

  createGroupPolicy(record: FeishuGroupPolicyRecord): Promise<boolean>;
  getGroupPolicyByChat(tenantKey: FeishuTenantKey, chatId: FeishuChatId): Promise<FeishuGroupPolicyRecord | null>;
  getGroupPolicy(policyId: string): Promise<FeishuGroupPolicyRecord | null>;
  listGroupPolicies(enterpriseId: string): Promise<FeishuGroupPolicyRecord[]>;
  updateGroupPolicy(record: FeishuGroupPolicyRecord): Promise<boolean>;
  replaceGroupMemberGrants(policyId: string, records: FeishuGroupMemberGrantRecord[]): Promise<void>;
  upsertGroupMemberGrant(record: FeishuGroupMemberGrantRecord): Promise<void>;
  listGroupMemberGrants(policyId: string): Promise<FeishuGroupMemberGrantRecord[]>;
  getActiveGroupMemberGrant(policyId: string, userId: string, now: string): Promise<FeishuGroupMemberGrantRecord | null>;
  createRunActor(record: FeishuRunActorRecord): Promise<boolean>;
  getRunActor(runId: string): Promise<FeishuRunActorRecord | null>;

  enqueueInboundEvent(record: FeishuInboundEventRecord): Promise<boolean>;
  getInboundEvent(eventId: FeishuEventId): Promise<FeishuInboundEventRecord | null>;
  leaseInboundEvents(options: LeaseWorkOptions): Promise<FeishuInboundEventRecord[]>;
  completeInboundEvent(
    appId: FeishuAppId,
    eventId: FeishuEventId,
    updatedAt: string,
    outcomeCode?: string
  ): Promise<boolean>;
  failInboundEvent(input: FailInboundEventInput): Promise<boolean>;

  createConversation(record: FeishuConversationRecord): Promise<boolean>;
  getConversation(key: FeishuConversationKey): Promise<FeishuConversationRecord | null>;
  getConversationBySessionId(sessionId: string): Promise<FeishuConversationRecord | null>;
  listActiveConversations(limit: number): Promise<FeishuConversationRecord[]>;
  deleteConversation(key: FeishuConversationKey, expectedSessionId: string): Promise<boolean>;
  updateConversation(key: FeishuConversationKey, patch: FeishuConversationPatch): Promise<boolean>;
  startConversationRun(input: StartConversationRunInput): Promise<boolean>;
  recordCardCreated(
    lease: OutboxLeaseIdentity,
    key: FeishuConversationKey,
    runId: string,
    cardId: string,
    updatedAt: string
  ): Promise<boolean>;
  recordReplacementCardCreated(
    lease: OutboxLeaseIdentity,
    key: FeishuConversationKey,
    runId: string,
    cardId: string,
    updatedAt: string
  ): Promise<boolean>;
  completeCardCreate(
    lease: OutboxLeaseIdentity,
    key: FeishuConversationKey,
    runId: string,
    messageId: string,
    terminal: boolean,
    updatedAt: string
  ): Promise<boolean>;
  completeCardUpdate(
    lease: OutboxLeaseIdentity,
    key: FeishuConversationKey,
    runId: string,
    terminal: boolean,
    updatedAt: string
  ): Promise<boolean>;
  settleExhaustedCardDelivery(
    lease: OutboxLeaseIdentity,
    key: FeishuConversationKey,
    runId: string,
    terminal: boolean,
    updatedAt: string
  ): Promise<boolean>;
  allocateCardSequence(key: FeishuConversationKey, updatedAt: string): Promise<number | null>;
  advanceLastEventSequence(key: FeishuConversationKey, sequence: number, updatedAt: string): Promise<boolean>;
  enqueueConversationCardUpdate(input: EnqueueConversationCardUpdateInput): Promise<number | null>;
  enqueueConversationCardRecovery(input: EnqueueConversationCardRecoveryInput): Promise<number | null>;

  enqueueOutbox(record: FeishuOutboxRecord): Promise<boolean>;
  getOutbox(outboxId: string): Promise<FeishuOutboxRecord | null>;
  getLatestCardOutbox(sessionId: string, runId: string): Promise<FeishuOutboxRecord | null>;
  leaseOutbox(options: LeaseWorkOptions): Promise<FeishuOutboxRecord[]>;
  completeOutbox(lease: OutboxLeaseIdentity, updatedAt: string): Promise<boolean>;
  failOutbox(input: FailOutboxInput): Promise<boolean>;
}

const internalIdSchema = z.string().min(1).max(FEISHU_FIELD_LIMITS.internalId);
const appIdSchema = z.string().min(1).max(FEISHU_FIELD_LIMITS.appId);
const tenantKeySchema = z.string().min(1).max(FEISHU_FIELD_LIMITS.tenantKey);
const externalIdSchema = z.string().min(1).max(FEISHU_FIELD_LIMITS.externalId);
const isoDateSchema = z.string().datetime({ offset: true });
const codeHashSchema = z.string().regex(/^[a-f0-9]{64}$/i);
const safeJsonKey = /^(authorization|cookie|secret|app_secret|kubeconfig|token|.*_token|binding_code|code)$/i;
const standardIconTokenSchema = z
  .string()
  .max(64)
  .regex(/^[a-z0-9-]+_(?:outlined|filled)$/);
const rolesSnapshotSchema = z
  .array(z.string().min(1).max(64))
  .max(32);

function assertGroupPolicy(record: FeishuGroupPolicyRecord): void {
  internalIdSchema.parse(record.policyId);
  internalIdSchema.parse(record.enterpriseId);
  tenantKeySchema.parse(record.tenantKey);
  externalIdSchema.parse(record.chatId);
  if (record.displayName) z.string().max(191).parse(record.displayName);
  z.enum(["pending", "active", "disabled", "revoked"]).parse(record.status);
  z.literal("enterprise_admin_equivalent").parse(record.grantMode);
  internalIdSchema.parse(record.enabledByUserId);
  if (record.expiresAt) isoDateSchema.parse(record.expiresAt);
  z.number().int().positive().parse(record.revision);
  isoDateSchema.parse(record.createdAt);
  isoDateSchema.parse(record.updatedAt);
}

function assertGroupMemberGrant(record: FeishuGroupMemberGrantRecord): void {
  internalIdSchema.parse(record.grantId);
  internalIdSchema.parse(record.groupPolicyId);
  internalIdSchema.parse(record.enterpriseId);
  internalIdSchema.parse(record.userId);
  if (record.bindingId) internalIdSchema.parse(record.bindingId);
  z.enum(["pending_binding", "active", "disabled", "revoked"]).parse(record.status);
  internalIdSchema.parse(record.grantedByUserId);
  if (record.expiresAt) isoDateSchema.parse(record.expiresAt);
  isoDateSchema.parse(record.createdAt);
  isoDateSchema.parse(record.updatedAt);
}

function assertRunActor(record: FeishuRunActorRecord): void {
  internalIdSchema.parse(record.runId);
  internalIdSchema.parse(record.sessionId);
  internalIdSchema.parse(record.bindingId);
  internalIdSchema.parse(record.userId);
  externalIdSchema.parse(record.openId);
  internalIdSchema.parse(record.groupPolicyId);
  internalIdSchema.parse(record.memberGrantId);
  internalIdSchema.parse(record.delegatedByUserId);
  z.number().int().positive().parse(record.policyRevision);
  z.literal("group_admin_delegate").parse(record.authorizationMode);
  isoDateSchema.parse(record.createdAt);
}

function assertSafeJson(value: unknown, path = "payload"): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertSafeJson(item, `${path}[${index}]`));
    return;
  }
  if (!value || typeof value !== "object") return;
  const record = value as Record<string, unknown>;
  for (const [key, nested] of Object.entries(record)) {
    const isPublicStandardIconToken =
      key === "token" &&
      record.tag === "standard_icon" &&
      standardIconTokenSchema.safeParse(nested).success;
    if (safeJsonKey.test(key) && !isPublicStandardIconToken) {
      throw new Error(`${path}.${key} is not allowed in Feishu persistence`);
    }
    assertSafeJson(nested, `${path}.${key}`);
  }
}

function assertBindingCode(record: FeishuBindingCodeRecord): void {
  internalIdSchema.parse(record.codeId);
  codeHashSchema.parse(record.codeHash);
  internalIdSchema.parse(record.tenantId);
  internalIdSchema.parse(record.userId);
  z.string().min(1).max(FEISHU_FIELD_LIMITS.username).parse(record.username);
  internalIdSchema.parse(record.enterpriseId);
  if (record.teamName) internalIdSchema.parse(record.teamName);
  rolesSnapshotSchema.parse(record.rolesSnapshot);
  if (record.regionName) internalIdSchema.parse(record.regionName);
  isoDateSchema.parse(record.expiresAt);
  if (record.consumedAt) isoDateSchema.parse(record.consumedAt);
  isoDateSchema.parse(record.createdAt);
}

function assertBinding(record: FeishuUserBindingRecord): void {
  internalIdSchema.parse(record.bindingId);
  tenantKeySchema.parse(record.tenantKey);
  externalIdSchema.parse(record.openId);
  internalIdSchema.parse(record.userId);
  z.string().min(1).max(FEISHU_FIELD_LIMITS.username).parse(record.username);
  internalIdSchema.parse(record.enterpriseId);
  if (record.teamName) internalIdSchema.parse(record.teamName);
  rolesSnapshotSchema.parse(record.rolesSnapshot);
  if (record.regionName) internalIdSchema.parse(record.regionName);
  z.enum(["active", "disabled"]).parse(record.status);
  isoDateSchema.parse(record.snapshotExpiresAt);
  isoDateSchema.parse(record.boundAt);
  isoDateSchema.parse(record.updatedAt);
}

function assertInbound(record: FeishuInboundEventRecord): void {
  appIdSchema.parse(record.appId);
  externalIdSchema.parse(record.eventId);
  z.enum(["im.message.receive_v1", "card.action.trigger"]).parse(record.eventType);
  tenantKeySchema.parse(record.tenantKey);
  externalIdSchema.parse(record.openId);
  externalIdSchema.parse(record.chatId);
  externalIdSchema.parse(record.messageId);
  assertSafeJson(record.payload);
  z.enum(["pending", "processing", "done", "failed"]).parse(record.status);
  z.number().int().nonnegative().parse(record.attempts);
  isoDateSchema.parse(record.availableAt);
  if (record.leaseUntil) isoDateSchema.parse(record.leaseUntil);
  if (record.lastError) z.string().max(FEISHU_FIELD_LIMITS.lastError).parse(record.lastError);
  isoDateSchema.parse(record.createdAt);
  isoDateSchema.parse(record.updatedAt);
}

function assertConversation(record: FeishuConversationRecord): void {
  assertConversationKey(record);
  internalIdSchema.parse(record.sessionId);
  if (record.activeRunId) internalIdSchema.parse(record.activeRunId);
  if (record.cardId) externalIdSchema.parse(record.cardId);
  if (record.messageId) externalIdSchema.parse(record.messageId);
  z.number().int().nonnegative().parse(record.cardSequence);
  z.number().int().nonnegative().parse(record.lastEventSequence);
  isoDateSchema.parse(record.createdAt);
  isoDateSchema.parse(record.updatedAt);
}

function assertConversationKey(key: FeishuConversationKey): void {
  tenantKeySchema.parse(key.tenantKey);
  externalIdSchema.parse(key.openId);
  externalIdSchema.parse(key.chatId);
}

function assertOutbox(record: FeishuOutboxRecord): void {
  internalIdSchema.parse(record.outboxId);
  z.string().min(1).max(FEISHU_FIELD_LIMITS.dedupeKey).parse(record.dedupeKey);
  z.enum(["reply_text", "reply_card", "create_card", "update_card", "send_card"]).parse(record.operation);
  assertSafeJson(record.target, "target");
  assertSafeJson(record.payload);
  z.number().int().nonnegative().parse(record.sequence);
  z.enum(["pending", "sending", "sent", "failed"]).parse(record.status);
  z.number().int().nonnegative().parse(record.attempts);
  isoDateSchema.parse(record.availableAt);
  if (record.leaseUntil) isoDateSchema.parse(record.leaseUntil);
  if (record.lastError) z.string().max(FEISHU_FIELD_LIMITS.lastError).parse(record.lastError);
  isoDateSchema.parse(record.createdAt);
  isoDateSchema.parse(record.updatedAt);
}

function assertLeaseOptions(options: LeaseWorkOptions): void {
  isoDateSchema.parse(options.now);
  isoDateSchema.parse(options.leaseUntil);
  z.number().int().min(1).max(100).parse(options.limit);
  if (options.maxAttempts !== undefined) {
    z.number().int().min(1).max(100).parse(options.maxAttempts);
  }
  if (Date.parse(options.leaseUntil) <= Date.parse(options.now)) {
    throw new Error("leaseUntil must be later than now");
  }
}

function assertInternalId(value: string): void {
  internalIdSchema.parse(value);
}

function assertEventKey(appId: FeishuAppId, eventId: FeishuEventId): void {
  appIdSchema.parse(appId);
  externalIdSchema.parse(eventId);
}

function assertBindingLookup(tenantKey: FeishuTenantKey, openId: FeishuOpenId): void {
  tenantKeySchema.parse(tenantKey);
  externalIdSchema.parse(openId);
}

function assertUpdatedAt(updatedAt: string): void {
  isoDateSchema.parse(updatedAt);
}

function assertLastError(lastError: string): void {
  z.string().min(1).max(FEISHU_FIELD_LIMITS.lastError).parse(lastError);
}

export const feishuStoreValidators = {
  bindingCodeRecord: assertBindingCode,
  bindingCodeConsume(codeHash: string, consumedAt: string): void {
    codeHashSchema.parse(codeHash);
    isoDateSchema.parse(consumedAt);
  },
  bindingCodeRevoke(codeId: string, enterpriseId: string, revokedAt: string): void {
    internalIdSchema.parse(codeId);
    internalIdSchema.parse(enterpriseId);
    isoDateSchema.parse(revokedAt);
  },
  bindingCodeAndUserBinding(input: ConsumeBindingCodeAndCreateUserBindingInput): void {
    codeHashSchema.parse(input.codeHash);
    isoDateSchema.parse(input.consumedAt);
    internalIdSchema.parse(input.binding.bindingId);
    tenantKeySchema.parse(input.binding.tenantKey);
    externalIdSchema.parse(input.binding.openId);
    isoDateSchema.parse(input.binding.snapshotExpiresAt);
    isoDateSchema.parse(input.binding.boundAt);
    isoDateSchema.parse(input.binding.updatedAt);
  },
  userBindingRecord: assertBinding,
  groupPolicyRecord: assertGroupPolicy,
  groupMemberGrantRecord: assertGroupMemberGrant,
  runActorRecord: assertRunActor,
  bindingLookup: assertBindingLookup,
  bindingOwner(enterpriseId: string, userId: string): void {
    internalIdSchema.parse(enterpriseId);
    internalIdSchema.parse(userId);
  },
  enterpriseId(enterpriseId: string): void {
    internalIdSchema.parse(enterpriseId);
  },
  updatedAt(updatedAt: string): void {
    assertUpdatedAt(updatedAt);
  },
  disableBinding(input: DisableUserBindingInput): void {
    internalIdSchema.parse(input.bindingId);
    internalIdSchema.parse(input.enterpriseId);
    internalIdSchema.parse(input.userId);
    isoDateSchema.parse(input.updatedAt);
  },
  inboundRecord: assertInbound,
  inboundEventId(eventId: FeishuEventId): void {
    externalIdSchema.parse(eventId);
  },
  eventMutation(appId: FeishuAppId, eventId: FeishuEventId, updatedAt: string): void {
    assertEventKey(appId, eventId);
    assertUpdatedAt(updatedAt);
  },
  failInbound(input: FailInboundEventInput): void {
    assertEventKey(input.appId, input.eventId);
    isoDateSchema.parse(input.availableAt);
    assertLastError(input.lastError);
    isoDateSchema.parse(input.updatedAt);
  },
  lease: assertLeaseOptions,
  conversationRecord: assertConversation,
  conversationKey: assertConversationKey,
  conversationPatch(patch: FeishuConversationPatch): void {
    if (patch.activeRunId) internalIdSchema.parse(patch.activeRunId);
    if (patch.cardId) externalIdSchema.parse(patch.cardId);
    if (patch.messageId) externalIdSchema.parse(patch.messageId);
    isoDateSchema.parse(patch.updatedAt);
  },
  conversationSequence(key: FeishuConversationKey, sequence: number, updatedAt: string): void {
    assertConversationKey(key);
    z.number().int().nonnegative().parse(sequence);
    isoDateSchema.parse(updatedAt);
  },
  sessionId(sessionId: string): void {
    internalIdSchema.parse(sessionId);
  },
  runId(runId: string): void {
    internalIdSchema.parse(runId);
  },
  startConversationRun(input: StartConversationRunInput): void {
    assertConversationKey(input.key);
    internalIdSchema.parse(input.runId);
    if (input.initialEventSequence !== undefined) {
      z.number().int().nonnegative().parse(input.initialEventSequence);
    }
    assertOutbox(input.record);
    z.literal("create_card").parse(input.record.operation);
    z.literal(0).parse(input.record.sequence);
  },
  cardMutation(
    key: FeishuConversationKey,
    runId: string,
    externalId: string,
    updatedAt: string
  ): void {
    assertConversationKey(key);
    internalIdSchema.parse(runId);
    externalIdSchema.parse(externalId);
    isoDateSchema.parse(updatedAt);
  },
  conversationCardUpdate(input: EnqueueConversationCardUpdateInput): void {
    assertConversationKey(input.key);
    internalIdSchema.parse(input.sessionId);
    internalIdSchema.parse(input.runId);
    z.number().int().positive().parse(input.eventSequence);
    z.number().int().min(100).max(5000).parse(input.intervalMs);
    isoDateSchema.parse(input.now);
    assertOutbox({ ...input.record, sequence: 0 });
    z.literal("update_card").parse(input.record.operation);
  },
  conversationCardRecovery(input: EnqueueConversationCardRecoveryInput): void {
    assertConversationKey(input.key);
    internalIdSchema.parse(input.sessionId);
    internalIdSchema.parse(input.runId);
    z.number().int().nonnegative().parse(input.expectedEventSequence);
    isoDateSchema.parse(input.now);
    assertOutbox({ ...input.record, sequence: 0 });
    z.literal("update_card").parse(input.record.operation);
  },
  outboxRecord: assertOutbox,
  outboxId(outboxId: string): void {
    assertInternalId(outboxId);
  },
  outboxMutation(outboxId: string, updatedAt: string): void {
    assertInternalId(outboxId);
    assertUpdatedAt(updatedAt);
  },
  outboxLease(lease: OutboxLeaseIdentity): void {
    internalIdSchema.parse(lease.outboxId);
    z.number().int().positive().parse(lease.attempts);
    isoDateSchema.parse(lease.leaseUntil);
  },
  failOutbox(input: FailOutboxInput): void {
    internalIdSchema.parse(input.outboxId);
    z.number().int().positive().parse(input.attempts);
    isoDateSchema.parse(input.leaseUntil);
    isoDateSchema.parse(input.availableAt);
    assertLastError(input.lastError);
    isoDateSchema.parse(input.updatedAt);
  },
} as const;

function clone<T>(value: T): T {
  return structuredClone(value);
}

function conversationKey(key: FeishuConversationKey): string {
  return JSON.stringify([key.tenantKey, key.openId, key.chatId]);
}

function bindingIdentity(tenantKey: string, openId: string): string {
  return JSON.stringify([tenantKey, openId]);
}

function bindingUser(enterpriseId: string, userId: string): string {
  return JSON.stringify([enterpriseId, userId]);
}

function canLease(
  status: FeishuInboundEventStatus | FeishuOutboxStatus,
  activeStatus: "processing" | "sending",
  availableAt: string,
  leaseUntil: string | undefined,
  now: string
): boolean {
  if ((status === "pending" || status === "failed") && availableAt <= now) return true;
  return status === activeStatus && Boolean(leaseUntil && leaseUntil <= now);
}

function sameCardRun(left: FeishuOutboxRecord, right: FeishuOutboxRecord): boolean {
  return (
    typeof left.target.sessionId === "string" &&
    left.target.sessionId === right.target.sessionId &&
    typeof left.target.runId === "string" &&
    left.target.runId === right.target.runId
  );
}

export class InMemoryFeishuStore implements FeishuStore {
  private readonly bindingCodes = new Map<string, FeishuBindingCodeRecord>();
  private readonly bindings = new Map<string, FeishuUserBindingRecord>();
  private readonly bindingByIdentity = new Map<string, string>();
  private readonly bindingByUser = new Map<string, string>();
  private readonly groupPolicies = new Map<string, FeishuGroupPolicyRecord>();
  private readonly groupPolicyByChat = new Map<string, string>();
  private readonly groupMemberGrants = new Map<string, FeishuGroupMemberGrantRecord>();
  private readonly runActors = new Map<string, FeishuRunActorRecord>();
  private readonly inboundEvents = new Map<string, FeishuInboundEventRecord>();
  private readonly conversations = new Map<string, FeishuConversationRecord>();
  private readonly conversationBySession = new Map<string, string>();
  private readonly outbox = new Map<string, FeishuOutboxRecord>();
  private readonly outboxByDedupe = new Map<string, string>();

  async createBindingCode(record: FeishuBindingCodeRecord): Promise<boolean> {
    feishuStoreValidators.bindingCodeRecord(record);
    if (this.bindingCodes.has(record.codeHash)) return false;
    this.bindingCodes.set(record.codeHash, clone(record));
    return true;
  }

  async replaceBindingCode(record: FeishuBindingCodeRecord): Promise<boolean> {
    feishuStoreValidators.bindingCodeRecord(record);
    if (
      this.bindingCodes.has(record.codeHash) ||
      [...this.bindingCodes.values()].some((item) => item.codeId === record.codeId)
    ) {
      return false;
    }
    for (const [hash, current] of this.bindingCodes) {
      if (
        !current.consumedAt &&
        current.enterpriseId === record.enterpriseId &&
        current.userId === record.userId
      ) {
        this.bindingCodes.set(hash, { ...current, consumedAt: record.createdAt });
      }
    }
    this.bindingCodes.set(record.codeHash, clone(record));
    return true;
  }

  async consumeBindingCode(codeHash: string, consumedAt: string): Promise<FeishuBindingCodeRecord | null> {
    feishuStoreValidators.bindingCodeConsume(codeHash, consumedAt);
    const current = this.bindingCodes.get(codeHash);
    if (!current || current.consumedAt || current.expiresAt <= consumedAt) return null;
    const consumed = { ...current, consumedAt };
    this.bindingCodes.set(codeHash, consumed);
    return clone(consumed);
  }

  async revokeBindingCode(codeId: string, enterpriseId: string, revokedAt: string): Promise<boolean> {
    feishuStoreValidators.bindingCodeRevoke(codeId, enterpriseId, revokedAt);
    for (const [hash, record] of this.bindingCodes) {
      if (record.codeId !== codeId || record.enterpriseId !== enterpriseId || record.consumedAt) continue;
      this.bindingCodes.set(hash, { ...record, consumedAt: revokedAt });
      return true;
    }
    return false;
  }

  async consumeBindingCodeAndCreateUserBinding(
    input: ConsumeBindingCodeAndCreateUserBindingInput
  ): Promise<FeishuUserBindingRecord | null> {
    feishuStoreValidators.bindingCodeAndUserBinding(input);
    const code = this.bindingCodes.get(input.codeHash);
    if (!code || code.consumedAt || code.expiresAt <= input.consumedAt) return null;

    const record: FeishuUserBindingRecord = {
      ...input.binding,
      userId: code.userId,
      username: code.username,
      enterpriseId: code.enterpriseId,
      rolesSnapshot: [...code.rolesSnapshot],
      status: "active",
      ...(code.teamName ? { teamName: code.teamName } : {}),
      ...(code.regionName ? { regionName: code.regionName } : {}),
    };
    feishuStoreValidators.userBindingRecord(record);
    const identity = bindingIdentity(record.tenantKey, record.openId);
    const user = bindingUser(record.enterpriseId, record.userId);
    const identityBindingId = this.bindingByIdentity.get(identity);
    const userBindingId = this.bindingByUser.get(user);
    if (identityBindingId || userBindingId) {
      if (!identityBindingId || identityBindingId !== userBindingId) return null;
      const existing = this.bindings.get(identityBindingId);
      if (!existing || existing.status !== "disabled") return null;
      if (
        existing.tenantKey !== record.tenantKey ||
        existing.openId !== record.openId ||
        existing.enterpriseId !== record.enterpriseId ||
        existing.userId !== record.userId ||
        (record.bindingId !== identityBindingId &&
          this.bindings.has(record.bindingId))
      ) {
        return null;
      }

      this.bindingCodes.set(input.codeHash, {
        ...code,
        consumedAt: input.consumedAt,
      });
      this.bindings.delete(identityBindingId);
      this.bindings.set(record.bindingId, clone(record));
      this.bindingByIdentity.set(identity, record.bindingId);
      this.bindingByUser.set(user, record.bindingId);
      return clone(record);
    }
    if (this.bindings.has(record.bindingId)) return null;

    this.bindingCodes.set(input.codeHash, { ...code, consumedAt: input.consumedAt });
    this.bindings.set(record.bindingId, clone(record));
    this.bindingByIdentity.set(identity, record.bindingId);
    this.bindingByUser.set(user, record.bindingId);
    return clone(record);
  }

  async createUserBinding(record: FeishuUserBindingRecord): Promise<boolean> {
    feishuStoreValidators.userBindingRecord(record);
    const identity = bindingIdentity(record.tenantKey, record.openId);
    const user = bindingUser(record.enterpriseId, record.userId);
    if (this.bindings.has(record.bindingId) || this.bindingByIdentity.has(identity) || this.bindingByUser.has(user)) {
      return false;
    }
    this.bindings.set(record.bindingId, clone(record));
    this.bindingByIdentity.set(identity, record.bindingId);
    this.bindingByUser.set(user, record.bindingId);
    return true;
  }

  async getUserBindingByFeishu(tenantKey: FeishuTenantKey, openId: FeishuOpenId): Promise<FeishuUserBindingRecord | null> {
    feishuStoreValidators.bindingLookup(tenantKey, openId);
    const id = this.bindingByIdentity.get(bindingIdentity(tenantKey, openId));
    return id ? clone(this.bindings.get(id) ?? null) : null;
  }

  async listUserBindings(enterpriseId: string, userId: string): Promise<FeishuUserBindingRecord[]> {
    feishuStoreValidators.bindingOwner(enterpriseId, userId);
    const id = this.bindingByUser.get(bindingUser(enterpriseId, userId));
    const record = id ? this.bindings.get(id) : undefined;
    return record ? [clone(record)] : [];
  }

  async listEnterpriseBindings(enterpriseId: string): Promise<FeishuUserBindingRecord[]> {
    assertInternalId(enterpriseId);
    return [...this.bindings.values()]
      .filter((record) => record.enterpriseId === enterpriseId)
      .map((record) => clone(record));
  }

  async disableUserBinding(input: DisableUserBindingInput): Promise<boolean> {
    feishuStoreValidators.disableBinding(input);
    const record = this.bindings.get(input.bindingId);
    if (!record || record.enterpriseId !== input.enterpriseId || record.userId !== input.userId) return false;
    if (record.status !== "disabled") {
      this.bindings.set(input.bindingId, { ...record, status: "disabled", updatedAt: input.updatedAt });
    }
    return true;
  }

  async disableEnterpriseBindings(enterpriseId: string, updatedAt: string): Promise<number> {
    assertInternalId(enterpriseId);
    assertUpdatedAt(updatedAt);
    let disabled = 0;
    for (const [bindingId, record] of this.bindings.entries()) {
      if (record.enterpriseId !== enterpriseId || record.status === "disabled") continue;
      this.bindings.set(bindingId, { ...record, status: "disabled", updatedAt });
      disabled += 1;
    }
    return disabled;
  }

  async createGroupPolicy(record: FeishuGroupPolicyRecord): Promise<boolean> {
    feishuStoreValidators.groupPolicyRecord(record);
    const chatKey = `${record.tenantKey}:${record.chatId}`;
    if (
      this.groupPolicies.has(record.policyId) ||
      this.groupPolicyByChat.has(chatKey) ||
      (record.status !== "revoked" &&
        [...this.groupPolicies.values()].some(
          (item) =>
            item.enterpriseId === record.enterpriseId && item.status !== "revoked"
        ))
    ) return false;
    this.groupPolicies.set(record.policyId, clone(record));
    this.groupPolicyByChat.set(chatKey, record.policyId);
    return true;
  }

  async getGroupPolicyByChat(tenantKey: string, chatId: string): Promise<FeishuGroupPolicyRecord | null> {
    const id = this.groupPolicyByChat.get(`${tenantKey}:${chatId}`);
    return id ? clone(this.groupPolicies.get(id) ?? null) : null;
  }

  async getGroupPolicy(policyId: string): Promise<FeishuGroupPolicyRecord | null> {
    return clone(this.groupPolicies.get(policyId) ?? null);
  }

  async listGroupPolicies(enterpriseId: string): Promise<FeishuGroupPolicyRecord[]> {
    assertInternalId(enterpriseId);
    return clone([...this.groupPolicies.values()].filter((item) => item.enterpriseId === enterpriseId));
  }

  async updateGroupPolicy(record: FeishuGroupPolicyRecord): Promise<boolean> {
    feishuStoreValidators.groupPolicyRecord(record);
    const current = this.groupPolicies.get(record.policyId);
    if (!current || current.enterpriseId !== record.enterpriseId) return false;
    if (
      record.status !== "revoked" &&
      [...this.groupPolicies.values()].some(
        (item) =>
          item.policyId !== record.policyId &&
          item.enterpriseId === record.enterpriseId &&
          item.status !== "revoked"
      )
    ) return false;
    this.groupPolicies.set(record.policyId, clone(record));
    return true;
  }

  async replaceGroupMemberGrants(policyId: string, records: FeishuGroupMemberGrantRecord[]): Promise<void> {
    for (const [id, record] of this.groupMemberGrants) {
      if (record.groupPolicyId === policyId) this.groupMemberGrants.delete(id);
    }
    for (const record of records) {
      feishuStoreValidators.groupMemberGrantRecord(record);
      if (record.groupPolicyId !== policyId) throw new Error("group_grant_policy_mismatch");
      this.groupMemberGrants.set(record.grantId, clone(record));
    }
  }

  async upsertGroupMemberGrant(record: FeishuGroupMemberGrantRecord): Promise<void> {
    feishuStoreValidators.groupMemberGrantRecord(record);
    for (const [id, current] of this.groupMemberGrants) {
      if (current.groupPolicyId === record.groupPolicyId && current.userId === record.userId) {
        this.groupMemberGrants.delete(id);
      }
    }
    this.groupMemberGrants.set(record.grantId, clone(record));
  }

  async listGroupMemberGrants(policyId: string): Promise<FeishuGroupMemberGrantRecord[]> {
    return clone([...this.groupMemberGrants.values()].filter((item) => item.groupPolicyId === policyId));
  }

  async getActiveGroupMemberGrant(policyId: string, userId: string, now: string): Promise<FeishuGroupMemberGrantRecord | null> {
    const item = [...this.groupMemberGrants.values()].find((record) =>
      record.groupPolicyId === policyId && record.userId === userId && record.status === "active" &&
      (!record.expiresAt || record.expiresAt > now));
    return clone(item ?? null);
  }

  async createRunActor(record: FeishuRunActorRecord): Promise<boolean> {
    feishuStoreValidators.runActorRecord(record);
    if (this.runActors.has(record.runId)) return false;
    this.runActors.set(record.runId, clone(record));
    return true;
  }

  async getRunActor(runId: string): Promise<FeishuRunActorRecord | null> {
    return clone(this.runActors.get(runId) ?? null);
  }

  async enqueueInboundEvent(record: FeishuInboundEventRecord): Promise<boolean> {
    feishuStoreValidators.inboundRecord(record);
    if (this.inboundEvents.has(record.eventId)) return false;
    this.inboundEvents.set(record.eventId, clone(record));
    return true;
  }

  async getInboundEvent(eventId: FeishuEventId): Promise<FeishuInboundEventRecord | null> {
    feishuStoreValidators.inboundEventId(eventId);
    return clone(this.inboundEvents.get(eventId) ?? null);
  }

  async leaseInboundEvents(options: LeaseWorkOptions): Promise<FeishuInboundEventRecord[]> {
    feishuStoreValidators.lease(options);
    if (options.maxAttempts !== undefined) {
      const exhausted = [...this.inboundEvents.values()]
        .filter(
          (record) =>
            record.status === "processing" &&
            record.attempts >= options.maxAttempts! &&
            Boolean(record.leaseUntil && record.leaseUntil <= options.now)
        )
        .sort((a, b) =>
          (a.leaseUntil ?? "").localeCompare(b.leaseUntil ?? "") ||
          a.createdAt.localeCompare(b.createdAt)
        )
        .slice(0, options.limit);
      for (const record of exhausted) {
        this.inboundEvents.set(record.eventId, {
          ...record,
          status: "failed",
          leaseUntil: undefined,
          lastError: FEISHU_INBOX_ATTEMPTS_EXHAUSTED,
          updatedAt: options.now,
        });
      }
    }
    const records = [...this.inboundEvents.values()]
      .filter(
        (record) =>
          (options.maxAttempts === undefined || record.attempts < options.maxAttempts) &&
          canLease(record.status, "processing", record.availableAt, record.leaseUntil, options.now)
      )
      .sort((a, b) => a.availableAt.localeCompare(b.availableAt) || a.createdAt.localeCompare(b.createdAt))
      .slice(0, options.limit)
      .map((record) => ({
        ...record,
        status: "processing" as const,
        attempts: record.attempts + 1,
        leaseUntil: options.leaseUntil,
        lastError: undefined,
        updatedAt: options.now,
      }));
    for (const record of records) this.inboundEvents.set(record.eventId, record);
    return clone(records);
  }

  async completeInboundEvent(
    appId: FeishuAppId,
    eventId: FeishuEventId,
    updatedAt: string,
    outcomeCode?: string
  ): Promise<boolean> {
    feishuStoreValidators.eventMutation(appId, eventId, updatedAt);
    const record = this.inboundEvents.get(eventId);
    if (!record || record.appId !== appId || record.status !== "processing") return false;
    this.inboundEvents.set(eventId, {
      ...record,
      status: "done",
      leaseUntil: undefined,
      lastError: outcomeCode,
      updatedAt,
    });
    return true;
  }

  async failInboundEvent(input: FailInboundEventInput): Promise<boolean> {
    feishuStoreValidators.failInbound(input);
    const record = this.inboundEvents.get(input.eventId);
    if (!record || record.appId !== input.appId || record.status !== "processing") return false;
    this.inboundEvents.set(input.eventId, {
      ...record,
      status: "failed",
      availableAt: input.availableAt,
      leaseUntil: undefined,
      lastError: input.lastError,
      updatedAt: input.updatedAt,
    });
    return true;
  }

  async createConversation(record: FeishuConversationRecord): Promise<boolean> {
    feishuStoreValidators.conversationRecord(record);
    const key = conversationKey(record);
    if (this.conversations.has(key) || this.conversationBySession.has(record.sessionId)) return false;
    this.conversations.set(key, clone(record));
    this.conversationBySession.set(record.sessionId, key);
    return true;
  }

  async getConversation(key: FeishuConversationKey): Promise<FeishuConversationRecord | null> {
    feishuStoreValidators.conversationKey(key);
    return clone(this.conversations.get(conversationKey(key)) ?? null);
  }

  async getConversationBySessionId(sessionId: string): Promise<FeishuConversationRecord | null> {
    feishuStoreValidators.sessionId(sessionId);
    const key = this.conversationBySession.get(sessionId);
    return key ? clone(this.conversations.get(key) ?? null) : null;
  }

  async listActiveConversations(limit: number): Promise<FeishuConversationRecord[]> {
    z.number().int().positive().max(1000).parse(limit);
    return clone(
      [...this.conversations.values()]
        .filter((conversation) => Boolean(conversation.activeRunId))
        .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))
        .slice(0, limit)
    );
  }

  async deleteConversation(
    key: FeishuConversationKey,
    expectedSessionId: string
  ): Promise<boolean> {
    feishuStoreValidators.conversationKey(key);
    feishuStoreValidators.sessionId(expectedSessionId);
    const mapKey = conversationKey(key);
    const record = this.conversations.get(mapKey);
    if (!record || record.sessionId !== expectedSessionId) return false;
    this.conversations.delete(mapKey);
    this.conversationBySession.delete(expectedSessionId);
    return true;
  }

  async updateConversation(key: FeishuConversationKey, patch: FeishuConversationPatch): Promise<boolean> {
    feishuStoreValidators.conversationKey(key);
    feishuStoreValidators.conversationPatch(patch);
    const mapKey = conversationKey(key);
    const record = this.conversations.get(mapKey);
    if (!record) return false;
    const next = { ...record, updatedAt: patch.updatedAt };
    if (patch.activeRunId !== undefined) next.activeRunId = patch.activeRunId ?? undefined;
    if (patch.cardId !== undefined) next.cardId = patch.cardId ?? undefined;
    if (patch.messageId !== undefined) next.messageId = patch.messageId ?? undefined;
    this.conversations.set(mapKey, next);
    return true;
  }

  async startConversationRun(input: StartConversationRunInput): Promise<boolean> {
    feishuStoreValidators.startConversationRun(input);
    const mapKey = conversationKey(input.key);
    const conversation = this.conversations.get(mapKey);
    if (
      !conversation ||
      (conversation.activeRunId && conversation.activeRunId !== input.runId) ||
      this.outbox.has(input.record.outboxId) ||
      this.outboxByDedupe.has(input.record.dedupeKey)
    ) {
      return Boolean(
        conversation?.activeRunId === input.runId &&
        this.outboxByDedupe.get(input.record.dedupeKey) === input.record.outboxId
      );
    }
    this.conversations.set(mapKey, {
      ...conversation,
      activeRunId: input.runId,
      cardId: undefined,
      messageId: undefined,
      cardSequence: 0,
      lastEventSequence: input.initialEventSequence ?? 0,
      updatedAt: input.record.updatedAt,
    });
    this.outbox.set(input.record.outboxId, clone(input.record));
    this.outboxByDedupe.set(input.record.dedupeKey, input.record.outboxId);
    return true;
  }

  async recordCardCreated(
    lease: OutboxLeaseIdentity,
    key: FeishuConversationKey,
    runId: string,
    cardId: string,
    updatedAt: string
  ): Promise<boolean> {
    feishuStoreValidators.outboxLease(lease);
    feishuStoreValidators.cardMutation(key, runId, cardId, updatedAt);
    const mapKey = conversationKey(key);
    const conversation = this.conversations.get(mapKey);
    const outbox = this.outbox.get(lease.outboxId);
    if (
      !conversation ||
      conversation.activeRunId !== runId ||
      !outbox ||
      outbox.status !== "sending" ||
      outbox.attempts !== lease.attempts ||
      outbox.leaseUntil !== lease.leaseUntil
    ) return false;
    if (conversation.cardId && conversation.cardId !== cardId) return false;
    this.conversations.set(mapKey, { ...conversation, cardId, updatedAt });
    return true;
  }

  async recordReplacementCardCreated(
    lease: OutboxLeaseIdentity,
    key: FeishuConversationKey,
    runId: string,
    cardId: string,
    updatedAt: string
  ): Promise<boolean> {
    feishuStoreValidators.outboxLease(lease);
    feishuStoreValidators.cardMutation(key, runId, cardId, updatedAt);
    const mapKey = conversationKey(key);
    const conversation = this.conversations.get(mapKey);
    const outbox = this.outbox.get(lease.outboxId);
    if (
      !conversation ||
      conversation.activeRunId !== runId ||
      !conversation.cardId ||
      !conversation.messageId ||
      !outbox ||
      outbox.status !== "sending" ||
      outbox.attempts !== lease.attempts ||
      outbox.leaseUntil !== lease.leaseUntil
    ) return false;
    this.conversations.set(mapKey, {
      ...conversation,
      cardId,
      messageId: undefined,
      updatedAt,
    });
    return true;
  }

  async completeCardCreate(
    lease: OutboxLeaseIdentity,
    key: FeishuConversationKey,
    runId: string,
    messageId: string,
    terminal: boolean,
    updatedAt: string
  ): Promise<boolean> {
    feishuStoreValidators.outboxLease(lease);
    feishuStoreValidators.outboxMutation(lease.outboxId, updatedAt);
    feishuStoreValidators.cardMutation(key, runId, messageId, updatedAt);
    const mapKey = conversationKey(key);
    const conversation = this.conversations.get(mapKey);
    const record = this.outbox.get(lease.outboxId);
    if (
      !conversation ||
      conversation.activeRunId !== runId ||
      !conversation.cardId ||
      !record ||
      record.status !== "sending" ||
      record.attempts !== lease.attempts ||
      record.leaseUntil !== lease.leaseUntil
    ) return false;
    this.conversations.set(mapKey, {
      ...conversation,
      messageId,
      activeRunId: terminal ? undefined : conversation.activeRunId,
      updatedAt,
    });
    this.outbox.set(lease.outboxId, {
      ...record,
      status: "sent",
      leaseUntil: undefined,
      lastError: undefined,
      updatedAt,
    });
    return true;
  }

  async completeCardUpdate(
    lease: OutboxLeaseIdentity,
    key: FeishuConversationKey,
    runId: string,
    terminal: boolean,
    updatedAt: string
  ): Promise<boolean> {
    feishuStoreValidators.outboxLease(lease);
    feishuStoreValidators.outboxMutation(lease.outboxId, updatedAt);
    feishuStoreValidators.conversationSequence(key, 0, updatedAt);
    feishuStoreValidators.runId(runId);
    const mapKey = conversationKey(key);
    const conversation = this.conversations.get(mapKey);
    const record = this.outbox.get(lease.outboxId);
    if (
      !conversation ||
      !record ||
      record.status !== "sending" ||
      record.attempts !== lease.attempts ||
      record.leaseUntil !== lease.leaseUntil
    ) return false;
    if (terminal && conversation.activeRunId !== runId) return false;
    this.outbox.set(lease.outboxId, {
      ...record,
      status: "sent",
      leaseUntil: undefined,
      lastError: undefined,
      updatedAt,
    });
    if (terminal) {
      this.conversations.set(mapKey, {
        ...conversation,
        activeRunId: undefined,
        updatedAt,
      });
    }
    return true;
  }

  async settleExhaustedCardDelivery(
    lease: OutboxLeaseIdentity,
    key: FeishuConversationKey,
    runId: string,
    terminal: boolean,
    updatedAt: string
  ): Promise<boolean> {
    feishuStoreValidators.outboxLease(lease);
    feishuStoreValidators.conversationSequence(key, 0, updatedAt);
    feishuStoreValidators.runId(runId);
    const record = this.outbox.get(lease.outboxId);
    if (
      !record ||
      record.status !== "sending" ||
      record.attempts !== lease.attempts ||
      record.leaseUntil !== lease.leaseUntil
    ) return false;
    const mapKey = conversationKey(key);
    const conversation = this.conversations.get(mapKey);
    if (terminal && conversation?.activeRunId !== runId) return false;
    this.outbox.set(lease.outboxId, {
      ...record,
      status: "sent",
      leaseUntil: undefined,
      lastError: FEISHU_OUTBOX_ATTEMPTS_EXHAUSTED,
      updatedAt,
    });
    if (terminal && conversation) {
      this.conversations.set(mapKey, {
        ...conversation,
        activeRunId: undefined,
        updatedAt,
      });
    }
    return true;
  }

  async allocateCardSequence(key: FeishuConversationKey, updatedAt: string): Promise<number | null> {
    feishuStoreValidators.conversationSequence(key, 0, updatedAt);
    const mapKey = conversationKey(key);
    const record = this.conversations.get(mapKey);
    if (!record) return null;
    const cardSequence = record.cardSequence + 1;
    this.conversations.set(mapKey, { ...record, cardSequence, updatedAt });
    return cardSequence;
  }

  async advanceLastEventSequence(key: FeishuConversationKey, sequence: number, updatedAt: string): Promise<boolean> {
    feishuStoreValidators.conversationSequence(key, sequence, updatedAt);
    const mapKey = conversationKey(key);
    const record = this.conversations.get(mapKey);
    if (!record || sequence <= record.lastEventSequence) return false;
    this.conversations.set(mapKey, { ...record, lastEventSequence: sequence, updatedAt });
    return true;
  }

  async enqueueConversationCardUpdate(
    input: EnqueueConversationCardUpdateInput
  ): Promise<number | null> {
    feishuStoreValidators.conversationCardUpdate(input);
    const mapKey = conversationKey(input.key);
    const conversation = this.conversations.get(mapKey);
    if (
      !conversation ||
      conversation.sessionId !== input.sessionId ||
      conversation.activeRunId !== input.runId ||
      input.eventSequence <= conversation.lastEventSequence ||
      this.outbox.has(input.record.outboxId) ||
      this.outboxByDedupe.has(input.record.dedupeKey)
    ) return null;

    const prefix = `card:${input.sessionId}:${input.runId}:event:`;
    const pending = [...this.outbox.values()].filter(
      (record) =>
        record.operation === "update_card" &&
        record.dedupeKey.startsWith(prefix) &&
        (record.status === "pending" || record.status === "failed")
    );
    const rotateCard =
      input.record.payload.rotate_card === true ||
      pending.some((record) => record.payload.rotate_card === true);
    const replaceCard =
      input.record.payload.replace_card === true ||
      (!rotateCard &&
        pending.some((record) => record.payload.replace_card === true));
    const previousSettledPayload = pending
      .map((record) => record.payload)
      .find((payload) => typeof payload.settled_card_content === "string");
    const nextAvailableAt = input.terminal || rotateCard
      ? input.now
      : pending.reduce(
          (earliest, record) =>
            record.availableAt < earliest ? record.availableAt : earliest,
          new Date(Date.parse(input.now) + input.intervalMs).toISOString()
        );
    for (const previous of pending) {
      this.outbox.set(previous.outboxId, {
        ...previous,
        status: "sent",
        leaseUntil: undefined,
        lastError: FEISHU_OUTBOX_SUPERSEDED,
        updatedAt: input.now,
      });
    }
    const sequence = conversation.cardSequence + 1;
    const record = {
      ...input.record,
      payload: {
        ...(previousSettledPayload
          ? {
              settled_approval: previousSettledPayload.settled_approval,
              settled_card_content: previousSettledPayload.settled_card_content,
              settled_card_summary: previousSettledPayload.settled_card_summary,
            }
          : {}),
        ...input.record.payload,
        ...(rotateCard ? { rotate_card: true } : {}),
        ...(replaceCard ? { replace_card: true } : {}),
      },
      target: {
        ...input.record.target,
        ...input.key,
        sessionId: input.sessionId,
        runId: input.runId,
      },
      sequence,
      availableAt: nextAvailableAt,
      updatedAt: input.now,
    };
    feishuStoreValidators.outboxRecord(record);
    this.conversations.set(mapKey, {
      ...conversation,
      cardSequence: sequence,
      lastEventSequence: input.eventSequence,
      updatedAt: input.now,
    });
    this.outbox.set(record.outboxId, clone(record));
    this.outboxByDedupe.set(record.dedupeKey, record.outboxId);
    return sequence;
  }

  async enqueueConversationCardRecovery(
    input: EnqueueConversationCardRecoveryInput
  ): Promise<number | null> {
    feishuStoreValidators.conversationCardRecovery(input);
    const mapKey = conversationKey(input.key);
    const conversation = this.conversations.get(mapKey);
    if (
      !conversation ||
      conversation.sessionId !== input.sessionId ||
      conversation.activeRunId !== input.runId ||
      conversation.lastEventSequence !== input.expectedEventSequence ||
      this.outbox.has(input.record.outboxId) ||
      this.outboxByDedupe.has(input.record.dedupeKey)
    ) return null;

    const sequence = conversation.cardSequence + 1;
    const record = {
      ...input.record,
      target: {
        ...input.record.target,
        ...input.key,
        sessionId: input.sessionId,
        runId: input.runId,
      },
      sequence,
      availableAt: input.now,
      updatedAt: input.now,
    };
    feishuStoreValidators.outboxRecord(record);
    this.conversations.set(mapKey, {
      ...conversation,
      cardSequence: sequence,
      updatedAt: input.now,
    });
    this.outbox.set(record.outboxId, clone(record));
    this.outboxByDedupe.set(record.dedupeKey, record.outboxId);
    return sequence;
  }

  async enqueueOutbox(record: FeishuOutboxRecord): Promise<boolean> {
    feishuStoreValidators.outboxRecord(record);
    if (this.outbox.has(record.outboxId) || this.outboxByDedupe.has(record.dedupeKey)) return false;
    this.outbox.set(record.outboxId, clone(record));
    this.outboxByDedupe.set(record.dedupeKey, record.outboxId);
    return true;
  }

  async getOutbox(outboxId: string): Promise<FeishuOutboxRecord | null> {
    feishuStoreValidators.outboxId(outboxId);
    return clone(this.outbox.get(outboxId) ?? null);
  }

  async getLatestCardOutbox(sessionId: string, runId: string): Promise<FeishuOutboxRecord | null> {
    feishuStoreValidators.sessionId(sessionId);
    feishuStoreValidators.runId(runId);
    const prefix = `card:${sessionId}:${runId}:`;
    const latest = [...this.outbox.values()]
      .filter((record) => record.dedupeKey.startsWith(prefix))
      .sort((a, b) => b.sequence - a.sequence || b.createdAt.localeCompare(a.createdAt))[0];
    return latest ? clone(latest) : null;
  }

  async leaseOutbox(options: LeaseWorkOptions): Promise<FeishuOutboxRecord[]> {
    feishuStoreValidators.lease(options);
    if (options.maxAttempts !== undefined) {
      for (const record of this.outbox.values()) {
        if (
          record.operation !== "update_card" ||
          record.attempts < options.maxAttempts ||
          !(
            record.status === "failed" ||
            (record.status === "sending" && Boolean(record.leaseUntil && record.leaseUntil <= options.now))
          )
        ) continue;
        const hasHigher = [...this.outbox.values()].some(
          (candidate) =>
            candidate.operation === "update_card" &&
            candidate.sequence > record.sequence &&
            candidate.status !== "sent" &&
            sameCardRun(candidate, record)
        );
        if (hasHigher) {
          this.outbox.set(record.outboxId, {
            ...record,
            status: "sent",
            leaseUntil: undefined,
            lastError: FEISHU_OUTBOX_SUPERSEDED,
            updatedAt: options.now,
          });
        }
      }
    }
    const leased: FeishuOutboxRecord[] = [];
    const candidates = [...this.outbox.values()]
      .filter(
        (record) =>
          (options.maxAttempts === undefined || record.attempts < options.maxAttempts) &&
          canLease(record.status, "sending", record.availableAt, record.leaseUntil, options.now)
      )
      .sort((a, b) => a.availableAt.localeCompare(b.availableAt) || a.createdAt.localeCompare(b.createdAt));
    for (const record of candidates) {
      if (leased.length >= options.limit) break;
      if (record.operation === "update_card") {
        const blocked = [...this.outbox.values()].some(
          (other) =>
            other.outboxId !== record.outboxId &&
            sameCardRun(other, record) &&
            other.status !== "sent" &&
            (other.operation === "create_card" ||
              (other.operation === "update_card" && other.sequence < record.sequence))
        );
        if (blocked) continue;
      }
      const next = {
        ...record,
        status: "sending" as const,
        attempts: record.attempts + 1,
        leaseUntil: options.leaseUntil,
        lastError: undefined,
        updatedAt: options.now,
      };
      this.outbox.set(record.outboxId, next);
      leased.push(next);
    }
    return clone(leased);
  }

  async completeOutbox(lease: OutboxLeaseIdentity, updatedAt: string): Promise<boolean> {
    feishuStoreValidators.outboxLease(lease);
    feishuStoreValidators.outboxMutation(lease.outboxId, updatedAt);
    const record = this.outbox.get(lease.outboxId);
    if (
      !record ||
      record.status !== "sending" ||
      record.attempts !== lease.attempts ||
      record.leaseUntil !== lease.leaseUntil
    ) return false;
    this.outbox.set(lease.outboxId, { ...record, status: "sent", leaseUntil: undefined, lastError: undefined, updatedAt });
    return true;
  }

  async failOutbox(input: FailOutboxInput): Promise<boolean> {
    feishuStoreValidators.failOutbox(input);
    const record = this.outbox.get(input.outboxId);
    if (
      !record ||
      record.status !== "sending" ||
      record.attempts !== input.attempts ||
      record.leaseUntil !== input.leaseUntil
    ) return false;
    this.outbox.set(input.outboxId, {
      ...record,
      status: "failed",
      availableAt: input.availableAt,
      leaseUntil: undefined,
      lastError: input.lastError,
      updatedAt: input.updatedAt,
    });
    return true;
  }
}

export function createInMemoryFeishuStore(): FeishuStore {
  return new InMemoryFeishuStore();
}
