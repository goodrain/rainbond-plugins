// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import {
  createStreamingCardSpec,
  FeishuCardKitAdapter,
} from "./cardkit-adapter.js";

describe("FeishuCardKitAdapter", () => {
  it("wraps diagnostic markdown in a default-expanded panel without rewriting tables", () => {
    const markdown = [
      "| 检查项 | 诊断详情 |",
      "| --- | --- |",
      "| Pod | ImagePullBackOff |",
    ].join("\n");

    const spec = createStreamingCardSpec(markdown, undefined, true) as {
      body: { elements: Array<Record<string, unknown>> };
    };

    expect(spec.body.elements).toEqual([
      {
        tag: "collapsible_panel",
        expanded: true,
        header: {
          title: { tag: "plain_text", content: "诊断详情" },
        },
        elements: [
          {
            tag: "markdown",
            element_id: "answer",
            content: markdown,
          },
        ],
      },
    ]);
    expect(JSON.stringify(spec)).toContain("| --- | --- |");
  });

  it("sends a proactive interactive card to a group chat", async () => {
    const create = vi.fn(async () => ({ code: 0, data: { message_id: "om_task" } }));
    const adapter = new FeishuCardKitAdapter({
      cardkit: {
        v1: {
          card: { create: vi.fn(), update: vi.fn(), settings: vi.fn() },
          cardElement: { content: vi.fn() },
        },
      },
      im: { v1: { message: { create, reply: vi.fn() } } },
    });
    const card = { schema: "2.0", body: { elements: [] } };

    await expect(
      adapter.sendCardToChat({
        chatId: "oc_group_1",
        requestId: "outbox-task-1",
        card,
      })
    ).resolves.toEqual({ messageId: "om_task" });
    expect(create).toHaveBeenCalledWith({
      params: { receive_id_type: "chat_id" },
      data: {
        receive_id: "oc_group_1",
        msg_type: "interactive",
        content: JSON.stringify(card),
        uuid: "outbox-task-1",
      },
    });
  });
  it("replies with an idempotent interactive confirmation card", async () => {
    const reply = vi.fn(async () => ({ data: { message_id: "om_clear_card" } }));
    const adapter = new FeishuCardKitAdapter({
      cardkit: {
        v1: {
          card: { create: vi.fn(), update: vi.fn(), settings: vi.fn() },
          cardElement: { content: vi.fn() },
        },
      },
      im: { v1: { message: { create: vi.fn(), reply } } },
    });
    const card = { schema: "2.0", body: { elements: [] } };

    await expect(adapter.replyCard({
      chatId: "oc_1",
      messageId: "om_command",
      requestId: "outbox-clear-1",
      card,
    })).resolves.toEqual({ messageId: "om_clear_card" });
    expect(reply).toHaveBeenCalledWith({
      path: { message_id: "om_command" },
      data: {
        msg_type: "interactive",
        content: JSON.stringify(card),
        uuid: "outbox-clear-1",
      },
    });
  });

  it("creates and sends a JSON 2.0 card reference with an idempotency uuid", async () => {
    const create = vi.fn(async () => ({ data: { card_id: "card_1" } }));
    const send = vi.fn(async () => ({ data: { message_id: "om_1" } }));
    const adapter = new FeishuCardKitAdapter({
      cardkit: {
        v1: {
          card: { create, update: vi.fn(), settings: vi.fn() },
          cardElement: { content: vi.fn() },
        },
      },
      im: { v1: { message: { create: send, reply: vi.fn() } } },
    });

    const result = await adapter.createAndSendCard({
      chatId: "oc_1",
      requestId: "outbox_1",
      content: "正在思考...",
    });

    expect(result).toEqual({ cardId: "card_1", messageId: "om_1" });
    const spec = JSON.parse((((create.mock.calls as unknown[][])[0]?.[0]) as any).data.data);
    expect(create).toHaveBeenCalledWith({
      data: { type: "card_json", data: expect.any(String) },
    });
    expect(spec).toMatchObject({
      schema: "2.0",
      config: {
        streaming_mode: true,
        streaming_config: {
          print_frequency_ms: { default: 70 },
          print_step: { default: 1 },
          print_strategy: "fast",
        },
      },
      body: { elements: [{ tag: "markdown", element_id: "answer" }] },
    });
    expect(send).toHaveBeenCalledWith({
      params: { receive_id_type: "chat_id" },
      data: {
        receive_id: "oc_1",
        msg_type: "interactive",
        content: JSON.stringify({ type: "card", data: { card_id: "card_1" } }),
        uuid: "outbox_1",
      },
    });
  });

  it("creates an already closed card when approval is followed by an immediate terminal result", async () => {
    const create = vi.fn(async () => ({ data: { card_id: "card_final" } }));
    const adapter = new FeishuCardKitAdapter({
      cardkit: {
        v1: {
          card: { create, update: vi.fn(), settings: vi.fn() },
          cardElement: { content: vi.fn() },
        },
      },
      im: { v1: { message: { create: vi.fn(), reply: vi.fn() } } },
    });

    await adapter.createCard({
      content: "**执行失败**\n\n工具调用失败",
      terminal: true,
      summary: "Rainbond 助手执行已结束",
    });

    const spec = JSON.parse((((create.mock.calls as unknown[][])[0]?.[0]) as any).data.data);
    expect(spec.config).toEqual({
      streaming_mode: false,
      summary: { content: "Rainbond 助手执行已结束" },
    });
    expect(spec.body.elements[0].content).toContain("执行失败");
  });

  it("creates a non-streaming replacement card with approval buttons", async () => {
    const create = vi.fn(async () => ({ data: { card_id: "card_approval" } }));
    const adapter = new FeishuCardKitAdapter({
      cardkit: {
        v1: {
          card: { create, update: vi.fn(), settings: vi.fn() },
          cardElement: { content: vi.fn() },
        },
      },
      im: { v1: { message: { create: vi.fn(), reply: vi.fn() } } },
    });

    await adapter.createCard({
      content: "需要批准第二项操作",
      summary: "Rainbond 助手等待审批",
      approval: { approvalId: "ap_2", risk: "high" },
    });

    const spec = JSON.parse((((create.mock.calls as unknown[][])[0]?.[0]) as any).data.data);
    expect(spec.config).toEqual({
      streaming_mode: false,
      summary: { content: "Rainbond 助手等待审批" },
    });
    expect(JSON.stringify(spec.body.elements)).toContain("ap_2");
    expect(JSON.stringify(spec.body.elements)).toContain("approve_once");
    expect(JSON.stringify(spec.body.elements)).toContain("reject");
  });

  it("updates markdown with monotonic sequence and closes terminal cards", async () => {
    const content = vi.fn(async () => ({ data: {} }));
    const settings = vi.fn(async () => ({ data: {} }));
    const adapter = new FeishuCardKitAdapter({
      cardkit: {
        v1: {
          card: { create: vi.fn(), update: vi.fn(), settings },
          cardElement: { content },
        },
      },
      im: { v1: { message: { create: vi.fn(), reply: vi.fn() } } },
    });

    await adapter.updateCard({
      cardId: "card_1",
      sequence: 7,
      requestId: "outbox_7",
      content: "最终答案",
      terminal: true,
      summary: "Rainbond 助手已完成",
    });

    expect(content).toHaveBeenCalledWith({
      path: { card_id: "card_1", element_id: "answer" },
      data: { content: "最终答案", sequence: 13, uuid: "outbox_7:content" },
    });
    expect(settings).toHaveBeenCalledWith({
      path: { card_id: "card_1" },
      data: {
        settings: JSON.stringify({
          config: { streaming_mode: false, summary: { content: "Rainbond 助手已完成" } },
        }),
        sequence: 14,
        uuid: "outbox_7:settings",
      },
    });
  });

  it("closes streaming before replacing with a JSON 2.0 approval card", async () => {
    const update = vi.fn(async () => ({ data: {} }));
    const settings = vi.fn(async () => ({ data: {} }));
    const adapter = new FeishuCardKitAdapter({
      cardkit: {
        v1: {
          card: { create: vi.fn(), settings, update },
          cardElement: { content: vi.fn() },
        },
      },
      im: { v1: { message: { create: vi.fn(), reply: vi.fn() } } },
    });
    await adapter.updateCard({
      cardId: "card_1",
      sequence: 8,
      requestId: "outbox_8",
      content: "需要批准更新组件",
      terminal: false,
      summary: "等待审批",
      replaceCard: true,
      approval: {
        approvalId: "ap_1",
        risk: "low",
      },
    });

    const payload = (update.mock.calls[0] as any)[0];
    const spec = JSON.parse(payload.data.card.data);
    expect(spec.config.streaming_mode).toBe(false);
    expect(spec.config).not.toHaveProperty("streaming_config");
    expect(payload.data.sequence).toBe(16);
    const actionRow = spec.body.elements.find(
      (element: { tag?: string }) => element.tag === "column_set"
    );
    const buttons = actionRow.columns.flatMap(
      (column: { elements: unknown[] }) => column.elements
    );
    expect(buttons).toEqual([
      expect.objectContaining({
        tag: "button",
        element_id: "approval_accept",
        behaviors: [
          {
            type: "callback",
            value: {
              version: 1,
              action: "approve_once",
              approval_id: "ap_1",
            },
          },
        ],
      }),
      expect.objectContaining({
        tag: "button",
        element_id: "approval_reject",
        behaviors: [
          {
            type: "callback",
            value: {
              version: 1,
              action: "reject",
              approval_id: "ap_1",
            },
          },
        ],
      }),
    ]);
    expect(spec.body.elements).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ tag: "action" })])
    );
    expect(JSON.stringify(spec)).toContain("approve_once");
    expect(JSON.stringify(spec)).toContain("reject");
    expect(JSON.stringify(spec)).not.toContain("approve_session_");
    expect(JSON.stringify(spec)).toContain("ap_1");
    expect(settings.mock.invocationCallOrder[0]).toBeLessThan(
      update.mock.invocationCallOrder[0]
    );
    expect(settings).toHaveBeenCalledWith({
      path: { card_id: "card_1" },
      data: {
        settings: JSON.stringify({
          config: {
            streaming_mode: false,
            summary: { content: "等待审批" },
          },
        }),
        sequence: 15,
        uuid: "outbox_8:settings",
      },
    });
  });

  it("reopens streaming before replacing a resolved approval card", async () => {
    const update = vi.fn(async () => ({ data: {} }));
    const settings = vi.fn(async () => ({ data: {} }));
    const adapter = new FeishuCardKitAdapter({
      cardkit: {
        v1: {
          card: { create: vi.fn(), settings, update },
          cardElement: { content: vi.fn() },
        },
      },
      im: { v1: { message: { create: vi.fn(), reply: vi.fn() } } },
    });

    await adapter.updateCard({
      cardId: "card_1",
      sequence: 9,
      requestId: "outbox_9",
      content: "审批已通过，正在执行",
      terminal: false,
      summary: "Rainbond 助手正在处理",
      replaceCard: true,
    });

    expect(settings.mock.invocationCallOrder[0]).toBeLessThan(
      update.mock.invocationCallOrder[0]
    );
    expect(settings).toHaveBeenCalledWith({
      path: { card_id: "card_1" },
      data: {
        settings: JSON.stringify({
          config: {
            streaming_mode: true,
            summary: { content: "Rainbond 助手正在处理" },
          },
        }),
        sequence: 17,
        uuid: "outbox_9:settings",
      },
    });
    const updatePayload = (update.mock.calls[0] as any)[0];
    expect(updatePayload.data.sequence).toBe(18);
    expect(JSON.parse(updatePayload.data.card.data).config.streaming_mode).toBe(true);
  });

  it("rejects non-zero Feishu responses without exposing the response message", async () => {
    const update = vi.fn(async () => ({
      code: 230001,
      msg: "private response details must not escape",
    }));
    const adapter = new FeishuCardKitAdapter({
      cardkit: {
        v1: {
          card: {
            create: vi.fn(),
            settings: vi.fn(async () => ({ code: 0, data: {} })),
            update,
          },
          cardElement: { content: vi.fn() },
        },
      },
      im: { v1: { message: { create: vi.fn(), reply: vi.fn() } } },
    });

    const failure = adapter.updateCard({
      cardId: "card_1",
      sequence: 9,
      requestId: "outbox_9",
      content: "需要批准更新组件",
      terminal: false,
      summary: "等待审批",
      replaceCard: true,
      approval: {
        approvalId: "ap_1",
        risk: "medium",
      },
    });

    await expect(failure).rejects.toMatchObject({
      name: "FeishuApiError",
      code: "feishu_api_230001",
      apiCode: 230001,
      operation: "card_update",
    });
    await expect(failure).rejects.not.toThrow("private response details must not escape");
  });

  it("retries approval delivery when closing streaming mode fails", async () => {
    const settings = vi.fn(async () => ({
      code: 230002,
      msg: "private settings response",
    }));
    const adapter = new FeishuCardKitAdapter({
      cardkit: {
        v1: {
          card: {
            create: vi.fn(),
            update: vi.fn(async () => ({ code: 0, data: {} })),
            settings,
          },
          cardElement: { content: vi.fn() },
        },
      },
      im: { v1: { message: { create: vi.fn(), reply: vi.fn() } } },
    });

    const failure = adapter.updateCard({
      cardId: "card_1",
      sequence: 10,
      requestId: "outbox_10",
      content: "需要批准更新组件",
      terminal: false,
      summary: "等待审批",
      replaceCard: true,
      approval: {
        approvalId: "ap_1",
        risk: "medium",
      },
    });

    await expect(failure).rejects.toMatchObject({
      name: "FeishuApiError",
      code: "feishu_api_230002",
      operation: "card_settings",
    });
    await expect(failure).rejects.not.toThrow("private settings response");
  });
});
