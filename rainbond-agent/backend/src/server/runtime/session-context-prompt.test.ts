import { describe, expect, it } from "vitest";
import { buildSessionContextReminderMessage } from "./session-context-prompt.js";
describe("skill-aware continuation reminder", () => {
  it("uses only the current skill list and allows unmet prerequisites", () => {
    const text = buildSessionContextReminderMessage(
      { teamName: "default" },
      { activeSkillIds: ["rainbond-ai-assistant"] }
    )!.content!;
    expect(text).toContain("本轮服务端实际激活的 Skill：rainbond-ai-assistant");
    expect(text).toContain("必要查询和审批");
    expect(text).not.toContain("第一动作必须");
    expect(text).not.toContain("问号结尾");
    expect(text).not.toContain("都还有效");
  });
  it("does not claim that historical manuals remain loaded", () => {
    const text = buildSessionContextReminderMessage(
      { teamName: "default" },
      { activeSkillIds: [] }
    )!.content!;
    expect(text).not.toContain("已加载的 skill manual");
    expect(text).not.toContain("[Follow-up turn]");
  });
});
