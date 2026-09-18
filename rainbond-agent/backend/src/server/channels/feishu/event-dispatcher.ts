import * as Lark from "@larksuiteoapi/node-sdk";
import { createHash } from "node:crypto";
import { z } from "zod";
import { hashBindingCode } from "./binding-service.js";
import type { FeishuStore } from "../../stores/feishu-store.js";
import type {
  ApprovalActionRejectionCode,
  ApprovalActionValidationInput,
} from "./approval-action-validator.js";

export type FeishuMessageReceiveHandler = NonNullable<
  Lark.EventHandles["im.message.receive_v1"]
>;

export interface FeishuEventDispatcherLike {
  register(handles: Pick<Lark.EventHandles, "im.message.receive_v1"> & Record<string, unknown>): unknown;
}

export interface RegisterFeishuEventDispatcherOptions {
  appId: string;
  store: FeishuStore;
  eventDispatcher: FeishuEventDispatcherLike;
  approvalActionPreflight?: ApprovalActionPreflight;
  now?: () => Date;
}

export type ApprovalActionPreflight = (
  input: ApprovalActionValidationInput
) => Promise<
  | { allowed: true }
  | { allowed: false; code: ApprovalActionRejectionCode }
>;

const receiveMessageSchema = z
  .object({
    event_id: z.string().min(1).max(128),
    event_type: z.literal("im.message.receive_v1"),
    app_id: z.string().min(1).max(64),
    tenant_key: z.string().min(1).max(64),
    sender: z
      .object({
        sender_id: z
          .object({
            open_id: z.string().min(1).max(128),
          })
          .strip(),
        sender_type: z.literal("user"),
      })
      .strip(),
    message: z
      .object({
        message_id: z.string().min(1).max(128),
        chat_id: z.string().min(1).max(128),
        chat_type: z.enum(["p2p", "group"]),
        message_type: z.literal("text"),
        content: z.string().min(1).max(32_768),
        mentions: z.array(z.unknown()).max(100).optional(),
      })
      .strip(),
  })
  .strip();

const textContentSchema = z
  .object({
    text: z.string().trim().min(1).max(8_000),
  })
  .strip();
const bindCommandSchema = /^\/bind\s+(RB-[A-Z2-9]{4}-[A-Z2-9]{4})$/i;
const cardActionEnvelopeSchema = z
  .object({
    event_id: z.string().min(1).max(128).optional(),
    app_id: z.string().min(1).max(64).optional(),
    tenant_key: z.string().min(1).max(64),
    token: z.string().max(2048).optional(),
  })
  .passthrough();
const approvalActionValueSchema = z
  .object({
    version: z.literal(1),
    action: z.enum(["approve_once", "reject"]),
    approval_id: z.string().min(1).max(64),
  })
  .strict();
const clearActionValueSchema = z
  .object({
    version: z.literal(1),
    action: z.enum([
      "clear_conversation_confirm",
      "clear_conversation_cancel",
    ]),
    session_id: z.string().min(1).max(64),
  })
  .strict();
const scheduledTaskHandoffValueSchema = z
  .object({
    version: z.literal(1),
    action: z.literal("scheduled_task_handoff"),
    task_run_id: z.string().min(1).max(64),
  })
  .strict();
const cardActionValueSchema = z.union([
  approvalActionValueSchema,
  clearActionValueSchema,
  scheduledTaskHandoffValueSchema,
]);

function approvalActionPayload(
  value: z.infer<typeof approvalActionValueSchema>
): Record<string, unknown> {
  if (value.action === "reject") {
    return {
      kind: "approval_action",
      approvalId: value.approval_id,
      decision: "rejected",
    };
  }
  return {
    kind: "approval_action",
    approvalId: value.approval_id,
    decision: "approved",
  };
}

function cardActionPayload(
  value: z.infer<typeof cardActionValueSchema>
): Record<string, unknown> {
  if ("task_run_id" in value) {
    return {
      kind: "scheduled_task_handoff",
      taskRunId: value.task_run_id,
    };
  }
  if ("session_id" in value) {
    return {
      kind: "clear_action",
      action:
        value.action === "clear_conversation_confirm" ? "confirm" : "cancel",
      sessionId: value.session_id,
    };
  }
  return approvalActionPayload(value);
}

function scheduledTaskHandoffCallbackCard(): Record<string, unknown> {
  return {
    schema: "2.0",
    config: {
      streaming_mode: false,
      summary: { content: "正在创建定时任务处置对话" },
    },
    body: {
      elements: [
        {
          tag: "markdown",
          content: "**正在进入处置对话**\n\n后续分析和处理结果将在新消息中更新。",
        },
      ],
    },
  };
}

function clearCallbackCard(action: "confirm" | "cancel"): Record<string, unknown> {
  const confirming = action === "confirm";
  return {
    schema: "2.0",
    config: {
      streaming_mode: false,
      summary: {
        content: confirming ? "Rainbond 助手正在清空会话" : "已取消清空会话",
      },
    },
    body: {
      elements: [
        {
          tag: "markdown",
          content: confirming
            ? "**正在清空会话**\n\n完成后会发送一条确认消息。"
            : "**已取消**\n\n当前会话保持不变。",
        },
      ],
    },
  };
}

/**
 * Registers the only event accepted in phase one. The callback deliberately
 * does no user lookup or downstream work; durable inbox insertion is the ack
 * boundary and the unique event id makes retries harmless.
 */
export function registerFeishuEventDispatcher(
  options: RegisterFeishuEventDispatcherOptions
): FeishuEventDispatcherLike {
  const now = options.now ?? (() => new Date());
  const handler: FeishuMessageReceiveHandler = async (raw) => {
    const parsed = receiveMessageSchema.safeParse(raw);
    if (!parsed.success || parsed.data.app_id !== options.appId) return;

    let content: unknown;
    try {
      content = JSON.parse(parsed.data.message.content);
    } catch {
      return;
    }
    const parsedContent = textContentSchema.safeParse(content);
    if (!parsedContent.success) return;

    const chatType = parsed.data.message.chat_type;
    if (chatType === "group" && !parsed.data.message.mentions?.length) return;
    const text = chatType === "group"
      ? parsedContent.data.text.replace(/^(?:@_user_\d+\s*)+/i, "").trim()
      : parsedContent.data.text;
    if (!text) return;
    const bindMatch = bindCommandSchema.exec(text);
    const groupMarker = chatType === "group" ? { chatType } : {};
    const payload = chatType === "group" && text.toLowerCase().startsWith("/bind")
      ? { kind: "group_bind_forbidden", chatType }
      : chatType === "group" && text.toLowerCase() === "/enable-group"
        ? { kind: "group_enable", chatType }
      : bindMatch
      ? {
          kind: "bind",
          codeHash: hashBindingCode(bindMatch[1].toUpperCase()),
          ...groupMarker,
        }
      : text.toLowerCase().startsWith("/bind")
        ? { kind: "bind_invalid", ...groupMarker }
        : text.toLowerCase() === "/clear"
          ? { kind: "clear_request", ...groupMarker }
          : { kind: "message", text, ...groupMarker };
    const timestamp = now().toISOString();
    await options.store.enqueueInboundEvent({
      appId: parsed.data.app_id,
      eventId: parsed.data.event_id,
      eventType: "im.message.receive_v1",
      tenantKey: parsed.data.tenant_key,
      openId: parsed.data.sender.sender_id.open_id,
      chatId: parsed.data.message.chat_id,
      messageId: parsed.data.message.message_id,
      payload,
      status: "pending",
      attempts: 0,
      availableAt: timestamp,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
  };

  const cardHandler = async (raw: unknown): Promise<Record<string, unknown> | undefined> => {
    const envelope = cardActionEnvelopeSchema.safeParse(raw);
    const normalized = Lark.normalizeCardAction(raw as Lark.RawCardActionEvent);
    const action = cardActionValueSchema.safeParse(normalized?.action.value);
    if (
      !envelope.success ||
      !normalized ||
      normalized.action.tag !== "button" ||
      !action.success ||
      (envelope.data.app_id && envelope.data.app_id !== options.appId)
    ) {
      console.warn("[feishu] card callback ignored", {
        reason: "unsupported_card_action",
      });
      return undefined;
    }
    const eventId =
      envelope.data.event_id ||
      `card_${createHash("sha256")
        .update(
          JSON.stringify({
            appId: options.appId,
            tenantKey: envelope.data.tenant_key,
            messageId: normalized.messageId,
            openId: normalized.operator.openId,
            action: action.data,
            token: envelope.data.token || "",
          }),
          "utf8"
        )
        .digest("hex")
        .slice(0, 48)}`;
    const approvalPreflight =
      "approval_id" in action.data && options.approvalActionPreflight
        ? await runApprovalActionPreflight(options.approvalActionPreflight, {
            tenantKey: envelope.data.tenant_key,
            openId: normalized.operator.openId,
            chatId: normalized.chatId,
            messageId: normalized.messageId,
            approvalId: action.data.approval_id,
          })
        : undefined;
    const timestamp = now().toISOString();
    await options.store.enqueueInboundEvent({
      appId: options.appId,
      eventId,
      eventType: "card.action.trigger",
      tenantKey: envelope.data.tenant_key,
      openId: normalized.operator.openId,
      chatId: normalized.chatId,
      messageId: normalized.messageId,
      payload: cardActionPayload(action.data),
      status: "pending",
      attempts: 0,
      availableAt: timestamp,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    if ("task_run_id" in action.data) {
      return {
        toast: { type: "success", content: "正在创建定时任务处置对话" },
        card: { type: "raw", data: scheduledTaskHandoffCallbackCard() },
      };
    }
    if ("session_id" in action.data) {
      const clearAction =
        action.data.action === "clear_conversation_confirm" ? "confirm" : "cancel";
      return {
        toast: {
          type: clearAction === "confirm" ? "success" : "info",
          content: clearAction === "confirm" ? "正在清空会话" : "已取消清空",
        },
        card: {
          type: "raw",
          data: clearCallbackCard(clearAction),
        },
      };
    }
    if (approvalPreflight?.allowed === false) {
      const actorMismatch =
        approvalPreflight.code === "approval_actor_mismatch" ||
        approvalPreflight.code === "approval_run_actor_mismatch";
      return {
        toast: {
          type: "error",
          content: actorMismatch
            ? "仅操作发起人可以确认该审批"
            : "该审批不可处理或已失效",
        },
      };
    }
    return {
      toast: {
        type: "info",
        content: "审批请求已提交，正在处理",
      },
    };
  };

  options.eventDispatcher.register({
    "im.message.receive_v1": handler,
    "card.action.trigger": cardHandler,
  });
  return options.eventDispatcher;
}

async function runApprovalActionPreflight(
  preflight: ApprovalActionPreflight,
  input: ApprovalActionValidationInput
): Promise<Awaited<ReturnType<ApprovalActionPreflight>> | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      preflight(input),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), 1_000);
      }),
    ]);
  } catch {
    return undefined;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
