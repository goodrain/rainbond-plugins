import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { RequestActor } from "../../../shared/types.js";
import type {
  FeishuGroupMemberGrantRecord,
  FeishuGroupPolicyRecord,
  FeishuStore,
  FeishuUserBindingRecord,
} from "../../stores/feishu-store.js";
import { FeishuBindingError } from "./binding-service.js";

const idSchema = z.string().min(1).max(64);
const memberIdsSchema = z.array(idSchema).max(200).transform((items) => [...new Set(items)]);

export interface GroupAuthorizationServiceOptions {
  store: FeishuStore;
  now?: () => Date;
  randomId?: () => string;
  resolveEmployee?: (actor: RequestActor, userId: string) => Promise<{
    userId: string;
    enterpriseId: string;
  } | null>;
}

export interface FeishuGroupNotificationReadiness {
  notification_ready: boolean;
  notification_reason: string | null;
  group?: Pick<
    FeishuGroupPolicyRecord,
    "policyId" | "chatId" | "displayName" | "status" | "expiresAt"
  >;
}

export class GroupAuthorizationService {
  private readonly now: () => Date;
  private readonly randomId: () => string;

  constructor(private readonly options: GroupAuthorizationServiceOptions) {
    this.now = options.now ?? (() => new Date());
    this.randomId = options.randomId ?? randomUUID;
  }

  async registerPending(actor: RequestActor, tenantKey: string, chatId: string): Promise<FeishuGroupPolicyRecord> {
    assertAdmin(actor);
    return this.registerPendingForIdentity({
      enterpriseId: actor.enterpriseId!,
      userId: actor.userId,
      tenantKey,
      chatId,
    });
  }

  async registerPendingFromBinding(
    binding: FeishuUserBindingRecord,
    chatId: string
  ): Promise<FeishuGroupPolicyRecord> {
    assertFeishuAdminBinding(binding, this.now());
    return this.registerPendingForIdentity({
      enterpriseId: binding.enterpriseId,
      userId: binding.userId,
      tenantKey: binding.tenantKey,
      chatId,
    });
  }

  private async registerPendingForIdentity(input: {
    enterpriseId: string;
    userId: string;
    tenantKey: string;
    chatId: string;
  }): Promise<FeishuGroupPolicyRecord> {
    const current = await this.options.store.getGroupPolicyByChat(input.tenantKey, input.chatId);
    if (current) {
      if (current.enterpriseId !== input.enterpriseId) throw forbidden();
      return current;
    }
    const enterprisePolicies = await this.options.store.listGroupPolicies(input.enterpriseId);
    if (enterprisePolicies.some((policy) => policy.status !== "revoked")) {
      throw groupLimitReached();
    }
    const timestamp = this.now().toISOString();
    const record: FeishuGroupPolicyRecord = {
      policyId: this.randomId(),
      enterpriseId: input.enterpriseId,
      tenantKey: input.tenantKey,
      chatId: input.chatId,
      status: "pending",
      grantMode: "enterprise_admin_equivalent",
      enabledByUserId: input.userId,
      revision: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    if (!(await this.options.store.createGroupPolicy(record))) {
      const winner = await this.options.store.getGroupPolicyByChat(input.tenantKey, input.chatId);
      if (winner?.enterpriseId === input.enterpriseId) return winner;
      const currentEnterprisePolicy = (
        await this.options.store.listGroupPolicies(input.enterpriseId)
      ).find((policy) => policy.status !== "revoked");
      if (currentEnterprisePolicy) {
        throw groupLimitReached();
      }
      throw new FeishuBindingError("Unable to register group", "group_conflict", 409);
    }
    return record;
  }

  async getNotificationReadiness(
    enterpriseId: string,
    expected?: { policyId: string; chatId: string }
  ): Promise<FeishuGroupNotificationReadiness> {
    const policy = expected
      ? await this.options.store.getGroupPolicy(expected.policyId)
      : (await this.options.store.listGroupPolicies(enterpriseId)).find(
          (item) => item.status !== "revoked"
        ) ?? null;
    if (!policy || policy.enterpriseId !== enterpriseId) {
      return {
        notification_ready: false,
        notification_reason: expected
          ? "feishu_group_revoked"
          : "feishu_group_missing",
      };
    }
    const group = {
      policyId: policy.policyId,
      chatId: policy.chatId,
      displayName: policy.displayName,
      status: policy.status,
      expiresAt: policy.expiresAt,
    };
    if (expected && policy.chatId !== expected.chatId) {
      return {
        notification_ready: false,
        notification_reason: "feishu_group_revoked",
        group,
      };
    }
    if (policy.status !== "active") {
      return {
        notification_ready: false,
        notification_reason: `feishu_group_${policy.status}`,
        group,
      };
    }
    if (policy.expiresAt && policy.expiresAt <= this.now().toISOString()) {
      return {
        notification_ready: false,
        notification_reason: "feishu_group_expired",
        group,
      };
    }
    return {
      notification_ready: true,
      notification_reason: null,
      group,
    };
  }

  async list(actor: RequestActor): Promise<Array<FeishuGroupPolicyRecord & { members: FeishuGroupMemberGrantRecord[] }>> {
    assertAdmin(actor);
    const policies = await this.options.store.listGroupPolicies(actor.enterpriseId!);
    return Promise.all(policies.map(async (policy) => ({
      ...policy,
      members: await this.options.store.listGroupMemberGrants(policy.policyId),
    })));
  }

  async configure(actor: RequestActor, policyId: string, input: {
    status: "active" | "disabled" | "revoked";
    memberUserIds: string[];
    expiresAt?: string;
  }): Promise<FeishuGroupPolicyRecord> {
    assertAdmin(actor);
    idSchema.parse(policyId);
    const requestedMemberUserIds = memberIdsSchema.parse(input.memberUserIds);
    const current = await this.options.store.getGroupPolicy(policyId);
    if (!current || current.enterpriseId !== actor.enterpriseId) throw notFound();
    if (input.status === "active" && requestedMemberUserIds.length === 0) {
      throw new FeishuBindingError("At least one member is required", "group_members_required", 400);
    }
    const memberUserIds = [
      ...new Set([current.enabledByUserId, ...requestedMemberUserIds]),
    ];
    if (input.expiresAt && Date.parse(input.expiresAt) <= this.now().getTime()) {
      throw new FeishuBindingError("Group expiry is invalid", "invalid_group_expiry", 400);
    }
    if (input.status !== "active") {
      const next: FeishuGroupPolicyRecord = {
        ...current,
        status: input.status,
        revision: current.revision + 1,
        updatedAt: this.now().toISOString(),
      };
      if (!(await this.options.store.updateGroupPolicy(next))) throw notFound();
      return next;
    }
    const identities = await Promise.all(memberUserIds.map(async (userId) => {
      const identity = await this.options.resolveEmployee?.(actor, userId);
      if (!identity || identity.enterpriseId !== actor.enterpriseId) throw notFound();
      return identity;
    }));
    const bindings = await this.options.store.listEnterpriseBindings(actor.enterpriseId!);
    const activeBindings = new Map<string, FeishuUserBindingRecord>(bindings
      .filter((item) => item.status === "active" && Date.parse(item.snapshotExpiresAt) > this.now().getTime())
      .map((item) => [item.userId, item]));
    const timestamp = this.now().toISOString();
    const grants: FeishuGroupMemberGrantRecord[] = identities.map((identity) => {
      const binding = activeBindings.get(identity.userId);
      return {
        grantId: this.randomId(),
        groupPolicyId: current.policyId,
        enterpriseId: current.enterpriseId,
        userId: identity.userId,
        bindingId: binding?.bindingId,
        status: binding ? "active" : "pending_binding",
        grantedByUserId: actor.userId,
        expiresAt: input.expiresAt,
        createdAt: timestamp,
        updatedAt: timestamp,
      };
    });
    await this.options.store.replaceGroupMemberGrants(current.policyId, grants);
    const next: FeishuGroupPolicyRecord = {
      ...current,
      status: input.status,
      expiresAt: input.expiresAt,
      revision: current.revision + 1,
      updatedAt: timestamp,
    };
    if (!(await this.options.store.updateGroupPolicy(next))) throw notFound();
    return next;
  }

  async resolveMember(tenantKey: string, chatId: string, binding: FeishuUserBindingRecord): Promise<{
    policy: FeishuGroupPolicyRecord;
    grant: FeishuGroupMemberGrantRecord;
  } | null> {
    const now = this.now().toISOString();
    const policy = await this.options.store.getGroupPolicyByChat(tenantKey, chatId);
    if (!policy || policy.enterpriseId !== binding.enterpriseId || policy.status !== "active") return null;
    if (policy.expiresAt && policy.expiresAt <= now) return null;
    let grant = await this.options.store.getActiveGroupMemberGrant(policy.policyId, binding.userId, now);
    if (
      !grant &&
      policy.enabledByUserId === binding.userId &&
      binding.status === "active" &&
      Date.parse(binding.snapshotExpiresAt) > this.now().getTime()
    ) {
      grant = {
        grantId: `admin_${policy.policyId}`.slice(0, 64),
        groupPolicyId: policy.policyId,
        enterpriseId: policy.enterpriseId,
        userId: binding.userId,
        bindingId: binding.bindingId,
        status: "active",
        grantedByUserId: binding.userId,
        expiresAt: policy.expiresAt,
        createdAt: now,
        updatedAt: now,
      };
      await this.options.store.upsertGroupMemberGrant(grant);
    }
    if (!grant || grant.bindingId !== binding.bindingId) return null;
    return { policy, grant };
  }
}

function assertAdmin(actor: RequestActor): void {
  if (actor.authMode !== "user_jwt" || !actor.enterpriseId || !actor.roles.includes("enterprise_admin")) {
    throw forbidden();
  }
}

function assertFeishuAdminBinding(
  binding: FeishuUserBindingRecord,
  now: Date
): void {
  const snapshotExpiresAt = Date.parse(binding.snapshotExpiresAt);
  if (
    binding.status !== "active" ||
    !Number.isFinite(snapshotExpiresAt) ||
    snapshotExpiresAt <= now.getTime() ||
    !binding.rolesSnapshot.includes("enterprise_admin")
  ) {
    throw forbidden();
  }
}

function forbidden(): FeishuBindingError {
  return new FeishuBindingError("Only enterprise administrators can manage groups", "group_forbidden", 403);
}

function notFound(): FeishuBindingError {
  return new FeishuBindingError("Group or employee not found", "group_not_found", 404);
}

function groupLimitReached(): FeishuBindingError {
  return new FeishuBindingError(
    "Only one Feishu group can be configured per enterprise",
    "group_limit_reached",
    409
  );
}
