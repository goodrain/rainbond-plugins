// @vitest-environment node
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  READ_SKILL_MODULE_TOOL_NAME,
  handleReadSkillModule,
  readSkillModuleToolDefinition,
  type SkillModuleRegistry,
} from "../../../src/server/skills/read-skill-module-tool";
import {
  initializeSkillRegistry,
  getSkillModuleContent,
  listSkillModulePaths,
} from "../../../src/server/skills/skill-registry";

describe("readSkillModuleToolDefinition", () => {
  it("declares a stable name and required inputs", () => {
    const def = readSkillModuleToolDefinition();
    expect(def.function.name).toBe(READ_SKILL_MODULE_TOOL_NAME);
    expect(def.function.parameters.required).toEqual(["skill_id"]);
  });
});

describe("handleReadSkillModule", () => {
  const registry: SkillModuleRegistry = {
    getSkillModuleContent: (skillId, modulePath) => {
      if (skillId === "demo" && modulePath === "modules/10-a.md") {
        return "# A\n\nbody of module a.";
      }
      return null;
    },
    listSkillModulePaths: (skillId) =>
      skillId === "demo"
        ? ["modules/10-a.md", "references/b.md"]
        : [],
  };

  it("returns the module content on a hit", () => {
    const result = handleReadSkillModule(registry, {
      skill_id: "demo",
      module_path: "modules/10-a.md",
    });
    expect(result.isError).toBe(false);
    expect(result.text).toContain("body of module a.");
  });

  it("errors with explicit guidance when the skill is unknown", () => {
    const result = handleReadSkillModule(registry, {
      skill_id: "nope",
      module_path: "modules/10-a.md",
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('skill "nope"');
    expect(result.text).toMatch(/no on-demand modules/i);
  });

  it("errors and lists every available path when the module path is wrong", () => {
    const result = handleReadSkillModule(registry, {
      skill_id: "demo",
      module_path: "modules/does-not-exist.md",
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("modules/does-not-exist.md");
    expect(result.text).toContain("- modules/10-a.md");
    expect(result.text).toContain("- references/b.md");
  });

  it("lists paths without guessing a module name", () => {
    const result = handleReadSkillModule(registry, { skill_id: "demo" });
    expect(result.isError).toBe(false);
    expect(result.text).toContain("modules/10-a.md");
    expect(result.text).toContain("references/b.md");
    expect(result.text).not.toContain("body of module a");
  });
});

describe("registry on-demand module accessors", () => {
  let tempRoot: string;

  beforeEach(async () => {
    tempRoot = await mkdtemp(path.join(tmpdir(), "skill-registry-mod-"));
    const skillDir = path.join(tempRoot, "demo-skill");
    await mkdir(path.join(skillDir, "modules"), { recursive: true });
    await writeFile(
      path.join(skillDir, "SKILL.md"),
      `---
name: demo-skill
description: registry module accessor fixture
---

# Demo Skill

正文。
`
    );
    await writeFile(
      path.join(skillDir, "modules", "10-a.md"),
      "# A\n\nmodule a content."
    );
    await initializeSkillRegistry({ rootDir: tempRoot, reload: true });
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it("getSkillModuleContent returns content on hit and null on miss", () => {
    expect(getSkillModuleContent("demo-skill", "modules/10-a.md")).toContain(
      "module a content."
    );
    expect(
      getSkillModuleContent("demo-skill", "modules/missing.md")
    ).toBeNull();
    expect(getSkillModuleContent("unknown-skill", "modules/10-a.md")).toBeNull();
  });

  it("listSkillModulePaths returns the relative paths for a skill", () => {
    expect(listSkillModulePaths("demo-skill")).toEqual(["modules/10-a.md"]);
    expect(listSkillModulePaths("unknown-skill")).toEqual([]);
  });
});
