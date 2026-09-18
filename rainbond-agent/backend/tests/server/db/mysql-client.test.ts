// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createMysqlClient } from "../../../src/server/db/mysql-client";

describe("createMysqlClient", () => {
  it("keeps warmup failures awaitable without emitting unhandled rejections", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);

    const client = createMysqlClient({
      host: "127.0.0.1",
      port: 1,
      user: "root",
      password: "",
      database: "copilot",
      poolSize: 1,
      queryTimeoutMs: 100,
    });

    try {
      await new Promise((resolve) => setTimeout(resolve, 100));
      await expect(client.ready).rejects.toThrow("Failed to connect to MySQL");
      await new Promise((resolve) => setImmediate(resolve));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
      await client.destroy();
    }
  });
});
