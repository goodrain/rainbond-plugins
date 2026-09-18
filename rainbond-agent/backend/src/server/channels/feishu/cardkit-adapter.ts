export interface CreateFeishuCardInput {
  content: string;
  terminal?: boolean;
  summary?: string;
  approval?: FeishuCardApproval;
  collapsible?: boolean;
}

export interface SendFeishuCardInput {
  chatId: string;
  cardId: string;
  requestId: string;
}

export interface UpdateFeishuCardInput {
  cardId: string;
  sequence: number;
  requestId: string;
  content: string;
  terminal: boolean;
  summary: string;
  replaceCard?: boolean;
  approval?: FeishuCardApproval;
  collapsible?: boolean;
}

export interface FeishuCardApproval {
  approvalId: string;
  risk: "low" | "medium" | "high";
}

export interface FeishuCardAdapter {
  replyText(input: {
    chatId: string;
    messageId?: string;
    requestId: string;
    text: string;
  }): Promise<{ messageId: string }>;
  replyCard?(input: {
    chatId: string;
    messageId?: string;
    requestId: string;
    card: Record<string, unknown>;
  }): Promise<{ messageId: string }>;
  sendCardToChat?(input: {
    chatId: string;
    requestId: string;
    card: Record<string, unknown>;
  }): Promise<{ messageId: string }>;
  createCard(input: CreateFeishuCardInput): Promise<{ cardId: string }>;
  sendCardReference(input: SendFeishuCardInput): Promise<{ messageId: string }>;
  updateCard(input: UpdateFeishuCardInput): Promise<void>;
}

interface FeishuApiResponse {
  code?: number;
  msg?: string;
  data?: { card_id?: string; message_id?: string };
}

type FeishuApiOperation =
  | "message_create"
  | "message_reply"
  | "card_create"
  | "card_update"
  | "card_content"
  | "card_settings";

export class FeishuApiError extends Error {
  readonly name = "FeishuApiError";
  readonly code: string;

  constructor(
    readonly operation: FeishuApiOperation,
    readonly apiCode: number
  ) {
    super(`Feishu ${operation} failed`);
    this.code = `feishu_api_${apiCode}`;
  }
}

interface CardClient {
  cardkit: {
    v1: {
      card: {
        create(payload: unknown): Promise<FeishuApiResponse>;
        update(payload: unknown): Promise<FeishuApiResponse>;
        settings(payload: unknown): Promise<FeishuApiResponse>;
      };
      cardElement: {
        content(payload: unknown): Promise<FeishuApiResponse>;
      };
    };
  };
  im: {
    v1: {
      message: {
        create(payload: unknown): Promise<FeishuApiResponse>;
        reply(payload: unknown): Promise<FeishuApiResponse>;
      };
    };
  };
}

function requireId(value: string | undefined, operation: string): string {
  if (!value) throw new Error(`Feishu ${operation} response is missing an id`);
  return value;
}

function assertFeishuSuccess(
  response: FeishuApiResponse,
  operation: FeishuApiOperation
): void {
  if (typeof response.code === "number" && response.code !== 0) {
    throw new FeishuApiError(operation, response.code);
  }
}

function cardApiSequence(outboxSequence: number): number {
  // Reserve two monotonically increasing CardKit slots per durable outbox item.
  return outboxSequence * 2 - 1;
}

function approvalButton(
  elementId: string,
  content: string,
  action: string,
  approvalId: string,
  type?: "primary" | "danger"
): Record<string, unknown> {
  return {
    tag: "button",
    element_id: elementId,
    text: { tag: "plain_text", content },
    ...(type ? { type } : {}),
    behaviors: [
      {
        type: "callback",
        value: { version: 1, action, approval_id: approvalId },
      },
    ],
  };
}

function approvalActions(approval: FeishuCardApproval): Record<string, unknown> {
  const buttons = [
    approvalButton(
      "approval_accept",
      "仅本次批准",
      "approve_once",
      approval.approvalId,
      "primary"
    ),
    approvalButton(
      "approval_reject",
      "拒绝",
      "reject",
      approval.approvalId,
      "danger"
    ),
  ];
  return {
    tag: "column_set",
    flex_mode: "none",
    horizontal_spacing: "8px",
    columns: buttons.map((button) => ({
      tag: "column",
      width: "auto",
      elements: [button],
    })),
  };
}

function clearActionButton(
  elementId: string,
  content: string,
  action: "clear_conversation_confirm" | "clear_conversation_cancel",
  sessionId: string,
  type?: "primary" | "danger"
): Record<string, unknown> {
  return {
    tag: "button",
    element_id: elementId,
    text: { tag: "plain_text", content },
    ...(type ? { type } : {}),
    behaviors: [
      {
        type: "callback",
        value: { version: 1, action, session_id: sessionId },
      },
    ],
  };
}

export function createClearConfirmationCardSpec(
  sessionId: string,
  hasActiveRun = false
): Record<string, unknown> {
  const warning = hasActiveRun
    ? "当前任务仍在执行。清空会话会终止该任务，并移除当前对话上下文。"
    : "清空后，下一条消息将作为新对话开始。飞书中的历史消息不会被删除。";
  const buttons = [
    clearActionButton(
      "clear_conversation_confirm",
      "确认清空",
      "clear_conversation_confirm",
      sessionId,
      "danger"
    ),
    clearActionButton(
      "clear_conversation_cancel",
      "取消",
      "clear_conversation_cancel",
      sessionId
    ),
  ];
  return {
    schema: "2.0",
    config: {
      streaming_mode: false,
      summary: { content: "确认清空 Rainbond 助手会话" },
    },
    body: {
      elements: [
        {
          tag: "markdown",
          content: `**确认清空会话？**\n\n${warning}`,
        },
        {
          tag: "column_set",
          flex_mode: "none",
          horizontal_spacing: "8px",
          columns: buttons.map((button) => ({
            tag: "column",
            width: "auto",
            elements: [button],
          })),
        },
      ],
    },
  };
}

export function createStreamingCardSpec(
  content: string,
  approval?: FeishuCardApproval,
  collapsible = false
): Record<string, unknown> {
  const answer = {
    tag: "markdown",
    element_id: "answer",
    content,
  };
  const elements: Array<Record<string, unknown>> = collapsible
    ? [
        {
          tag: "collapsible_panel",
          expanded: true,
          header: {
            title: { tag: "plain_text", content: "诊断详情" },
          },
          elements: [answer],
        },
      ]
    : [answer];
  if (approval) {
    elements.push(approvalActions(approval));
  }
  return {
    schema: "2.0",
    config: {
      streaming_mode: true,
      summary: { content: "Rainbond 助手正在处理" },
      streaming_config: {
        print_frequency_ms: { default: 70 },
        print_step: { default: 1 },
        print_strategy: "fast",
      },
    },
    body: {
      elements,
    },
  };
}

export class FeishuCardKitAdapter implements FeishuCardAdapter {
  constructor(private readonly client: CardClient) {}

  async replyText(input: {
    chatId: string;
    messageId?: string;
    requestId: string;
    text: string;
  }): Promise<{ messageId: string }> {
    const response = input.messageId
      ? await this.client.im.v1.message.reply({
          path: { message_id: input.messageId },
          data: {
            msg_type: "text",
            content: JSON.stringify({ text: input.text }),
            uuid: input.requestId,
          },
        })
      : await this.client.im.v1.message.create({
          params: { receive_id_type: "chat_id" },
          data: {
            receive_id: input.chatId,
            msg_type: "text",
            content: JSON.stringify({ text: input.text }),
            uuid: input.requestId,
          },
        });
    assertFeishuSuccess(
      response,
      input.messageId ? "message_reply" : "message_create"
    );
    return { messageId: requireId(response.data?.message_id, "text message") };
  }

  async replyCard(input: {
    chatId: string;
    messageId?: string;
    requestId: string;
    card: Record<string, unknown>;
  }): Promise<{ messageId: string }> {
    const response = input.messageId
      ? await this.client.im.v1.message.reply({
          path: { message_id: input.messageId },
          data: {
            msg_type: "interactive",
            content: JSON.stringify(input.card),
            uuid: input.requestId,
          },
        })
      : await this.client.im.v1.message.create({
          params: { receive_id_type: "chat_id" },
          data: {
            receive_id: input.chatId,
            msg_type: "interactive",
            content: JSON.stringify(input.card),
            uuid: input.requestId,
          },
        });
    assertFeishuSuccess(
      response,
      input.messageId ? "message_reply" : "message_create"
    );
    return { messageId: requireId(response.data?.message_id, "card reply") };
  }

  async sendCardToChat(input: {
    chatId: string;
    requestId: string;
    card: Record<string, unknown>;
  }): Promise<{ messageId: string }> {
    const response = await this.client.im.v1.message.create({
      params: { receive_id_type: "chat_id" },
      data: {
        receive_id: input.chatId,
        msg_type: "interactive",
        content: JSON.stringify(input.card),
        uuid: input.requestId,
      },
    });
    assertFeishuSuccess(response, "message_create");
    return { messageId: requireId(response.data?.message_id, "card message") };
  }

  async createCard(input: CreateFeishuCardInput): Promise<{ cardId: string }> {
    const card = createStreamingCardSpec(
      input.content,
      input.approval,
      input.collapsible
    );
    if (input.terminal || input.approval) {
      const config = card.config as Record<string, unknown>;
      config.streaming_mode = false;
      config.summary = {
        content:
          input.summary ||
          (input.approval
            ? "Rainbond 助手等待审批"
            : "Rainbond 助手执行已结束"),
      };
      delete config.streaming_config;
    }
    const response = await this.client.cardkit.v1.card.create({
      data: {
        type: "card_json",
        data: JSON.stringify(card),
      },
    });
    assertFeishuSuccess(response, "card_create");
    return { cardId: requireId(response.data?.card_id, "card create") };
  }

  async sendCardReference(input: SendFeishuCardInput): Promise<{ messageId: string }> {
    const response = await this.client.im.v1.message.create({
      params: { receive_id_type: "chat_id" },
      data: {
        receive_id: input.chatId,
        msg_type: "interactive",
        content: JSON.stringify({ type: "card", data: { card_id: input.cardId } }),
        uuid: input.requestId,
      },
    });
    assertFeishuSuccess(response, "message_create");
    return { messageId: requireId(response.data?.message_id, "card message") };
  }

  async createAndSendCard(input: {
    chatId: string;
    requestId: string;
    content: string;
  }): Promise<{ cardId: string; messageId: string }> {
    const { cardId } = await this.createCard({ content: input.content });
    const { messageId } = await this.sendCardReference({
      chatId: input.chatId,
      cardId,
      requestId: input.requestId,
    });
    return { cardId, messageId };
  }

  async updateCard(input: UpdateFeishuCardInput): Promise<void> {
    const sequence = cardApiSequence(input.sequence);
    if (input.replaceCard) {
      const streamingMode = !(input.terminal || input.approval);
      const card = createStreamingCardSpec(
        input.content,
        input.approval,
        input.collapsible
      );
      const cardConfig = card.config as Record<string, unknown>;
      cardConfig.streaming_mode = streamingMode;
      cardConfig.summary = {
        content: input.summary,
      };
      if (!streamingMode) delete cardConfig.streaming_config;
      const settingsResponse = await this.client.cardkit.v1.card.settings({
        path: { card_id: input.cardId },
        data: {
          settings: JSON.stringify({
            config: {
              streaming_mode: streamingMode,
              summary: { content: input.summary },
            },
          }),
          sequence,
          uuid: `${input.requestId}:settings`,
        },
      });
      assertFeishuSuccess(settingsResponse, "card_settings");
      const response = await this.client.cardkit.v1.card.update({
        path: { card_id: input.cardId },
        data: {
          card: { type: "card_json", data: JSON.stringify(card) },
          sequence: sequence + 1,
          uuid: `${input.requestId}:card`,
        },
      });
      assertFeishuSuccess(response, "card_update");
      return;
    }
    const contentResponse = await this.client.cardkit.v1.cardElement.content({
      path: { card_id: input.cardId, element_id: "answer" },
      data: {
        content: input.content,
        sequence,
        uuid: `${input.requestId}:content`,
      },
    });
    assertFeishuSuccess(contentResponse, "card_content");
    if (!input.terminal) return;
    const settingsResponse = await this.client.cardkit.v1.card.settings({
      path: { card_id: input.cardId },
      data: {
        settings: JSON.stringify({
          config: {
            streaming_mode: false,
            summary: { content: input.summary },
          },
        }),
        sequence: sequence + 1,
        uuid: `${input.requestId}:settings`,
      },
    });
    assertFeishuSuccess(settingsResponse, "card_settings");
  }
}
