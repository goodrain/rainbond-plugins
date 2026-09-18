import { afterEach, describe, expect, it, vi } from "vitest";
import { registerGlobalErrorHandlers } from "./global-error-handlers.js";

describe("registerGlobalErrorHandlers", () => {
  let dispose: (() => void) | undefined;

  afterEach(() => {
    dispose?.();
    dispose = undefined;
  });

  it("logs an unhandled rejection without exiting the process", () => {
    const error = vi.fn();
    const onUncaught = vi.fn();
    dispose = registerGlobalErrorHandlers({ logger: { error }, onUncaught });

    process.emit(
      "unhandledRejection",
      new Error("connect ECONNREFUSED 10.43.244.73:3306"),
      Promise.resolve()
    );

    expect(error).toHaveBeenCalledTimes(1);
    expect(onUncaught).not.toHaveBeenCalled();
  });

  it("logs and routes an uncaught exception through the exit seam", () => {
    const error = vi.fn();
    const onUncaught = vi.fn();
    dispose = registerGlobalErrorHandlers({ logger: { error }, onUncaught });

    const thrown = new Error("boom");
    process.emit("uncaughtException", thrown);

    expect(error).toHaveBeenCalledTimes(1);
    expect(onUncaught).toHaveBeenCalledWith(thrown);
  });

  it("dispose removes the listeners it added", () => {
    const before = {
      rejection: process.listenerCount("unhandledRejection"),
      exception: process.listenerCount("uncaughtException"),
    };
    const stop = registerGlobalErrorHandlers({
      logger: { error: vi.fn() },
      onUncaught: vi.fn(),
    });
    expect(process.listenerCount("unhandledRejection")).toBe(
      before.rejection + 1
    );
    stop();
    expect(process.listenerCount("unhandledRejection")).toBe(before.rejection);
    expect(process.listenerCount("uncaughtException")).toBe(before.exception);
  });
});
