// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const skill = readFileSync(
  "skills-src/rainagent-internal/rainagent-kubernetes-ops-guard/SKILL.md",
  "utf8"
);

describe("rainagent Kubernetes Ops Guard", () => {
  it("defines Kubernetes operations as a shared always-available capability", () => {
    expect(skill).toContain("Web Agent 和飞书 IM 共用的常驻能力");
    expect(skill).toContain("不以 Console MCP 故障作为启用条件");
    expect(skill).toContain("Console 整体不可用");
    expect(skill).toContain("飞书");
  });

  it("requires evidence-first diagnosis and verified repair conclusions", () => {
    expect(skill).toContain("root_cause_confirmed");
    expect(skill).toContain("blocked_by_kube_api");
    expect(skill).toContain("insufficient_evidence");
    expect(skill).toContain("不得表述为“一切正常”");
    expect(skill).toContain("wait condition");
    expect(skill).toContain("重新诊断");
  });

  it("constrains exec and stops at host or control-plane boundaries", () => {
    expect(skill).toContain("固定 operation");
    expect(skill).toContain("禁止任意 shell");
    expect(skill).toContain("node_host_layer_unobservable");
    expect(skill).toContain("停止自动修复");
  });
});
