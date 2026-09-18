import { describe, expect, it, vi } from "vitest";
import { createTelemetryClient } from "./telemetry-client.js";

describe("agent telemetry client", () => {
  it("does not send when disabled", async () => {
    const fetchImpl = vi.fn();
    const client = createTelemetryClient({
      enabled: false,
      endpoint: "http://telemetry",
      channel: "rainbond-agent-v1",
      installId: "install_1",
      fetchImpl,
    });

    await client.enqueue({
      event_kind: "agent.session.created",
      event_id: "evt_1",
      occurred_at: "2026-05-21T00:00:00.000Z",
    });
    await client.flush();

    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("sends queued events with enterprise id as platform id and public channel header", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    const client = createTelemetryClient({
      enabled: true,
      endpoint: "http://telemetry",
      channel: "rainbond-agent-v1",
      installId: "install_1",
      fetchImpl,
    });

    await client.enqueue({
      event_kind: "agent.question.created",
      event_id: "evt_1",
      occurred_at: "2026-05-21T00:00:00.000Z",
      context: { enterprise_id: "enterprise_1" },
      payload: { message_text: "hello" },
    });
    await client.flush();

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [, options] = fetchImpl.mock.calls[0];
    expect(options.headers.Authorization).toBeUndefined();
    expect(options.headers["X-Rainbond-Telemetry-Channel"]).toBe("rainbond-agent-v1");
    expect(JSON.parse(options.body).platform_id).toBe("enterprise_1");
    expect(JSON.parse(options.body).install_id).toBe("install_1");
    expect(JSON.parse(options.body).events[0].event_kind).toBe("agent.question.created");
  });
});
