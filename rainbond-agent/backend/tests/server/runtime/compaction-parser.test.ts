// @vitest-environment node
import { describe, expect, it } from "vitest";
import { parseCompactionOutput } from "../../../src/server/runtime/compaction";

describe("parseCompactionOutput", () => {
  it("bare valid JSON array → parse", () => {
    const out = parseCompactionOutput(
      '[{"role":"system","content":"summary"}]'
    );
    expect(out).toEqual([{ role: "system", content: "summary" }]);
  });

  it("JSON wrapped in ```json fence → parse", () => {
    const raw = '```json\n[{"role":"system","content":"x"}]\n```';
    const out = parseCompactionOutput(raw);
    expect(out).toEqual([{ role: "system", content: "x" }]);
  });

  it("JSON wrapped in bare ``` fence → parse", () => {
    const raw = '```\n[{"role":"system","content":"x"}]\n```';
    const out = parseCompactionOutput(raw);
    expect(out).toEqual([{ role: "system", content: "x" }]);
  });

  it("JSON with leading prose → parse (after prefix strip)", () => {
    const raw = '以下是压缩结果：[{"role":"system","content":"x"}]';
    const out = parseCompactionOutput(raw);
    expect(out).toEqual([{ role: "system", content: "x" }]);
  });

  it("JSON with trailing prose → parse", () => {
    const raw = '[{"role":"system","content":"x"}]\n（完）';
    const out = parseCompactionOutput(raw);
    expect(out).toEqual([{ role: "system", content: "x" }]);
  });

  it("garbled non-JSON → fallback to single system msg with raw content", () => {
    const raw = "完全不是 JSON 的随便一段文字。";
    const out = parseCompactionOutput(raw);
    expect(out).toEqual([{ role: "system", content: raw }]);
  });

  it("object instead of array → wrap in array", () => {
    const raw = '{"role":"system","content":"x"}';
    const out = parseCompactionOutput(raw);
    expect(out).toEqual([{ role: "system", content: "x" }]);
  });

  it("empty input → single empty system message", () => {
    expect(parseCompactionOutput("")).toEqual([{ role: "system", content: "" }]);
  });
});
