import { describe, expect, it } from "vitest";
import { compileSkillMarkdown } from "./skill-loader.js";

describe("skill loader metadata", () => {
  it("parses visibility and required roles from skill frontmatter", () => {
    const skill = compileSkillMarkdown({
      sourcePath: "/tmp/rainagent-kubernetes-ops-guard/SKILL.md",
      rawContent: [
        "---",
        "name: rainagent-kubernetes-ops-guard",
        "description: Internal Kubernetes operation guard.",
        "mode: embedded",
        "visibility: internal",
        "required_roles:",
        "  - enterprise_admin",
        "---",
        "",
        "Only enterprise administrators may use this skill.",
      ].join("\n"),
    });

    expect(skill.visibility).toBe("internal");
    expect(skill.requiredRoles).toEqual(["enterprise_admin"]);
  });

  it("defaults old skills to public visibility with no required roles", () => {
    const skill = compileSkillMarkdown({
      sourcePath: "/tmp/rainbond-app-assistant/SKILL.md",
      rawContent: [
        "---",
        "name: rainbond-app-assistant",
        "description: General Rainbond app assistant.",
        "---",
        "",
        "General assistant skill.",
      ].join("\n"),
    });

    expect(skill.visibility).toBe("public");
    expect(skill.requiredRoles).toEqual([]);
  });
});
