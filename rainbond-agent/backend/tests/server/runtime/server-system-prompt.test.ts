// @vitest-environment node
import { beforeAll, describe, expect, it } from "vitest";
import { buildServerSystemPrompt } from "../../../src/server/runtime/server-system-prompt";
import { initializeSkillRegistry } from "../../../src/server/skills/skill-registry";

beforeAll(async () => {
  await initializeSkillRegistry();
});

describe("buildServerSystemPrompt", () => {
  const kubernetesGuardSkillId = "rainagent-kubernetes-ops-guard";

  it("returns the base prompt when no skill is active", async () => {
    const prompt = await buildServerSystemPrompt();
    expect(prompt).toContain("你是 RainAgent");
    expect(prompt).not.toContain("当前激活 Skill 指令");
  });

  it("excludes unlicensed skills from capability knowledge and active narratives", async () => {
    const prompt = await buildServerSystemPrompt({
      activeSkillIds: [kubernetesGuardSkillId],
      excludedSkillIds: [kubernetesGuardSkillId],
    });

    expect(prompt).not.toContain(kubernetesGuardSkillId);
    expect(prompt).not.toContain("当前激活 Skill 指令");
  });

  it("keeps licensed skills in the default prompt variant", async () => {
    const prompt = await buildServerSystemPrompt();

    expect(prompt).toContain(kubernetesGuardSkillId);
  });

  it("appends the skill narrative section when currentSkillId is set", async () => {
    const prompt = await buildServerSystemPrompt({
      currentSkillId: "rainbond-fullstack-troubleshooter",
    });
    expect(prompt).toContain("当前激活 Skill 指令");
    expect(prompt).toContain("rainbond-fullstack-troubleshooter");
    expect(prompt).toContain("Rainbond Fullstack Troubleshooter");
    expect(prompt).not.toContain("yaml workflow");
    expect(prompt).not.toContain("```yaml workflow");
  });

  it("falls back to base prompt when skill id is unknown", async () => {
    const prompt = await buildServerSystemPrompt({
      currentSkillId: "definitely-not-a-real-skill",
    });
    expect(prompt).toContain("你是 RainAgent");
    expect(prompt).not.toContain("当前激活 Skill 指令");
  });

  it("always appends the runtime tail override that bans prose double-confirmation for high-risk tools", async () => {
    const noSkillPrompt = await buildServerSystemPrompt();
    expect(noSkillPrompt).toContain("最终覆盖规则（rainagent 运行时强制");
    expect(noSkillPrompt).toContain("rainbond_delete_app");
    expect(noSkillPrompt).toContain("高风险写工具禁止 prose 二次询问");

    const skillPrompt = await buildServerSystemPrompt({
      currentSkillId: "rainbond-fullstack-troubleshooter",
    });
    expect(skillPrompt).toContain("最终覆盖规则（rainagent 运行时强制");
    expect(skillPrompt).toContain("rainbond_delete_app");
  });

  it("places the tail override after the skill narrative so it wins by prompt ordering", async () => {
    const prompt = await buildServerSystemPrompt({
      currentSkillId: "rainbond-fullstack-troubleshooter",
    });
    const narrativeIdx = prompt.indexOf("当前激活 Skill 指令");
    const tailIdx = prompt.indexOf("最终覆盖规则（rainagent 运行时强制");
    expect(narrativeIdx).toBeGreaterThan(-1);
    expect(tailIdx).toBeGreaterThan(-1);
    expect(tailIdx).toBeGreaterThan(narrativeIdx);
  });

  it("includes the skill-scope limit clause inside the narrative header so destructive-pause wording cannot override base rules", async () => {
    const prompt = await buildServerSystemPrompt({
      currentSkillId: "rainbond-fullstack-troubleshooter",
    });
    expect(prompt).toContain("适用范围限制");
    expect(prompt).toContain("工具使用原则");
    expect(prompt).toContain("仍以基础规则为准");
  });

  it("never turns incomplete Kubernetes evidence into a healthy conclusion", async () => {
    const prompt = await buildServerSystemPrompt();
    expect(prompt).toContain("Kubernetes 诊断真实性");
    expect(prompt).toContain("blocked_by_kube_api");
    expect(prompt).toContain("insufficient_evidence");
    expect(prompt).toContain("不得改写为正常");
    expect(prompt).toContain("修复 API 返回成功不等于修复完成");
  });
});
