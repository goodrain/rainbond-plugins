import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import type { RequestActor } from "../../shared/types.js";
import {
  canActorUseSkill,
  getRegisteredSkillsForActor,
  initializeSkillRegistry,
} from "./skill-registry.js";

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

describe("skill registry actor filtering", () => {
  it("loads internal skills and only exposes them to matching actors", async () => {
    const root = await mkdtemp(join(tmpdir(), "rainagent-skills-"));
    const publicRoot = join(root, "public");
    const internalRoot = join(root, "internal");
    await writeSkill(publicRoot, "public-skill", [
      "name: public-skill",
      "description: Public skill.",
    ]);
    await writeSkill(internalRoot, "rainagent-kubernetes-ops-guard", [
      "name: rainagent-kubernetes-ops-guard",
      "description: Internal Kubernetes guard.",
      "visibility: internal",
      "required_roles:",
      "  - enterprise_admin",
    ]);

    await initializeSkillRegistry({
      rootDir: publicRoot,
      internalRootDir: internalRoot,
      reload: true,
    });

    expect(
      getRegisteredSkillsForActor(adminActor).map((skill) => skill.id)
    ).toContain("rainagent-kubernetes-ops-guard");
    expect(
      getRegisteredSkillsForActor(normalActor).map((skill) => skill.id)
    ).not.toContain("rainagent-kubernetes-ops-guard");
  });

  it("rejects duplicate skill ids between public and internal sources", async () => {
    const root = await mkdtemp(join(tmpdir(), "rainagent-skills-"));
    const publicRoot = join(root, "public");
    const internalRoot = join(root, "internal");
    await writeSkill(publicRoot, "duplicate-skill", [
      "name: duplicate-skill",
      "description: Public skill.",
    ]);
    await writeSkill(internalRoot, "duplicate-skill", [
      "name: duplicate-skill",
      "description: Internal skill.",
      "visibility: internal",
    ]);

    await expect(
      initializeSkillRegistry({
        rootDir: publicRoot,
        internalRootDir: internalRoot,
        reload: true,
      })
    ).rejects.toThrow(/Duplicate skill id/);
  });

  it("checks required role access without leaking internal skill content", async () => {
    const root = await mkdtemp(join(tmpdir(), "rainagent-skills-"));
    const publicRoot = join(root, "public");
    await writeSkill(publicRoot, "admin-only-skill", [
      "name: admin-only-skill",
      "description: Admin-only public skill.",
      "required_roles:",
      "  - enterprise_admin",
    ]);

    await initializeSkillRegistry({ rootDir: publicRoot, reload: true });
    const [skill] = getRegisteredSkillsForActor(adminActor);

    expect(canActorUseSkill(adminActor, skill)).toBe(true);
    expect(canActorUseSkill(normalActor, skill)).toBe(false);
  });
});

async function writeSkill(
  root: string,
  id: string,
  frontmatterLines: string[]
): Promise<void> {
  const dir = join(root, id);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "SKILL.md"),
    ["---", ...frontmatterLines, "---", "", `# ${id}`].join("\n"),
    "utf8"
  );
}
