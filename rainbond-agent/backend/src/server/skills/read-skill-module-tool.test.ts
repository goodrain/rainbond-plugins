import { describe, expect, it } from "vitest";
import type { RequestActor } from "../../shared/types.js";
import type { CompiledSkill } from "../workflows/compiled-types.js";
import { handleReadSkillModule } from "./read-skill-module-tool.js";

const adminActor: RequestActor = {
  tenantId: "t1",
  userId: "u1",
  username: "admin",
  sourceSystem: "test",
  roles: ["enterprise_admin"],
};

const normalActor: RequestActor = {
  tenantId: "t1",
  userId: "u2",
  username: "user",
  sourceSystem: "test",
  roles: [],
};

describe("read_skill_module actor filtering", () => {
  it("rejects unauthorized reads before returning internal module paths", () => {
    const skill = makeSkill({
      id: "rainagent-kubernetes-ops-guard",
      visibility: "internal",
      requiredRoles: ["enterprise_admin"],
    });
    const registry = {
      getRegisteredSkill: (skillId: string) =>
        skillId === skill.id ? skill : null,
      getSkillModuleContent: () => "sensitive module content",
      listSkillModulePaths: () => ["modules/guard.md"],
    };

    const result = handleReadSkillModule(
      registry,
      {
        skill_id: "rainagent-kubernetes-ops-guard",
        module_path: "modules/guard.md",
      },
      normalActor
    );

    expect(result.isError).toBe(true);
    expect(result.text).toContain("not allowed");
    expect(result.text).not.toContain("modules/guard.md");
    expect(result.text).not.toContain("sensitive module content");
  });

  it("allows authorized actors to read internal modules", () => {
    const skill = makeSkill({
      id: "rainagent-kubernetes-ops-guard",
      visibility: "internal",
      requiredRoles: ["enterprise_admin"],
    });
    const registry = {
      getRegisteredSkill: (skillId: string) =>
        skillId === skill.id ? skill : null,
      getSkillModuleContent: () => "guard module content",
      listSkillModulePaths: () => ["modules/guard.md"],
    };

    const result = handleReadSkillModule(
      registry,
      {
        skill_id: "rainagent-kubernetes-ops-guard",
        module_path: "modules/guard.md",
      },
      adminActor
    );

    expect(result).toEqual({ isError: false, text: "guard module content" });
  });
});

function makeSkill(input: {
  id: string;
  visibility: "public" | "internal";
  requiredRoles: string[];
}): CompiledSkill {
  return {
    id: input.id,
    name: input.id,
    description: "test skill",
    mode: "embedded",
    visibility: input.visibility,
    requiredRoles: input.requiredRoles,
    sourcePath: "/tmp/SKILL.md",
    workflow: { id: input.id, stages: [] },
    narrativeBody: "body",
    siblingNarratives: [],
  };
}

it('does not expose the module index after permission is revoked', () => {
  const listSkillModulePaths = () => ['private-secret-guide.md'];
  const result=handleReadSkillModule({getRegisteredSkill:()=>makeSkill({id:'restricted',visibility:'internal',requiredRoles:['enterprise_admin']}),getSkillModuleContent:()=>null,listSkillModulePaths},{skill_id:'restricted'},normalActor);
  expect(result.isError).toBe(true);
  expect(result.text).not.toContain('private-secret-guide');
});
