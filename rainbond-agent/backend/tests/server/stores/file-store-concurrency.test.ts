import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileEventStore } from "../../../src/server/stores/file-stores";
import type { EventRecord } from "../../../src/server/stores/event-store";

describe("FileEventStore concurrent appends", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "rb-copilot-concur-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("does not corrupt the JSON file under high concurrent appends", async () => {
    const store = new FileEventStore(dir);

    const N = 200;
    await Promise.all(
      Array.from({ length: N }, (_, i) =>
        store.append({
          eventId: `e_${i}`,
          runId: "r1",
          tenantId: "T",
          sessionId: "s1",
          sequence: i,
          type: "trace",
          payload: { i },
          createdAt: new Date().toISOString(),
        } as unknown as EventRecord)
      )
    );

    const raw = await readFile(join(dir, "events.json"), "utf-8");
    expect(() => JSON.parse(raw)).not.toThrow();
    const parsed = JSON.parse(raw);
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed).toHaveLength(N);
  });
});
