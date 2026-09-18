import { SHARED_SESSION_TENANT_ID } from "../../../shared/session-scope.js";
import type { ApprovalRecord, ApprovalStore } from "../../stores/approval-store.js";
import type {
  FeishuConversationRecord,
  FeishuGroupMemberGrantRecord,
  FeishuGroupPolicyRecord,
  FeishuStore,
  FeishuUserBindingRecord,
} from "../../stores/feishu-store.js";
import type { GroupAuthorizationService } from "./group-authorization-service.js";

const GROUP_CONVERSATION_OPEN_ID = "__feishu_group__";

export type ApprovalActionRejectionCode =
  | "approval_binding_unavailable"
  | "approval_card_conversation_mismatch"
  | "approval_card_scope_mismatch"
  | "approval_actor_mismatch"
  | "approval_run_actor_mismatch";

export interface ApprovalActionValidationInput {
  tenantKey: string;
  openId: string;
  chatId: string;
  messageId: string;
  approvalId: string;
}

interface ApprovalGroupAccess {
  policy: FeishuGroupPolicyRecord;
  grant: FeishuGroupMemberGrantRecord;
}

export type ApprovalActionValidationResult =
  | {
      ok: true;
      binding: FeishuUserBindingRecord;
      conversation: FeishuConversationRecord;
      approval: ApprovalRecord;
      groupAccess: ApprovalGroupAccess | null;
    }
  | { ok: false; code: ApprovalActionRejectionCode };

export async function validateFeishuApprovalAction(options: {
  store: FeishuStore;
  approvalStore: ApprovalStore;
  groupAuthorizationService?: GroupAuthorizationService;
  input: ApprovalActionValidationInput;
  now: Date;
}): Promise<ApprovalActionValidationResult> {
  const { input } = options;
  const binding = await options.store.getUserBindingByFeishu(
    input.tenantKey,
    input.openId
  );
  const groupPolicy = await options.store.getGroupPolicyByChat(
    input.tenantKey,
    input.chatId
  );
  const groupAccess = binding && groupPolicy && options.groupAuthorizationService
    ? await options.groupAuthorizationService.resolveMember(
        input.tenantKey,
        input.chatId,
        binding
      )
    : null;
  if (
    !binding ||
    (groupPolicy
      ? !groupAccess
      : !isUsablePersonalBinding(binding, options.now))
  ) {
    return { ok: false, code: "approval_binding_unavailable" };
  }

  const conversation = await options.store.getConversation({
    tenantKey: input.tenantKey,
    openId: groupPolicy ? GROUP_CONVERSATION_OPEN_ID : input.openId,
    chatId: input.chatId,
  });
  if (!conversation || conversation.messageId !== input.messageId) {
    return { ok: false, code: "approval_card_conversation_mismatch" };
  }

  const approval = await options.approvalStore.getById(
    input.approvalId,
    SHARED_SESSION_TENANT_ID
  );
  if (
    !approval ||
    approval.source !== "feishu" ||
    approval.sessionId !== conversation.sessionId ||
    approval.runId !== conversation.activeRunId
  ) {
    return { ok: false, code: "approval_card_scope_mismatch" };
  }
  if (approval.requestedBy !== binding.userId) {
    return { ok: false, code: "approval_actor_mismatch" };
  }

  if (groupAccess) {
    const runActor = await options.store.getRunActor(approval.runId);
    if (
      !runActor ||
      runActor.sessionId !== conversation.sessionId ||
      runActor.bindingId !== binding.bindingId ||
      runActor.userId !== binding.userId ||
      runActor.groupPolicyId !== groupAccess.policy.policyId
    ) {
      return { ok: false, code: "approval_run_actor_mismatch" };
    }
  }
  return { ok: true, binding, conversation, approval, groupAccess };
}

function isUsablePersonalBinding(
  binding: FeishuUserBindingRecord,
  now: Date
): boolean {
  return (
    binding.status === "active" &&
    Date.parse(binding.snapshotExpiresAt) > now.getTime() &&
    binding.rolesSnapshot.includes("enterprise_admin")
  );
}
