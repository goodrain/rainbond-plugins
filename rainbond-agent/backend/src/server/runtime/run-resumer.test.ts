import { describe, expect, it, vi } from "vitest";
import { RecoverableRunResumer } from "./run-resumer.js";

const input = {
  tenantId: "shared",
  runId: "run-1",
  approval: {
    approvalId: "ap-1",
    tenantId: "shared",
    sessionId: "cs-1",
    runId: "run-1",
    skillId: "rainbond_update_component",
    description: "update",
    risk: "low" as const,
    status: "approved" as const,
    requestedBy: "u-1",
    requestedAt: new Date().toISOString(),
    source: "feishu" as const,
  },
};

describe("RecoverableRunResumer", () => {
  it("uses the registered live handler first", async () => {
    const fallback = vi.fn(async () => true);
    const handler = vi.fn(async () => {});
    const resumer = new RecoverableRunResumer(fallback);
    resumer.register("shared", "run-1", handler);
    await expect(resumer.resume(input)).resolves.toBe(true);
    expect(handler).toHaveBeenCalledOnce();
    expect(fallback).not.toHaveBeenCalled();
  });

  it("reconstructs execution through the fallback after a process restart", async () => {
    const fallback = vi.fn(async () => true);
    const resumer = new RecoverableRunResumer(fallback);
    await expect(resumer.resume(input)).resolves.toBe(true);
    expect(fallback).toHaveBeenCalledWith(input);
  });
});
