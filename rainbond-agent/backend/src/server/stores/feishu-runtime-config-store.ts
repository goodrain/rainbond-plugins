export interface FeishuRuntimeConfigRecord {
  enterpriseId: string;
  enabled: boolean;
  appId: string;
  appSecretEncrypted: string;
  identitySnapshotTtlDays: number;
  configRevision: number;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface UpsertFeishuRuntimeConfigInput {
  enterpriseId: string;
  enabled: boolean;
  appId: string;
  appSecretEncrypted: string;
  identitySnapshotTtlDays?: number;
  expectedRevision: number;
  updatedBy: string;
  now?: string;
}

export interface FeishuRuntimeConfigStore {
  get(enterpriseId: string): Promise<FeishuRuntimeConfigRecord | null>;
  getLatest(): Promise<FeishuRuntimeConfigRecord | null>;
  upsert(
    input: UpsertFeishuRuntimeConfigInput
  ): Promise<FeishuRuntimeConfigRecord | null>;
  delete(enterpriseId: string, expectedRevision: number): Promise<boolean>;
}

function clone(record: FeishuRuntimeConfigRecord): FeishuRuntimeConfigRecord {
  return { ...record };
}

export class InMemoryFeishuRuntimeConfigStore
  implements FeishuRuntimeConfigStore
{
  private readonly records = new Map<string, FeishuRuntimeConfigRecord>();

  async get(enterpriseId: string): Promise<FeishuRuntimeConfigRecord | null> {
    const record = this.records.get(enterpriseId);
    return record ? clone(record) : null;
  }

  async getLatest(): Promise<FeishuRuntimeConfigRecord | null> {
    const records = [...this.records.values()].sort((left, right) =>
      left.updatedAt < right.updatedAt ? 1 : -1
    );
    return records[0] ? clone(records[0]) : null;
  }

  async upsert(
    input: UpsertFeishuRuntimeConfigInput
  ): Promise<FeishuRuntimeConfigRecord | null> {
    const existing = this.records.get(input.enterpriseId);
    const currentRevision = existing?.configRevision ?? 0;
    if (currentRevision !== input.expectedRevision) return null;
    const now = input.now ?? new Date().toISOString();
    const record: FeishuRuntimeConfigRecord = {
      enterpriseId: input.enterpriseId,
      enabled: input.enabled,
      appId: input.appId,
      appSecretEncrypted: input.appSecretEncrypted,
      identitySnapshotTtlDays:
        input.identitySnapshotTtlDays ?? existing?.identitySnapshotTtlDays ?? 1,
      configRevision: currentRevision + 1,
      createdBy: existing?.createdBy ?? input.updatedBy,
      updatedBy: input.updatedBy,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.records.set(input.enterpriseId, record);
    return clone(record);
  }

  async delete(enterpriseId: string, expectedRevision: number): Promise<boolean> {
    const existing = this.records.get(enterpriseId);
    if (!existing || existing.configRevision !== expectedRevision) return false;
    return this.records.delete(enterpriseId);
  }
}

export function createInMemoryFeishuRuntimeConfigStore(): FeishuRuntimeConfigStore {
  return new InMemoryFeishuRuntimeConfigStore();
}
