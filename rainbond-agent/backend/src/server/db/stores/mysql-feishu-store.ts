import type { Kysely, Selectable } from "kysely";
import type {
  CopilotFeishuBindingCodeTable,
  CopilotFeishuConversationTable,
  CopilotFeishuGroupMemberGrantTable,
  CopilotFeishuGroupPolicyTable,
  CopilotFeishuRunActorTable,
  CopilotFeishuInboundEventTable,
  CopilotFeishuOutboxTable,
  CopilotFeishuUserBindingTable,
  Database,
} from "../schema.js";
import type {
  DisableUserBindingInput,
  ConsumeBindingCodeAndCreateUserBindingInput,
  FailInboundEventInput,
  FailOutboxInput,
  FeishuBindingCodeRecord,
  FeishuConversationKey,
  FeishuConversationPatch,
  FeishuConversationRecord,
  FeishuGroupMemberGrantRecord,
  FeishuGroupPolicyRecord,
  FeishuRunActorRecord,
  FeishuInboundEventRecord,
  FeishuOutboxRecord,
  FeishuStore,
  FeishuUserBindingRecord,
  EnqueueConversationCardUpdateInput,
  EnqueueConversationCardRecoveryInput,
  LeaseWorkOptions,
  OutboxLeaseIdentity,
  StartConversationRunInput,
} from "../../stores/feishu-store.js";
import { feishuStoreValidators } from "../../stores/feishu-store.js";
import {
  FEISHU_INBOX_ATTEMPTS_EXHAUSTED,
  FEISHU_OUTBOX_ATTEMPTS_EXHAUSTED,
  FEISHU_OUTBOX_SUPERSEDED,
} from "../../stores/feishu-store.js";

function encodeJson(value: unknown): string {
  return JSON.stringify(value);
}

function decodeJson(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (typeof value === "string") {
    try {
      const decoded = JSON.parse(value);
      return decoded && typeof decoded === "object" && !Array.isArray(decoded)
        ? (decoded as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
  return {};
}

function decodeStringArray(value: unknown): string[] {
  let decoded = value;
  if (typeof value === "string") {
    try {
      decoded = JSON.parse(value);
    } catch {
      return [];
    }
  }
  return Array.isArray(decoded)
    ? decoded.filter((item): item is string => typeof item === "string")
    : [];
}

function toDate(value: string): Date {
  return new Date(value);
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function toOptionalIso(value: Date | string | null): string | undefined {
  return value == null ? undefined : toIso(value);
}

function isDuplicateKey(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === "object" &&
      "code" in error &&
      (error as { code?: unknown }).code === "ER_DUP_ENTRY"
  );
}

function isRetryableActiveSlotConflict(error: unknown): boolean {
  if (!isDuplicateKey(error) || !error || typeof error !== "object") return false;
  const message = "message" in error ? String((error as { message?: unknown }).message) : "";
  return message.includes("uk_feishu_binding_code_active");
}

function bindingCodeRowToRecord(
  row: Selectable<CopilotFeishuBindingCodeTable>
): FeishuBindingCodeRecord {
  return {
    codeId: row.code_id,
    codeHash: row.code_hash,
    tenantId: row.tenant_id,
    userId: row.user_id,
    username: row.username,
    enterpriseId: row.enterprise_id,
    rolesSnapshot: decodeStringArray(row.roles_snapshot),
    ...(row.team_name ? { teamName: row.team_name } : {}),
    ...(row.region_name ? { regionName: row.region_name } : {}),
    expiresAt: toIso(row.expires_at),
    consumedAt: toOptionalIso(row.consumed_at),
    createdAt: toIso(row.created_at),
  };
}

function bindingRowToRecord(
  row: Selectable<CopilotFeishuUserBindingTable>
): FeishuUserBindingRecord {
  return {
    bindingId: row.binding_id,
    tenantKey: row.tenant_key,
    openId: row.open_id,
    userId: row.user_id,
    username: row.username,
    enterpriseId: row.enterprise_id,
    rolesSnapshot: decodeStringArray(row.roles_snapshot),
    ...(row.team_name ? { teamName: row.team_name } : {}),
    ...(row.region_name ? { regionName: row.region_name } : {}),
    status: row.status,
    snapshotExpiresAt: toIso(row.snapshot_expires_at),
    boundAt: toIso(row.bound_at),
    updatedAt: toIso(row.updated_at),
  };
}

function groupPolicyRowToRecord(row: Selectable<CopilotFeishuGroupPolicyTable>): FeishuGroupPolicyRecord {
  return {
    policyId: row.policy_id,
    enterpriseId: row.enterprise_id,
    tenantKey: row.tenant_key,
    chatId: row.chat_id,
    displayName: row.display_name ?? undefined,
    status: row.status,
    grantMode: row.grant_mode,
    enabledByUserId: row.enabled_by_user_id,
    expiresAt: toOptionalIso(row.expires_at),
    revision: Number(row.revision),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function groupMemberGrantRowToRecord(row: Selectable<CopilotFeishuGroupMemberGrantTable>): FeishuGroupMemberGrantRecord {
  return {
    grantId: row.grant_id,
    groupPolicyId: row.group_policy_id,
    enterpriseId: row.enterprise_id,
    userId: row.user_id,
    bindingId: row.binding_id ?? undefined,
    status: row.status,
    grantedByUserId: row.granted_by_user_id,
    expiresAt: toOptionalIso(row.expires_at),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function runActorRowToRecord(row: Selectable<CopilotFeishuRunActorTable>): FeishuRunActorRecord {
  return {
    runId: row.run_id,
    sessionId: row.session_id,
    bindingId: row.binding_id,
    userId: row.user_id,
    openId: row.open_id,
    groupPolicyId: row.group_policy_id,
    memberGrantId: row.member_grant_id,
    delegatedByUserId: row.delegated_by_user_id,
    policyRevision: Number(row.policy_revision),
    authorizationMode: row.authorization_mode,
    createdAt: toIso(row.created_at),
  };
}

function inboundRowToRecord(
  row: Selectable<CopilotFeishuInboundEventTable>
): FeishuInboundEventRecord {
  return {
    appId: row.app_id,
    eventId: row.event_id,
    eventType: row.event_type as FeishuInboundEventRecord["eventType"],
    tenantKey: row.tenant_key,
    openId: row.open_id,
    chatId: row.chat_id,
    messageId: row.message_id,
    payload: decodeJson(row.payload),
    status: row.status,
    attempts: Number(row.attempts),
    availableAt: toIso(row.available_at),
    leaseUntil: toOptionalIso(row.lease_until),
    lastError: row.last_error ?? undefined,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function conversationRowToRecord(
  row: Selectable<CopilotFeishuConversationTable>
): FeishuConversationRecord {
  return {
    tenantKey: row.tenant_key,
    openId: row.open_id,
    chatId: row.chat_id,
    sessionId: row.session_id,
    activeRunId: row.active_run_id ?? undefined,
    cardId: row.card_id ?? undefined,
    messageId: row.message_id ?? undefined,
    cardSequence: Number(row.card_sequence),
    lastEventSequence: Number(row.last_event_sequence),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function outboxRowToRecord(
  row: Selectable<CopilotFeishuOutboxTable>
): FeishuOutboxRecord {
  return {
    outboxId: row.outbox_id,
    dedupeKey: row.dedupe_key,
    operation: row.operation,
    target: decodeJson(row.target),
    payload: decodeJson(row.payload),
    sequence: Number(row.sequence),
    status: row.status,
    attempts: Number(row.attempts),
    availableAt: toIso(row.available_at),
    leaseUntil: toOptionalIso(row.lease_until),
    lastError: row.last_error ?? undefined,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function outboxRecordToRow(record: FeishuOutboxRecord): {
  outbox_id: string;
  dedupe_key: string;
  operation: FeishuOutboxRecord["operation"];
  target: never;
  payload: never;
  sequence: number;
  status: FeishuOutboxRecord["status"];
  attempts: number;
  available_at: Date;
  lease_until: Date | null;
  last_error: string | null;
  created_at: Date;
  updated_at: Date;
} {
  return {
    outbox_id: record.outboxId,
    dedupe_key: record.dedupeKey,
    operation: record.operation,
    target: encodeJson(record.target) as never,
    payload: encodeJson(record.payload) as never,
    sequence: record.sequence,
    status: record.status,
    attempts: record.attempts,
    available_at: toDate(record.availableAt),
    lease_until: record.leaseUntil ? toDate(record.leaseUntil) : null,
    last_error: record.lastError ?? null,
    created_at: toDate(record.createdAt),
    updated_at: toDate(record.updatedAt),
  };
}

export class MysqlFeishuStore implements FeishuStore {
  constructor(private readonly db: Kysely<Database>) {}

  async createBindingCode(record: FeishuBindingCodeRecord): Promise<boolean> {
    feishuStoreValidators.bindingCodeRecord(record);
    try {
      await this.db
        .insertInto("copilot_feishu_binding_code")
        .values({
          code_id: record.codeId,
          code_hash: record.codeHash,
          tenant_id: record.tenantId,
          user_id: record.userId,
          username: record.username,
          enterprise_id: record.enterpriseId,
          team_name: record.teamName ?? null,
          active_slot: record.consumedAt ? null : 1,
          roles_snapshot: encodeJson(record.rolesSnapshot) as never,
          region_name: record.regionName ?? null,
          expires_at: toDate(record.expiresAt),
          consumed_at: record.consumedAt ? toDate(record.consumedAt) : null,
          created_at: toDate(record.createdAt),
        })
        .execute();
      return true;
    } catch (error) {
      if (isDuplicateKey(error)) return false;
      throw error;
    }
  }

  async replaceBindingCode(record: FeishuBindingCodeRecord): Promise<boolean> {
    feishuStoreValidators.bindingCodeRecord(record);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await this.db.transaction().execute(async (trx) => {
          await trx
            .updateTable("copilot_feishu_binding_code")
            .set({ consumed_at: toDate(record.createdAt), active_slot: null })
            .where("enterprise_id", "=", record.enterpriseId)
            .where("user_id", "=", record.userId)
            .where("active_slot", "=", 1)
            .execute();
          await trx
            .insertInto("copilot_feishu_binding_code")
            .values({
              code_id: record.codeId,
              code_hash: record.codeHash,
              tenant_id: record.tenantId,
              user_id: record.userId,
              username: record.username,
              enterprise_id: record.enterpriseId,
              team_name: record.teamName ?? null,
              active_slot: record.consumedAt ? null : 1,
              roles_snapshot: encodeJson(record.rolesSnapshot) as never,
              region_name: record.regionName ?? null,
              expires_at: toDate(record.expiresAt),
              consumed_at: record.consumedAt ? toDate(record.consumedAt) : null,
              created_at: toDate(record.createdAt),
            })
            .execute();
        });
        return true;
      } catch (error) {
        if (isRetryableActiveSlotConflict(error) && attempt < 2) continue;
        if (isDuplicateKey(error)) return false;
        throw error;
      }
    }
    return false;
  }

  async revokeBindingCode(codeId: string, enterpriseId: string, revokedAt: string): Promise<boolean> {
    feishuStoreValidators.bindingCodeRevoke(codeId, enterpriseId, revokedAt);
    const result = await this.db.updateTable("copilot_feishu_binding_code")
      .set({ consumed_at: toDate(revokedAt), active_slot: null })
      .where("code_id", "=", codeId).where("enterprise_id", "=", enterpriseId)
      .where("consumed_at", "is", null).executeTakeFirst();
    return Number(result.numUpdatedRows ?? 0) > 0;
  }

  async consumeBindingCode(codeHash: string, consumedAt: string): Promise<FeishuBindingCodeRecord | null> {
    feishuStoreValidators.bindingCodeConsume(codeHash, consumedAt);
    return this.db.transaction().execute(async (trx) => {
      const result = await trx
        .updateTable("copilot_feishu_binding_code")
        .set({ consumed_at: toDate(consumedAt), active_slot: null })
        .where("code_hash", "=", codeHash)
        .where("consumed_at", "is", null)
        .where("active_slot", "=", 1)
        .where("expires_at", ">", toDate(consumedAt))
        .executeTakeFirst();
      if (Number(result.numUpdatedRows ?? 0) === 0) return null;
      const row = await trx
        .selectFrom("copilot_feishu_binding_code")
        .selectAll()
        .where("code_hash", "=", codeHash)
        .executeTakeFirstOrThrow();
      return bindingCodeRowToRecord(row);
    });
  }

  async consumeBindingCodeAndCreateUserBinding(
    input: ConsumeBindingCodeAndCreateUserBindingInput
  ): Promise<FeishuUserBindingRecord | null> {
    feishuStoreValidators.bindingCodeAndUserBinding(input);
    try {
      return await this.db.transaction().execute(async (trx) => {
        const codeRow = await trx
          .selectFrom("copilot_feishu_binding_code")
          .selectAll()
          .where("code_hash", "=", input.codeHash)
          .where("consumed_at", "is", null)
          .where("active_slot", "=", 1)
          .where("expires_at", ">", toDate(input.consumedAt))
          .forUpdate()
          .executeTakeFirst();
        if (!codeRow) return null;

        const code = bindingCodeRowToRecord(codeRow);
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
        const identityRow = await trx
          .selectFrom("copilot_feishu_user_binding")
          .selectAll()
          .where("tenant_key", "=", record.tenantKey)
          .where("open_id", "=", record.openId)
          .forUpdate()
          .executeTakeFirst();
        const userRow = await trx
          .selectFrom("copilot_feishu_user_binding")
          .selectAll()
          .where("enterprise_id", "=", record.enterpriseId)
          .where("user_id", "=", record.userId)
          .forUpdate()
          .executeTakeFirst();
        const values = {
          binding_id: record.bindingId,
          tenant_key: record.tenantKey,
          open_id: record.openId,
          user_id: record.userId,
          username: record.username,
          enterprise_id: record.enterpriseId,
          team_name: record.teamName ?? null,
          roles_snapshot: encodeJson(record.rolesSnapshot) as never,
          region_name: record.regionName ?? null,
          status: record.status,
          snapshot_expires_at: toDate(record.snapshotExpiresAt),
          bound_at: toDate(record.boundAt),
          updated_at: toDate(record.updatedAt),
        };
        if (identityRow || userRow) {
          if (
            !identityRow ||
            !userRow ||
            identityRow.binding_id !== userRow.binding_id ||
            identityRow.status !== "disabled" ||
            identityRow.enterprise_id !== record.enterpriseId ||
            identityRow.user_id !== record.userId
          ) {
            return null;
          }
          await trx
            .updateTable("copilot_feishu_user_binding")
            .set(values)
            .where("binding_id", "=", identityRow.binding_id)
            .execute();
        } else {
          await trx
            .insertInto("copilot_feishu_user_binding")
            .values(values)
            .execute();
        }
        await trx
          .updateTable("copilot_feishu_binding_code")
          .set({ consumed_at: toDate(input.consumedAt), active_slot: null })
          .where("code_hash", "=", input.codeHash)
          .execute();
        return record;
      });
    } catch (error) {
      if (isDuplicateKey(error)) return null;
      throw error;
    }
  }

  async createUserBinding(record: FeishuUserBindingRecord): Promise<boolean> {
    feishuStoreValidators.userBindingRecord(record);
    try {
      await this.db
        .insertInto("copilot_feishu_user_binding")
        .values({
          binding_id: record.bindingId,
          tenant_key: record.tenantKey,
          open_id: record.openId,
          user_id: record.userId,
          username: record.username,
          enterprise_id: record.enterpriseId,
          team_name: record.teamName ?? null,
          roles_snapshot: encodeJson(record.rolesSnapshot) as never,
          region_name: record.regionName ?? null,
          status: record.status,
          snapshot_expires_at: toDate(record.snapshotExpiresAt),
          bound_at: toDate(record.boundAt),
          updated_at: toDate(record.updatedAt),
        })
        .execute();
      return true;
    } catch (error) {
      if (isDuplicateKey(error)) return false;
      throw error;
    }
  }

  async getUserBindingByFeishu(tenantKey: string, openId: string): Promise<FeishuUserBindingRecord | null> {
    feishuStoreValidators.bindingLookup(tenantKey, openId);
    const row = await this.db
      .selectFrom("copilot_feishu_user_binding")
      .selectAll()
      .where("tenant_key", "=", tenantKey)
      .where("open_id", "=", openId)
      .executeTakeFirst();
    return row ? bindingRowToRecord(row) : null;
  }

  async listUserBindings(enterpriseId: string, userId: string): Promise<FeishuUserBindingRecord[]> {
    feishuStoreValidators.bindingOwner(enterpriseId, userId);
    const rows = await this.db
      .selectFrom("copilot_feishu_user_binding")
      .selectAll()
      .where("enterprise_id", "=", enterpriseId)
      .where("user_id", "=", userId)
      .orderBy("bound_at", "desc")
      .execute();
    return rows.map(bindingRowToRecord);
  }

  async listEnterpriseBindings(enterpriseId: string): Promise<FeishuUserBindingRecord[]> {
    feishuStoreValidators.enterpriseId(enterpriseId);
    const rows = await this.db
      .selectFrom("copilot_feishu_user_binding")
      .selectAll()
      .where("enterprise_id", "=", enterpriseId)
      .orderBy("bound_at", "desc")
      .execute();
    return rows.map(bindingRowToRecord);
  }

  async disableUserBinding(input: DisableUserBindingInput): Promise<boolean> {
    feishuStoreValidators.disableBinding(input);
    const result = await this.db
      .updateTable("copilot_feishu_user_binding")
      .set({ status: "disabled", updated_at: toDate(input.updatedAt) })
      .where("binding_id", "=", input.bindingId)
      .where("enterprise_id", "=", input.enterpriseId)
      .where("user_id", "=", input.userId)
      .executeTakeFirst();
    if (Number(result.numUpdatedRows ?? 0) > 0) return true;
    const existing = await this.db
      .selectFrom("copilot_feishu_user_binding")
      .select("binding_id")
      .where("binding_id", "=", input.bindingId)
      .where("enterprise_id", "=", input.enterpriseId)
      .where("user_id", "=", input.userId)
      .executeTakeFirst();
    return Boolean(existing);
  }

  async disableEnterpriseBindings(enterpriseId: string, updatedAt: string): Promise<number> {
    feishuStoreValidators.enterpriseId(enterpriseId);
    feishuStoreValidators.updatedAt(updatedAt);
    const result = await this.db
      .updateTable("copilot_feishu_user_binding")
      .set({ status: "disabled", updated_at: toDate(updatedAt) })
      .where("enterprise_id", "=", enterpriseId)
      .where("status", "=", "active")
      .executeTakeFirst();
    return Number(result.numUpdatedRows ?? 0);
  }

  async createGroupPolicy(record: FeishuGroupPolicyRecord): Promise<boolean> {
    feishuStoreValidators.groupPolicyRecord(record);
    try {
      await this.db.insertInto("copilot_feishu_group_policy").values({
        policy_id: record.policyId,
        enterprise_id: record.enterpriseId,
        tenant_key: record.tenantKey,
        chat_id: record.chatId,
        display_name: record.displayName ?? null,
        status: record.status,
        grant_mode: record.grantMode,
        enabled_by_user_id: record.enabledByUserId,
        expires_at: record.expiresAt ? toDate(record.expiresAt) : null,
        revision: record.revision,
        created_at: toDate(record.createdAt),
        updated_at: toDate(record.updatedAt),
      }).execute();
      return true;
    } catch (error) {
      if (isDuplicateKey(error)) return false;
      throw error;
    }
  }

  async getGroupPolicyByChat(tenantKey: string, chatId: string): Promise<FeishuGroupPolicyRecord | null> {
    const row = await this.db.selectFrom("copilot_feishu_group_policy").selectAll()
      .where("tenant_key", "=", tenantKey).where("chat_id", "=", chatId).executeTakeFirst();
    return row ? groupPolicyRowToRecord(row) : null;
  }

  async getGroupPolicy(policyId: string): Promise<FeishuGroupPolicyRecord | null> {
    const row = await this.db.selectFrom("copilot_feishu_group_policy").selectAll()
      .where("policy_id", "=", policyId).executeTakeFirst();
    return row ? groupPolicyRowToRecord(row) : null;
  }

  async listGroupPolicies(enterpriseId: string): Promise<FeishuGroupPolicyRecord[]> {
    const rows = await this.db.selectFrom("copilot_feishu_group_policy").selectAll()
      .where("enterprise_id", "=", enterpriseId).orderBy("created_at", "desc").execute();
    return rows.map(groupPolicyRowToRecord);
  }

  async updateGroupPolicy(record: FeishuGroupPolicyRecord): Promise<boolean> {
    feishuStoreValidators.groupPolicyRecord(record);
    const result = await this.db.updateTable("copilot_feishu_group_policy").set({
      display_name: record.displayName ?? null,
      status: record.status,
      enabled_by_user_id: record.enabledByUserId,
      expires_at: record.expiresAt ? toDate(record.expiresAt) : null,
      revision: record.revision,
      updated_at: toDate(record.updatedAt),
    }).where("policy_id", "=", record.policyId).where("enterprise_id", "=", record.enterpriseId).executeTakeFirst();
    return Number(result.numUpdatedRows ?? 0) > 0;
  }

  async replaceGroupMemberGrants(policyId: string, records: FeishuGroupMemberGrantRecord[]): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      await trx.deleteFrom("copilot_feishu_group_member_grant").where("group_policy_id", "=", policyId).execute();
      if (!records.length) return;
      for (const record of records) feishuStoreValidators.groupMemberGrantRecord(record);
      await trx.insertInto("copilot_feishu_group_member_grant").values(records.map((record) => ({
        grant_id: record.grantId,
        group_policy_id: record.groupPolicyId,
        enterprise_id: record.enterpriseId,
        user_id: record.userId,
        binding_id: record.bindingId ?? null,
        status: record.status,
        granted_by_user_id: record.grantedByUserId,
        expires_at: record.expiresAt ? toDate(record.expiresAt) : null,
        created_at: toDate(record.createdAt),
        updated_at: toDate(record.updatedAt),
      }))).execute();
    });
  }

  async upsertGroupMemberGrant(record: FeishuGroupMemberGrantRecord): Promise<void> {
    feishuStoreValidators.groupMemberGrantRecord(record);
    const values = {
      grant_id: record.grantId,
      group_policy_id: record.groupPolicyId,
      enterprise_id: record.enterpriseId,
      user_id: record.userId,
      binding_id: record.bindingId ?? null,
      status: record.status,
      granted_by_user_id: record.grantedByUserId,
      expires_at: record.expiresAt ? toDate(record.expiresAt) : null,
      created_at: toDate(record.createdAt),
      updated_at: toDate(record.updatedAt),
    };
    await this.db.insertInto("copilot_feishu_group_member_grant")
      .values(values)
      .onDuplicateKeyUpdate({
        grant_id: values.grant_id,
        enterprise_id: values.enterprise_id,
        binding_id: values.binding_id,
        status: values.status,
        granted_by_user_id: values.granted_by_user_id,
        expires_at: values.expires_at,
        updated_at: values.updated_at,
      })
      .execute();
  }

  async listGroupMemberGrants(policyId: string): Promise<FeishuGroupMemberGrantRecord[]> {
    const rows = await this.db.selectFrom("copilot_feishu_group_member_grant").selectAll()
      .where("group_policy_id", "=", policyId).orderBy("created_at", "asc").execute();
    return rows.map(groupMemberGrantRowToRecord);
  }

  async getActiveGroupMemberGrant(policyId: string, userId: string, now: string): Promise<FeishuGroupMemberGrantRecord | null> {
    const row = await this.db.selectFrom("copilot_feishu_group_member_grant").selectAll()
      .where("group_policy_id", "=", policyId).where("user_id", "=", userId)
      .where("status", "=", "active").where((eb) => eb.or([
        eb("expires_at", "is", null), eb("expires_at", ">", toDate(now)),
      ])).executeTakeFirst();
    return row ? groupMemberGrantRowToRecord(row) : null;
  }

  async createRunActor(record: FeishuRunActorRecord): Promise<boolean> {
    feishuStoreValidators.runActorRecord(record);
    try {
      await this.db.insertInto("copilot_feishu_run_actor").values({
        run_id: record.runId,
        session_id: record.sessionId,
        binding_id: record.bindingId,
        user_id: record.userId,
        open_id: record.openId,
        group_policy_id: record.groupPolicyId,
        member_grant_id: record.memberGrantId,
        delegated_by_user_id: record.delegatedByUserId,
        policy_revision: record.policyRevision,
        authorization_mode: record.authorizationMode,
        created_at: toDate(record.createdAt),
      }).execute();
      return true;
    } catch (error) {
      if (isDuplicateKey(error)) return false;
      throw error;
    }
  }

  async getRunActor(runId: string): Promise<FeishuRunActorRecord | null> {
    const row = await this.db.selectFrom("copilot_feishu_run_actor").selectAll()
      .where("run_id", "=", runId).executeTakeFirst();
    return row ? runActorRowToRecord(row) : null;
  }

  async enqueueInboundEvent(record: FeishuInboundEventRecord): Promise<boolean> {
    feishuStoreValidators.inboundRecord(record);
    try {
      await this.db
        .insertInto("copilot_feishu_inbound_event")
        .values({
          app_id: record.appId,
          event_id: record.eventId,
          event_type: record.eventType,
          tenant_key: record.tenantKey,
          open_id: record.openId,
          chat_id: record.chatId,
          message_id: record.messageId,
          payload: encodeJson(record.payload) as never,
          status: record.status,
          attempts: record.attempts,
          available_at: toDate(record.availableAt),
          lease_until: record.leaseUntil ? toDate(record.leaseUntil) : null,
          last_error: record.lastError ?? null,
          created_at: toDate(record.createdAt),
          updated_at: toDate(record.updatedAt),
        })
        .execute();
      return true;
    } catch (error) {
      if (isDuplicateKey(error)) return false;
      throw error;
    }
  }

  async getInboundEvent(eventId: string): Promise<FeishuInboundEventRecord | null> {
    feishuStoreValidators.inboundEventId(eventId);
    const row = await this.db
      .selectFrom("copilot_feishu_inbound_event")
      .selectAll()
      .where("event_id", "=", eventId)
      .executeTakeFirst();
    return row ? inboundRowToRecord(row) : null;
  }

  async leaseInboundEvents(options: LeaseWorkOptions): Promise<FeishuInboundEventRecord[]> {
    feishuStoreValidators.lease(options);
    return this.db.transaction().execute(async (trx) => {
      if (options.maxAttempts !== undefined) {
        const exhausted = await trx
          .selectFrom("copilot_feishu_inbound_event")
          .select("event_id")
          .where("status", "=", "processing")
          .where("lease_until", "<=", toDate(options.now))
          .where("attempts", ">=", options.maxAttempts)
          .orderBy("lease_until", "asc")
          .orderBy("created_at", "asc")
          .limit(options.limit)
          .forUpdate()
          .skipLocked()
          .execute();
        const exhaustedIds = exhausted.map((row) => row.event_id);
        if (exhaustedIds.length > 0) {
          await trx
            .updateTable("copilot_feishu_inbound_event")
            .set({
              status: "failed",
              lease_until: null,
              last_error: FEISHU_INBOX_ATTEMPTS_EXHAUSTED,
              updated_at: toDate(options.now),
            })
            .where("event_id", "in", exhaustedIds)
            .execute();
        }
      }
      const available = await trx
        .selectFrom("copilot_feishu_inbound_event")
        .select(["event_id"])
        .where("status", "in", ["pending", "failed"])
        .where("available_at", "<=", toDate(options.now))
        .$if(options.maxAttempts !== undefined, (query) =>
          query.where("attempts", "<", options.maxAttempts!)
        )
        .orderBy("available_at", "asc")
        .orderBy("created_at", "asc")
        .limit(options.limit)
        .forUpdate()
        .skipLocked()
        .execute();
      const remaining = options.limit - available.length;
      const expired = remaining > 0
        ? await trx
            .selectFrom("copilot_feishu_inbound_event")
            .select(["event_id"])
            .where("status", "=", "processing")
            .where("lease_until", "<=", toDate(options.now))
            .$if(options.maxAttempts !== undefined, (query) =>
              query.where("attempts", "<", options.maxAttempts!)
            )
            .orderBy("lease_until", "asc")
            .limit(remaining)
            .forUpdate()
            .skipLocked()
            .execute()
        : [];
      const ids = [...available, ...expired].map((row) => row.event_id);
      if (ids.length === 0) return [];
      await trx
        .updateTable("copilot_feishu_inbound_event")
        .set((eb) => ({
          status: "processing",
          attempts: eb("attempts", "+", 1),
          lease_until: toDate(options.leaseUntil),
          last_error: null,
          updated_at: toDate(options.now),
        }))
        .where("event_id", "in", ids)
        .execute();
      const rows = await trx
        .selectFrom("copilot_feishu_inbound_event")
        .selectAll()
        .where("event_id", "in", ids)
        .execute();
      const byId = new Map(rows.map((row) => [row.event_id, inboundRowToRecord(row)]));
      return ids.flatMap((id) => {
        const record = byId.get(id);
        return record ? [record] : [];
      });
    });
  }

  async completeInboundEvent(
    appId: string,
    eventId: string,
    updatedAt: string,
    outcomeCode?: string
  ): Promise<boolean> {
    feishuStoreValidators.eventMutation(appId, eventId, updatedAt);
    const result = await this.db
      .updateTable("copilot_feishu_inbound_event")
      .set({
        status: "done",
        lease_until: null,
        last_error: outcomeCode ?? null,
        updated_at: toDate(updatedAt),
      })
      .where("app_id", "=", appId)
      .where("event_id", "=", eventId)
      .where("status", "=", "processing")
      .executeTakeFirst();
    return Number(result.numUpdatedRows ?? 0) > 0;
  }

  async failInboundEvent(input: FailInboundEventInput): Promise<boolean> {
    feishuStoreValidators.failInbound(input);
    const result = await this.db
      .updateTable("copilot_feishu_inbound_event")
      .set({
        status: "failed",
        available_at: toDate(input.availableAt),
        lease_until: null,
        last_error: input.lastError,
        updated_at: toDate(input.updatedAt),
      })
      .where("app_id", "=", input.appId)
      .where("event_id", "=", input.eventId)
      .where("status", "=", "processing")
      .executeTakeFirst();
    return Number(result.numUpdatedRows ?? 0) > 0;
  }

  async createConversation(record: FeishuConversationRecord): Promise<boolean> {
    feishuStoreValidators.conversationRecord(record);
    try {
      await this.db
        .insertInto("copilot_feishu_conversation")
        .values({
          tenant_key: record.tenantKey,
          open_id: record.openId,
          chat_id: record.chatId,
          session_id: record.sessionId,
          active_run_id: record.activeRunId ?? null,
          card_id: record.cardId ?? null,
          message_id: record.messageId ?? null,
          card_sequence: record.cardSequence,
          last_event_sequence: record.lastEventSequence,
          created_at: toDate(record.createdAt),
          updated_at: toDate(record.updatedAt),
        })
        .execute();
      return true;
    } catch (error) {
      if (isDuplicateKey(error)) return false;
      throw error;
    }
  }

  async getConversation(key: FeishuConversationKey): Promise<FeishuConversationRecord | null> {
    feishuStoreValidators.conversationKey(key);
    const row = await this.db
      .selectFrom("copilot_feishu_conversation")
      .selectAll()
      .where("tenant_key", "=", key.tenantKey)
      .where("open_id", "=", key.openId)
      .where("chat_id", "=", key.chatId)
      .executeTakeFirst();
    return row ? conversationRowToRecord(row) : null;
  }

  async getConversationBySessionId(sessionId: string): Promise<FeishuConversationRecord | null> {
    feishuStoreValidators.sessionId(sessionId);
    const row = await this.db
      .selectFrom("copilot_feishu_conversation")
      .selectAll()
      .where("session_id", "=", sessionId)
      .executeTakeFirst();
    return row ? conversationRowToRecord(row) : null;
  }

  async listActiveConversations(limit: number): Promise<FeishuConversationRecord[]> {
    if (!Number.isInteger(limit) || limit <= 0 || limit > 1000) {
      throw new Error("active conversation limit must be between 1 and 1000");
    }
    const rows = await this.db
      .selectFrom("copilot_feishu_conversation")
      .selectAll()
      .where("active_run_id", "is not", null)
      .orderBy("updated_at", "asc")
      .limit(limit)
      .execute();
    return rows.map(conversationRowToRecord);
  }

  async deleteConversation(
    key: FeishuConversationKey,
    expectedSessionId: string
  ): Promise<boolean> {
    feishuStoreValidators.conversationKey(key);
    feishuStoreValidators.sessionId(expectedSessionId);
    const result = await this.db
      .deleteFrom("copilot_feishu_conversation")
      .where("tenant_key", "=", key.tenantKey)
      .where("open_id", "=", key.openId)
      .where("chat_id", "=", key.chatId)
      .where("session_id", "=", expectedSessionId)
      .executeTakeFirst();
    return Number(result.numDeletedRows ?? 0) > 0;
  }

  async updateConversation(key: FeishuConversationKey, patch: FeishuConversationPatch): Promise<boolean> {
    feishuStoreValidators.conversationKey(key);
    feishuStoreValidators.conversationPatch(patch);
    const values: Record<string, Date | string | null> = {
      updated_at: toDate(patch.updatedAt),
    };
    if (patch.activeRunId !== undefined) values.active_run_id = patch.activeRunId;
    if (patch.cardId !== undefined) values.card_id = patch.cardId;
    if (patch.messageId !== undefined) values.message_id = patch.messageId;
    const result = await this.db
      .updateTable("copilot_feishu_conversation")
      .set(values as never)
      .where("tenant_key", "=", key.tenantKey)
      .where("open_id", "=", key.openId)
      .where("chat_id", "=", key.chatId)
      .executeTakeFirst();
    return Number(result.numUpdatedRows ?? 0) > 0;
  }

  async startConversationRun(input: StartConversationRunInput): Promise<boolean> {
    feishuStoreValidators.startConversationRun(input);
    try {
      return await this.db.transaction().execute(async (trx) => {
        const conversation = await trx
          .selectFrom("copilot_feishu_conversation")
          .select(["active_run_id"])
          .where("tenant_key", "=", input.key.tenantKey)
          .where("open_id", "=", input.key.openId)
          .where("chat_id", "=", input.key.chatId)
          .forUpdate()
          .executeTakeFirst();
        if (!conversation || (conversation.active_run_id && conversation.active_run_id !== input.runId)) {
          return false;
        }
        const duplicate = await trx
          .selectFrom("copilot_feishu_outbox")
          .select("outbox_id")
          .where((eb) =>
            eb.or([
              eb("outbox_id", "=", input.record.outboxId),
              eb("dedupe_key", "=", input.record.dedupeKey),
            ])
          )
          .executeTakeFirst();
        if (duplicate) {
          return Boolean(
            conversation.active_run_id === input.runId &&
            duplicate.outbox_id === input.record.outboxId
          );
        }
        await trx
          .updateTable("copilot_feishu_conversation")
          .set({
            active_run_id: input.runId,
            card_id: null,
            message_id: null,
            card_sequence: 0,
            last_event_sequence: input.initialEventSequence ?? 0,
            updated_at: toDate(input.record.updatedAt),
          })
          .where("tenant_key", "=", input.key.tenantKey)
          .where("open_id", "=", input.key.openId)
          .where("chat_id", "=", input.key.chatId)
          .execute();
        await trx
          .insertInto("copilot_feishu_outbox")
          .values(outboxRecordToRow(input.record))
          .execute();
        return true;
      });
    } catch (error) {
      if (isDuplicateKey(error)) return false;
      throw error;
    }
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
    const result = await this.db
      .updateTable("copilot_feishu_conversation")
      .set({ card_id: cardId, updated_at: toDate(updatedAt) })
      .where("tenant_key", "=", key.tenantKey)
      .where("open_id", "=", key.openId)
      .where("chat_id", "=", key.chatId)
      .where("active_run_id", "=", runId)
      .where((eb) => eb.or([eb("card_id", "is", null), eb("card_id", "=", cardId)]))
      .where(({ exists, selectFrom }) =>
        exists(
          selectFrom("copilot_feishu_outbox")
            .select("outbox_id")
            .where("outbox_id", "=", lease.outboxId)
            .where("status", "=", "sending")
            .where("attempts", "=", lease.attempts)
            .where("lease_until", "=", toDate(lease.leaseUntil))
        )
      )
      .executeTakeFirst();
    return Number(result.numUpdatedRows ?? 0) > 0;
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
    const result = await this.db
      .updateTable("copilot_feishu_conversation")
      .set({ card_id: cardId, message_id: null, updated_at: toDate(updatedAt) })
      .where("tenant_key", "=", key.tenantKey)
      .where("open_id", "=", key.openId)
      .where("chat_id", "=", key.chatId)
      .where("active_run_id", "=", runId)
      .where("card_id", "is not", null)
      .where("message_id", "is not", null)
      .where(({ exists, selectFrom }) =>
        exists(
          selectFrom("copilot_feishu_outbox")
            .select("outbox_id")
            .where("outbox_id", "=", lease.outboxId)
            .where("status", "=", "sending")
            .where("attempts", "=", lease.attempts)
            .where("lease_until", "=", toDate(lease.leaseUntil))
        )
      )
      .executeTakeFirst();
    return Number(result.numUpdatedRows ?? 0) > 0;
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
    return this.db.transaction().execute(async (trx) => {
      const conversation = await trx
        .selectFrom("copilot_feishu_conversation")
        .select("card_id")
        .where("tenant_key", "=", key.tenantKey)
        .where("open_id", "=", key.openId)
        .where("chat_id", "=", key.chatId)
        .where("active_run_id", "=", runId)
        .forUpdate()
        .executeTakeFirst();
      if (!conversation?.card_id) return false;
      const completed = await trx
        .updateTable("copilot_feishu_outbox")
        .set({ status: "sent", lease_until: null, last_error: null, updated_at: toDate(updatedAt) })
        .where("outbox_id", "=", lease.outboxId)
        .where("status", "=", "sending")
        .where("attempts", "=", lease.attempts)
        .where("lease_until", "=", toDate(lease.leaseUntil))
        .executeTakeFirst();
      if (Number(completed.numUpdatedRows ?? 0) === 0) return false;
      await trx
        .updateTable("copilot_feishu_conversation")
        .set({
          message_id: messageId,
          ...(terminal ? { active_run_id: null } : {}),
          updated_at: toDate(updatedAt),
        })
        .where("tenant_key", "=", key.tenantKey)
        .where("open_id", "=", key.openId)
        .where("chat_id", "=", key.chatId)
        .execute();
      return true;
    });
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
    return this.db.transaction().execute(async (trx) => {
      if (terminal) {
        const conversation = await trx
          .selectFrom("copilot_feishu_conversation")
          .select("active_run_id")
          .where("tenant_key", "=", key.tenantKey)
          .where("open_id", "=", key.openId)
          .where("chat_id", "=", key.chatId)
          .forUpdate()
          .executeTakeFirst();
        if (conversation?.active_run_id !== runId) return false;
      }
      const result = await trx
        .updateTable("copilot_feishu_outbox")
        .set({ status: "sent", lease_until: null, last_error: null, updated_at: toDate(updatedAt) })
        .where("outbox_id", "=", lease.outboxId)
        .where("status", "=", "sending")
        .where("attempts", "=", lease.attempts)
        .where("lease_until", "=", toDate(lease.leaseUntil))
        .executeTakeFirst();
      if (Number(result.numUpdatedRows ?? 0) === 0) return false;
      if (terminal) {
        await trx
          .updateTable("copilot_feishu_conversation")
          .set({ active_run_id: null, updated_at: toDate(updatedAt) })
          .where("tenant_key", "=", key.tenantKey)
          .where("open_id", "=", key.openId)
          .where("chat_id", "=", key.chatId)
          .where("active_run_id", "=", runId)
          .execute();
      }
      return true;
    });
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
    return this.db.transaction().execute(async (trx) => {
      if (terminal) {
        const conversation = await trx
          .selectFrom("copilot_feishu_conversation")
          .select("active_run_id")
          .where("tenant_key", "=", key.tenantKey)
          .where("open_id", "=", key.openId)
          .where("chat_id", "=", key.chatId)
          .forUpdate()
          .executeTakeFirst();
        if (conversation?.active_run_id !== runId) return false;
      }
      const settled = await trx
        .updateTable("copilot_feishu_outbox")
        .set({
          status: "sent",
          lease_until: null,
          last_error: FEISHU_OUTBOX_ATTEMPTS_EXHAUSTED,
          updated_at: toDate(updatedAt),
        })
        .where("outbox_id", "=", lease.outboxId)
        .where("status", "=", "sending")
        .where("attempts", "=", lease.attempts)
        .where("lease_until", "=", toDate(lease.leaseUntil))
        .executeTakeFirst();
      if (Number(settled.numUpdatedRows ?? 0) === 0) return false;
      if (terminal) {
        await trx
          .updateTable("copilot_feishu_conversation")
          .set({ active_run_id: null, updated_at: toDate(updatedAt) })
          .where("tenant_key", "=", key.tenantKey)
          .where("open_id", "=", key.openId)
          .where("chat_id", "=", key.chatId)
          .where("active_run_id", "=", runId)
          .execute();
      }
      return true;
    });
  }

  async allocateCardSequence(key: FeishuConversationKey, updatedAt: string): Promise<number | null> {
    feishuStoreValidators.conversationSequence(key, 0, updatedAt);
    return this.db.transaction().execute(async (trx) => {
      const row = await trx
        .selectFrom("copilot_feishu_conversation")
        .select("card_sequence")
        .where("tenant_key", "=", key.tenantKey)
        .where("open_id", "=", key.openId)
        .where("chat_id", "=", key.chatId)
        .forUpdate()
        .executeTakeFirst();
      if (!row) return null;
      const sequence = Number(row.card_sequence) + 1;
      await trx
        .updateTable("copilot_feishu_conversation")
        .set({ card_sequence: sequence, updated_at: toDate(updatedAt) })
        .where("tenant_key", "=", key.tenantKey)
        .where("open_id", "=", key.openId)
        .where("chat_id", "=", key.chatId)
        .execute();
      return sequence;
    });
  }

  async advanceLastEventSequence(key: FeishuConversationKey, sequence: number, updatedAt: string): Promise<boolean> {
    feishuStoreValidators.conversationSequence(key, sequence, updatedAt);
    const result = await this.db
      .updateTable("copilot_feishu_conversation")
      .set({ last_event_sequence: sequence, updated_at: toDate(updatedAt) })
      .where("tenant_key", "=", key.tenantKey)
      .where("open_id", "=", key.openId)
      .where("chat_id", "=", key.chatId)
      .where("last_event_sequence", "<", sequence)
      .executeTakeFirst();
    return Number(result.numUpdatedRows ?? 0) > 0;
  }

  async enqueueConversationCardUpdate(
    input: EnqueueConversationCardUpdateInput
  ): Promise<number | null> {
    feishuStoreValidators.conversationCardUpdate(input);
    try {
      return await this.db.transaction().execute(async (trx) => {
        const conversation = await trx
          .selectFrom("copilot_feishu_conversation")
          .select(["session_id", "active_run_id", "card_sequence", "last_event_sequence"])
          .where("tenant_key", "=", input.key.tenantKey)
          .where("open_id", "=", input.key.openId)
          .where("chat_id", "=", input.key.chatId)
          .forUpdate()
          .executeTakeFirst();
        if (
          !conversation ||
          conversation.session_id !== input.sessionId ||
          conversation.active_run_id !== input.runId ||
          input.eventSequence <= Number(conversation.last_event_sequence)
        ) return null;

        const prefix = `card:${input.sessionId}:${input.runId}:event:`;
        const candidates = await trx
          .selectFrom("copilot_feishu_outbox")
          .selectAll()
          .where("operation", "=", "update_card")
          .where("status", "in", ["pending", "failed"])
          .where("dedupe_key", "like", `${prefix}%`)
          .forUpdate()
          .execute();
        const fallback = new Date(Date.parse(input.now) + input.intervalMs).toISOString();
        const rotateCard =
          input.record.payload.rotate_card === true ||
          candidates.some((row) => decodeJson(row.payload).rotate_card === true);
        const replaceCard =
          input.record.payload.replace_card === true ||
          (!rotateCard &&
            candidates.some(
              (row) => decodeJson(row.payload).replace_card === true
            ));
        const previousSettledPayload = candidates
          .map((row) => decodeJson(row.payload))
          .find((payload) => typeof payload.settled_card_content === "string");
        const availableAt = input.terminal || rotateCard
          ? input.now
          : candidates.reduce(
              (earliest, row) => {
                const current = toIso(row.available_at);
                return current < earliest ? current : earliest;
              },
              fallback
            );
        if (candidates.length > 0) {
          await trx
            .updateTable("copilot_feishu_outbox")
            .set({
              status: "sent",
              lease_until: null,
              last_error: FEISHU_OUTBOX_SUPERSEDED,
              updated_at: toDate(input.now),
            })
            .where("outbox_id", "in", candidates.map((row) => row.outbox_id))
            .execute();
        }
        const sequence = Number(conversation.card_sequence) + 1;
        const record: FeishuOutboxRecord = {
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
          availableAt,
          updatedAt: input.now,
        };
        feishuStoreValidators.outboxRecord(record);
        await trx
          .updateTable("copilot_feishu_conversation")
          .set({
            card_sequence: sequence,
            last_event_sequence: input.eventSequence,
            updated_at: toDate(input.now),
          })
          .where("tenant_key", "=", input.key.tenantKey)
          .where("open_id", "=", input.key.openId)
          .where("chat_id", "=", input.key.chatId)
          .execute();
        await trx
          .insertInto("copilot_feishu_outbox")
          .values(outboxRecordToRow(record))
          .execute();
        return sequence;
      });
    } catch (error) {
      if (isDuplicateKey(error)) return null;
      throw error;
    }
  }

  async enqueueConversationCardRecovery(
    input: EnqueueConversationCardRecoveryInput
  ): Promise<number | null> {
    feishuStoreValidators.conversationCardRecovery(input);
    try {
      return await this.db.transaction().execute(async (trx) => {
        const conversation = await trx
          .selectFrom("copilot_feishu_conversation")
          .select(["session_id", "active_run_id", "card_sequence", "last_event_sequence"])
          .where("tenant_key", "=", input.key.tenantKey)
          .where("open_id", "=", input.key.openId)
          .where("chat_id", "=", input.key.chatId)
          .forUpdate()
          .executeTakeFirst();
        if (
          !conversation ||
          conversation.session_id !== input.sessionId ||
          conversation.active_run_id !== input.runId ||
          Number(conversation.last_event_sequence) !== input.expectedEventSequence
        ) return null;

        const sequence = Number(conversation.card_sequence) + 1;
        const record: FeishuOutboxRecord = {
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
        await trx
          .insertInto("copilot_feishu_outbox")
          .values(outboxRecordToRow(record))
          .execute();
        await trx
          .updateTable("copilot_feishu_conversation")
          .set({
            card_sequence: sequence,
            updated_at: toDate(input.now),
          })
          .where("tenant_key", "=", input.key.tenantKey)
          .where("open_id", "=", input.key.openId)
          .where("chat_id", "=", input.key.chatId)
          .execute();
        return sequence;
      });
    } catch (error) {
      if (isDuplicateKey(error)) return null;
      throw error;
    }
  }

  async enqueueOutbox(record: FeishuOutboxRecord): Promise<boolean> {
    feishuStoreValidators.outboxRecord(record);
    try {
      await this.db
        .insertInto("copilot_feishu_outbox")
        .values({
          outbox_id: record.outboxId,
          dedupe_key: record.dedupeKey,
          operation: record.operation,
          target: encodeJson(record.target) as never,
          payload: encodeJson(record.payload) as never,
          sequence: record.sequence,
          status: record.status,
          attempts: record.attempts,
          available_at: toDate(record.availableAt),
          lease_until: record.leaseUntil ? toDate(record.leaseUntil) : null,
          last_error: record.lastError ?? null,
          created_at: toDate(record.createdAt),
          updated_at: toDate(record.updatedAt),
        })
        .execute();
      return true;
    } catch (error) {
      if (isDuplicateKey(error)) return false;
      throw error;
    }
  }

  async getOutbox(outboxId: string): Promise<FeishuOutboxRecord | null> {
    feishuStoreValidators.outboxId(outboxId);
    const row = await this.db
      .selectFrom("copilot_feishu_outbox")
      .selectAll()
      .where("outbox_id", "=", outboxId)
      .executeTakeFirst();
    return row ? outboxRowToRecord(row) : null;
  }

  async getLatestCardOutbox(sessionId: string, runId: string): Promise<FeishuOutboxRecord | null> {
    feishuStoreValidators.sessionId(sessionId);
    feishuStoreValidators.runId(runId);
    const row = await this.db
      .selectFrom("copilot_feishu_outbox")
      .selectAll()
      .where("dedupe_key", "like", `card:${sessionId}:${runId}:%`)
      .orderBy("sequence", "desc")
      .orderBy("created_at", "desc")
      .executeTakeFirst();
    return row ? outboxRowToRecord(row) : null;
  }

  async leaseOutbox(options: LeaseWorkOptions): Promise<FeishuOutboxRecord[]> {
    feishuStoreValidators.lease(options);
    return this.db.transaction().execute(async (trx) => {
      if (options.maxAttempts !== undefined) {
        await trx
          .updateTable("copilot_feishu_outbox")
          .set({
            status: "failed",
            lease_until: null,
            last_error: FEISHU_OUTBOX_ATTEMPTS_EXHAUSTED,
            updated_at: toDate(options.now),
          })
          .where("status", "=", "sending")
          .where("lease_until", "<=", toDate(options.now))
          .where("attempts", ">=", options.maxAttempts)
          .execute();
      }
      const scanLimit = Math.min(100, Math.max(options.limit * 4, options.limit));
      const available = await trx
        .selectFrom("copilot_feishu_outbox")
        .selectAll()
        .where("status", "in", ["pending", "failed"])
        .where("available_at", "<=", toDate(options.now))
        .$if(options.maxAttempts !== undefined, (query) =>
          query.where("attempts", "<", options.maxAttempts!)
        )
        .orderBy("available_at", "asc")
        .orderBy("created_at", "asc")
        .limit(scanLimit)
        .forUpdate()
        .skipLocked()
        .execute();
      const expired = await trx
            .selectFrom("copilot_feishu_outbox")
            .selectAll()
            .where("status", "=", "sending")
            .where("lease_until", "<=", toDate(options.now))
            .$if(options.maxAttempts !== undefined, (query) =>
              query.where("attempts", "<", options.maxAttempts!)
            )
            .orderBy("lease_until", "asc")
            .limit(scanLimit)
            .forUpdate()
            .skipLocked()
            .execute();
      const candidates = [...available, ...expired]
        .sort((left, right) =>
          toIso(left.available_at).localeCompare(toIso(right.available_at)) ||
          toIso(left.created_at).localeCompare(toIso(right.created_at))
        );
      const ids: string[] = [];
      for (const row of candidates) {
        if (ids.length >= options.limit) break;
        if (row.operation === "update_card") {
          const target = decodeJson(row.target);
          const sessionId = typeof target.sessionId === "string" ? target.sessionId : "";
          const runId = typeof target.runId === "string" ? target.runId : "";
          if (sessionId && runId) {
            const prefix = `card:${sessionId}:${runId}:%`;
            if (options.maxAttempts !== undefined) {
              await trx
                .updateTable("copilot_feishu_outbox")
                .set({
                  status: "sent",
                  lease_until: null,
                  last_error: FEISHU_OUTBOX_SUPERSEDED,
                  updated_at: toDate(options.now),
                })
                .where("dedupe_key", "like", prefix)
                .where("operation", "=", "update_card")
                .where("sequence", "<", row.sequence)
                .where("status", "=", "failed")
                .where("attempts", ">=", options.maxAttempts)
                .execute();
            }
            const blocker = await trx
              .selectFrom("copilot_feishu_outbox")
              .select("outbox_id")
              .where("outbox_id", "!=", row.outbox_id)
              .where("dedupe_key", "like", prefix)
              .where("status", "!=", "sent")
              .where((eb) =>
                eb.or([
                  eb("operation", "=", "create_card"),
                  eb.and([
                    eb("operation", "=", "update_card"),
                    eb("sequence", "<", row.sequence),
                  ]),
                ])
              )
              .forUpdate()
              .executeTakeFirst();
            if (blocker) continue;
          }
        }
        ids.push(row.outbox_id);
      }
      if (ids.length === 0) return [];
      await trx
        .updateTable("copilot_feishu_outbox")
        .set((eb) => ({
          status: "sending",
          attempts: eb("attempts", "+", 1),
          lease_until: toDate(options.leaseUntil),
          last_error: null,
          updated_at: toDate(options.now),
        }))
        .where("outbox_id", "in", ids)
        .execute();
      const rows = await trx
        .selectFrom("copilot_feishu_outbox")
        .selectAll()
        .where("outbox_id", "in", ids)
        .execute();
      const byId = new Map(rows.map((row) => [row.outbox_id, outboxRowToRecord(row)]));
      return ids.flatMap((id) => {
        const record = byId.get(id);
        return record ? [record] : [];
      });
    });
  }

  async completeOutbox(lease: OutboxLeaseIdentity, updatedAt: string): Promise<boolean> {
    feishuStoreValidators.outboxLease(lease);
    feishuStoreValidators.outboxMutation(lease.outboxId, updatedAt);
    const result = await this.db
      .updateTable("copilot_feishu_outbox")
      .set({ status: "sent", lease_until: null, last_error: null, updated_at: toDate(updatedAt) })
      .where("outbox_id", "=", lease.outboxId)
      .where("status", "=", "sending")
      .where("attempts", "=", lease.attempts)
      .where("lease_until", "=", toDate(lease.leaseUntil))
      .executeTakeFirst();
    return Number(result.numUpdatedRows ?? 0) > 0;
  }

  async failOutbox(input: FailOutboxInput): Promise<boolean> {
    feishuStoreValidators.failOutbox(input);
    const result = await this.db
      .updateTable("copilot_feishu_outbox")
      .set({
        status: "failed",
        available_at: toDate(input.availableAt),
        lease_until: null,
        last_error: input.lastError,
        updated_at: toDate(input.updatedAt),
      })
      .where("outbox_id", "=", input.outboxId)
      .where("status", "=", "sending")
      .where("attempts", "=", input.attempts)
      .where("lease_until", "=", toDate(input.leaseUntil))
      .executeTakeFirst();
    return Number(result.numUpdatedRows ?? 0) > 0;
  }
}
