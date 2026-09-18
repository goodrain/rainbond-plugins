import type { Kysely, Selectable } from "kysely";
import type {
  CopilotFeishuRuntimeConfigTable,
  Database,
} from "../schema.js";
import type {
  FeishuRuntimeConfigRecord,
  FeishuRuntimeConfigStore,
  UpsertFeishuRuntimeConfigInput,
} from "../../stores/feishu-runtime-config-store.js";

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function rowToRecord(
  row: Selectable<CopilotFeishuRuntimeConfigTable>
): FeishuRuntimeConfigRecord {
  return {
    enterpriseId: row.enterprise_id,
    enabled: Boolean(row.enabled),
    appId: row.app_id,
    appSecretEncrypted: row.app_secret_encrypted,
    identitySnapshotTtlDays: Number(row.identity_snapshot_ttl_days),
    configRevision: Number(row.config_revision),
    createdBy: row.created_by,
    updatedBy: row.updated_by,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function isDuplicateKey(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === "object" &&
      "code" in error &&
      (error as { code?: unknown }).code === "ER_DUP_ENTRY"
  );
}

export class MysqlFeishuRuntimeConfigStore
  implements FeishuRuntimeConfigStore
{
  constructor(private readonly db: Kysely<Database>) {}

  async get(enterpriseId: string): Promise<FeishuRuntimeConfigRecord | null> {
    const row = await this.db
      .selectFrom("copilot_feishu_runtime_config")
      .selectAll()
      .where("enterprise_id", "=", enterpriseId)
      .executeTakeFirst();
    return row ? rowToRecord(row) : null;
  }

  async getLatest(): Promise<FeishuRuntimeConfigRecord | null> {
    const row = await this.db
      .selectFrom("copilot_feishu_runtime_config")
      .selectAll()
      .orderBy("updated_at", "desc")
      .executeTakeFirst();
    return row ? rowToRecord(row) : null;
  }

  async upsert(
    input: UpsertFeishuRuntimeConfigInput
  ): Promise<FeishuRuntimeConfigRecord | null> {
    const now = new Date(input.now ?? new Date().toISOString());
    if (input.expectedRevision === 0) {
      try {
        await this.db
          .insertInto("copilot_feishu_runtime_config")
          .values({
            enterprise_id: input.enterpriseId,
            enabled: input.enabled,
            app_id: input.appId,
            app_secret_encrypted: input.appSecretEncrypted,
            identity_snapshot_ttl_days: input.identitySnapshotTtlDays ?? 1,
            config_revision: 1,
            created_by: input.updatedBy,
            updated_by: input.updatedBy,
            created_at: now,
            updated_at: now,
          })
          .execute();
      } catch (error) {
        if (isDuplicateKey(error)) return null;
        throw error;
      }
      return this.get(input.enterpriseId);
    }

    const result = await this.db
      .updateTable("copilot_feishu_runtime_config")
      .set({
        enabled: input.enabled,
        app_id: input.appId,
        app_secret_encrypted: input.appSecretEncrypted,
        ...(input.identitySnapshotTtlDays !== undefined
          ? { identity_snapshot_ttl_days: input.identitySnapshotTtlDays }
          : {}),
        config_revision: input.expectedRevision + 1,
        updated_by: input.updatedBy,
        updated_at: now,
      })
      .where("enterprise_id", "=", input.enterpriseId)
      .where("config_revision", "=", input.expectedRevision)
      .executeTakeFirst();
    if (Number(result.numUpdatedRows) !== 1) return null;
    return this.get(input.enterpriseId);
  }

  async delete(enterpriseId: string, expectedRevision: number): Promise<boolean> {
    const result = await this.db
      .deleteFrom("copilot_feishu_runtime_config")
      .where("enterprise_id", "=", enterpriseId)
      .where("config_revision", "=", expectedRevision)
      .executeTakeFirst();
    return Number(result.numDeletedRows) === 1;
  }
}
