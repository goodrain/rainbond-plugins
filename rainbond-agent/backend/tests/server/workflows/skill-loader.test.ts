// @vitest-environment node
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  compileSkillMarkdown,
  discoverSkillMarkdownFiles,
  discoverSkillSiblingNarratives,
  loadSkillFromFile,
} from "../../../src/server/workflows/skill-loader";

const rainbondSkillsRoot = path.resolve(process.cwd(), "skills-src/rainbond");

describe("skill loader", () => {
  it("discovers vendored rainbond skill markdown files", async () => {
    const discovered = await discoverSkillMarkdownFiles(rainbondSkillsRoot);

    expect(discovered.length).toBeGreaterThanOrEqual(3);
    expect(
      discovered.some((filePath) =>
        filePath.endsWith("rainbond-delivery-verifier/SKILL.md")
      )
    ).toBe(true);
  });

  it("loads the vendored rainbond-delivery-verifier as a narrative-only skill", async () => {
    const compiled = await loadSkillFromFile(
      path.join(rainbondSkillsRoot, "rainbond-delivery-verifier", "SKILL.md")
    );

    expect(compiled).toMatchObject({
      id: "rainbond-delivery-verifier",
      mode: "embedded",
    });
    expect(compiled.workflow.stages).toEqual([]);
    expect(compiled.narrativeBody.length).toBeGreaterThan(500);
    expect(compiled.narrativeBody).toMatch(/delivery|交付|验收/i);
  });

  it("loads the vendored rainbond-template-installer as a narrative-only skill", async () => {
    const compiled = await loadSkillFromFile(
      path.join(rainbondSkillsRoot, "rainbond-template-installer", "SKILL.md")
    );

    expect(compiled).toMatchObject({
      id: "rainbond-template-installer",
      mode: "embedded",
    });
    expect(compiled.workflow.stages).toEqual([]);
    expect(compiled.narrativeBody).toMatch(/rainbond_install_app_model/);
    expect(compiled.narrativeBody).toMatch(/cloud market/i);
  });

  it.skip("LEGACY (pre-narrative) compiles the vendored rainbond-app-version-assistant skill with explicit branch actions", async () => {
    const compiled = await loadSkillFromFile(
      path.join(
        rainbondSkillsRoot,
        "rainbond-app-version-assistant",
        "SKILL.md"
      )
    );

    expect(compiled.workflow.input_schema).toMatchObject({
      properties: {
        version: { type: "string" },
        version_alias: { type: "string" },
        app_version_info: { type: "string" },
        snapshot_mode: { type: "boolean" },
        snapshot_version: { type: "string" },
        version_id: { type: "integer" },
        scope: {
          type: "string",
          enum: ["local", "goodrain"],
        },
        market_name: { type: "string" },
        preferred_app_id: { type: "string" },
        preferred_version: { type: "string" },
      },
    });

    expect(compiled.workflow.stages[3]).toMatchObject({
      id: "execute-version-action",
      kind: "branch",
      branches: [
        {
          id: "inspect-snapshot-detail",
          tool: "rainbond_get_app_version_snapshot_detail",
          args: {
            team_name: "$context.team_name",
            region_name: "$context.region_name",
            app_id: "$context.app_id",
            version_id: "$input.version_id",
          },
        },
        {
          id: "create-snapshot",
          tool: "rainbond_create_app_version_snapshot",
          args: {
            team_name: "$context.team_name",
            region_name: "$context.region_name",
            app_id: "$context.app_id",
            version: "$input.version",
            version_alias: "$input.version_alias",
            app_version_info: "$input.app_version_info",
          },
        },
        {
          id: "create-snapshot-draft",
          tool: "rainbond_create_app_share_record",
          args: {
            team_name: "$context.team_name",
            region_name: "$context.region_name",
            app_id: "$context.app_id",
            snapshot_mode: "$input.snapshot_mode",
            snapshot_version: "$input.snapshot_version",
          },
        },
        {
          id: "inspect-publish-candidates",
          tool: "rainbond_get_app_publish_candidates",
          args: {
            team_name: "$context.team_name",
            region_name: "$context.region_name",
            app_id: "$context.app_id",
            scope: "$input.scope",
            market_name: "$input.market_name",
            preferred_app_id: "$input.preferred_app_id",
            preferred_version: "$input.preferred_version",
          },
        },
        {
          id: "rollback-to-snapshot",
          tool: "rainbond_rollback_app_version_snapshot",
          args: {
            team_name: "$context.team_name",
            region_name: "$context.region_name",
            app_id: "$context.app_id",
            version_id: "$input.version_id",
          },
        },
      ],
    });
  });

  it("rejects tool calls that omit MCP-required args", () => {
    expect(() =>
      compileSkillMarkdown({
        sourcePath: "/tmp/bad-skill/SKILL.md",
        rawContent: `---
name: bad-template-installer
description: Broken example
mode: embedded
---

\`\`\`yaml workflow
id: bad-template-installer
required_context:
  - team_name
  - region_name
  - app_id
input_schema:
  required:
    - source
    - app_model_id
  properties:
    source:
      type: string
      enum: [local, cloud]
    app_model_id:
      type: string
stages:
  - id: install
    kind: tool_call
    tool: rainbond_install_app_model
    args:
      team_name: $context.team_name
      region_name: $context.region_name
      app_id: $context.app_id
      source: $input.source
      app_model_id: $input.app_model_id
  - id: report
    kind: summarize
\`\`\`
`,
      })
    ).toThrow(/rainbond_install_app_model/);
  });

  it("loads the vendored rainbond-fullstack-troubleshooter as a narrative-only skill (no compiled stages)", async () => {
    const compiled = await loadSkillFromFile(
      path.join(
        rainbondSkillsRoot,
        "rainbond-fullstack-troubleshooter",
        "SKILL.md"
      )
    );

    expect(compiled).toMatchObject({
      id: "rainbond-fullstack-troubleshooter",
      mode: "embedded",
    });
    // Narrative-only: no yaml workflow block in SKILL.md → no stages.
    expect(compiled.workflow.stages).toEqual([]);
    // Narrative body must remain non-empty so the LLM gets the playbook.
    expect(compiled.narrativeBody.length).toBeGreaterThan(500);
    expect(compiled.narrativeBody).toMatch(/troubleshoot|排障|排查/i);
  });

  it.skip("LEGACY (pre-narrative) compiles the vendored rainbond-fullstack-troubleshooter skill with MCP-aligned runtime inspection branches", async () => {
    const compiled = await loadSkillFromFile(
      path.join(
        rainbondSkillsRoot,
        "rainbond-fullstack-troubleshooter",
        "SKILL.md"
      )
    );

    expect(compiled).toMatchObject({
      id: "rainbond-fullstack-troubleshooter",
      mode: "embedded",
      workflow: {
        id: "rainbond-fullstack-troubleshooter",
        required_context: ["team_name", "region_name", "app_id"],
      },
      outputContract: {
        schema_ref: "./schemas/troubleshoot-result.schema.yaml",
        top_level_object: "TroubleshootResult",
      },
    });

    expect(compiled.workflow.input_schema).toMatchObject({
      properties: {
        service_id: { type: "string" },
        inspection_mode: {
          type: "string",
          enum: [
            "summary",
            "events",
            "pods",
            "pod_detail",
            "logs",
            "build_logs",
            "envs",
            "connection_envs",
            "dependency",
            "probe",
          ],
        },
        pod_name: { type: "string" },
        event_id: { type: "string" },
        action: {
          type: "string",
          enum: ["service", "container"],
        },
        lines: { type: "integer" },
        container_name: { type: "string" },
        follow: { type: "boolean" },
        envs: { type: "array" },
        build_env_dict: { type: "object" },
        dep_service_id: { type: "string" },
        open_inner: { type: "boolean" },
        container_port: { type: "integer" },
        attr_name: { type: "string" },
        attr_value: { type: "string" },
        probe_id: { type: "string" },
        mode: { type: "string" },
        port: { type: "integer" },
        path: { type: "string" },
        cmd: { type: "string" },
      },
    });

    expect(compiled.workflow.stages.map((stage) => stage.id)).toEqual([
      "resolve-scope",
      "inspect-app",
      "inspect-components",
      "investigate",
      "classify-and-repair",
      "report",
    ]);

    expect(compiled.workflow.stages[3]).toMatchObject({
      id: "investigate",
      kind: "loop",
      max_iterations: 12,
      exposed_inputs: [
        "service_id",
        "inspection_mode",
        "pod_name",
        "event_id",
        "action",
        "lines",
        "container_name",
        "follow",
        "repair_action",
        "envs",
        "build_env_dict",
        "dep_service_id",
        "open_inner",
        "container_port",
        "attr_name",
        "attr_value",
        "probe_id",
        "mode",
        "port",
        "path",
        "cmd",
      ],
    });

    expect(compiled.workflow.stages[4]).toMatchObject({
      id: "classify-and-repair",
      kind: "branch",
      branches: [
        {
          id: "replace-build-envs",
          tool: "rainbond_manage_component_envs",
          args: {
            team_name: "$context.team_name",
            region_name: "$context.region_name",
            app_id: "$context.app_id",
            service_id: "$input.service_id",
            operation: "replace_build_envs",
            build_env_dict: "$input.build_env_dict",
          },
        },
        {
          id: "upsert-runtime-envs",
          tool: "rainbond_manage_component_envs",
          args: {
            team_name: "$context.team_name",
            region_name: "$context.region_name",
            app_id: "$context.app_id",
            service_id: "$input.service_id",
            operation: "upsert",
            envs: "$input.envs",
          },
        },
        {
          id: "create-connection-env",
          tool: "rainbond_manage_component_connection_envs",
          args: {
            team_name: "$context.team_name",
            region_name: "$context.region_name",
            app_id: "$context.app_id",
            service_id: "$input.service_id",
            operation: "create",
            attr_name: "$input.attr_name",
            attr_value: "$input.attr_value",
          },
        },
        {
          id: "add-dependency",
          tool: "rainbond_manage_component_dependency",
          args: {
            team_name: "$context.team_name",
            region_name: "$context.region_name",
            app_id: "$context.app_id",
            service_id: "$input.service_id",
            operation: "add",
            dep_service_id: "$input.dep_service_id",
            open_inner: "$input.open_inner",
            container_port: "$input.container_port",
          },
        },
        {
          id: "update-probe",
          tool: "rainbond_manage_component_probe",
          args: {
            team_name: "$context.team_name",
            region_name: "$context.region_name",
            app_id: "$context.app_id",
            service_id: "$input.service_id",
            operation: "update",
            probe_id: "$input.probe_id",
            mode: "$input.mode",
            port: "$input.port",
            path: "$input.path",
            cmd: "$input.cmd",
          },
        },
      ],
    });

    expect(compiled.toolPolicy).toMatchObject({
      preferred_tools: expect.arrayContaining([
        "rainbond_get_component_pods",
        "rainbond_get_pod_detail",
        "rainbond_get_component_build_logs",
      ]),
    });
  });

  it("rejects loop stage missing max_iterations", () => {
    const md = `---
name: t-loop-missing-max
description: test skill
---

\`\`\`yaml workflow
id: t-loop-missing-max
required_context:
  - team_name
  - region_name
  - app_id
input_schema:
  properties: {}
stages:
  - id: investigate
    kind: loop
\`\`\`
`;
    expect(() =>
      compileSkillMarkdown({ sourcePath: "/fake/SKILL.md", rawContent: md })
    ).toThrow(/max_iterations/);
  });

  it("rejects loop stage with max_iterations out of range", () => {
    const md = `---
name: t-loop-bounds
description: test skill
---

\`\`\`yaml workflow
id: t-loop-bounds
required_context:
  - team_name
  - region_name
  - app_id
input_schema:
  properties: {}
stages:
  - id: investigate
    kind: loop
    max_iterations: 99
\`\`\`
`;
    expect(() =>
      compileSkillMarkdown({ sourcePath: "/fake/SKILL.md", rawContent: md })
    ).toThrow(/max_iterations/);
  });

  it("accepts loop tool_pool entries that include mutating tools (approval is enforced at runtime, not via static schema)", () => {
    const md = `---
name: t-loop-mutating
description: test skill
---

\`\`\`yaml workflow
id: t-loop-mutating
required_context:
  - team_name
  - region_name
  - app_id
input_schema:
  properties: {}
stages:
  - id: investigate
    kind: loop
    max_iterations: 4
    tool_pool:
      - rainbond_get_component_summary
      - rainbond_manage_component_envs
\`\`\`
`;
    const compiled = compileSkillMarkdown({
      sourcePath: "/fake/SKILL.md",
      rawContent: md,
    });
    expect(compiled.workflow.stages[0]).toMatchObject({
      kind: "loop",
      tool_pool: [
        "rainbond_get_component_summary",
        "rainbond_manage_component_envs",
      ],
    });
  });

  it("rejects loop tool_pool entries unknown to required-args registry", () => {
    const md = `---
name: t-loop-unknown
description: test skill
---

\`\`\`yaml workflow
id: t-loop-unknown
required_context:
  - team_name
  - region_name
  - app_id
input_schema:
  properties: {}
stages:
  - id: investigate
    kind: loop
    max_iterations: 4
    tool_pool:
      - rainbond_does_not_exist
\`\`\`
`;
    expect(() =>
      compileSkillMarkdown({ sourcePath: "/fake/SKILL.md", rawContent: md })
    ).toThrow(/rainbond_does_not_exist/);
  });

  it("rejects loop exposed_inputs not declared in input_schema.properties", () => {
    const md = `---
name: t-loop-exposed
description: test skill
---

\`\`\`yaml workflow
id: t-loop-exposed
required_context:
  - team_name
  - region_name
  - app_id
input_schema:
  properties:
    service_id:
      type: string
stages:
  - id: investigate
    kind: loop
    max_iterations: 4
    exposed_inputs:
      - bogus_field
\`\`\`
`;
    expect(() =>
      compileSkillMarkdown({ sourcePath: "/fake/SKILL.md", rawContent: md })
    ).toThrow(/bogus_field/);
  });

  it("accepts a valid loop stage", () => {
    const md = `---
name: t-loop-ok
description: test skill
---

\`\`\`yaml workflow
id: t-loop-ok
required_context:
  - team_name
  - region_name
  - app_id
input_schema:
  properties:
    service_id:
      type: string
stages:
  - id: investigate
    kind: loop
    max_iterations: 4
    tool_pool:
      - rainbond_get_component_summary
    exposed_inputs:
      - service_id
\`\`\`
`;
    const compiled = compileSkillMarkdown({
      sourcePath: "/fake/SKILL.md",
      rawContent: md,
    });
    expect(compiled.workflow.stages[0]).toMatchObject({
      id: "investigate",
      kind: "loop",
      max_iterations: 4,
      tool_pool: ["rainbond_get_component_summary"],
      exposed_inputs: ["service_id"],
    });
  });

  describe("sibling narrative discovery", () => {
    const INLINE_ENV = "COPILOT_SKILL_MODULES_INLINE";

    async function makeDemoSkill(): Promise<{
      tempRoot: string;
      skillFile: string;
    }> {
      const tempRoot = await mkdtemp(path.join(tmpdir(), "skill-loader-"));
      const skillDir = path.join(tempRoot, "demo-skill");
      await mkdir(path.join(skillDir, "modules"), { recursive: true });
      await mkdir(path.join(skillDir, "references"), { recursive: true });
      await mkdir(path.join(skillDir, "tests"), { recursive: true });

      await writeFile(
        path.join(skillDir, "SKILL.md"),
        `---
name: demo-skill
description: demo skill for sibling narrative discovery
---

# Demo Skill

主入口正文。Read modules/10-first-step.md before phase one.
`
      );
      await writeFile(
        path.join(skillDir, "modules", "20-second-step.md"),
        "# Second Step\n\nstep two body."
      );
      await writeFile(
        path.join(skillDir, "modules", "10-first-step.md"),
        "# First Step\n\nstep one body."
      );
      await writeFile(
        path.join(skillDir, "references", "lookup-table.md"),
        "# Lookup Table\n\nreference body."
      );
      await writeFile(
        path.join(skillDir, "tests", "excluded.md"),
        "# Excluded\n\nexcluded body that must NOT leak into narrative."
      );

      return { tempRoot, skillFile: path.join(skillDir, "SKILL.md") };
    }

    it("discovers siblings in stable order excluding non-narrative subtrees", async () => {
      const { tempRoot, skillFile } = await makeDemoSkill();
      try {
        const siblings = await discoverSkillSiblingNarratives(skillFile);
        expect(siblings.map((s) => s.relativePath)).toEqual([
          "modules/10-first-step.md",
          "modules/20-second-step.md",
          "references/lookup-table.md",
        ]);
      } finally {
        await rm(tempRoot, { recursive: true, force: true });
      }
    });

    it("default mode emits a module index (no module bodies) and retains siblingNarratives", async () => {
      const previous = process.env[INLINE_ENV];
      delete process.env[INLINE_ENV];
      const { tempRoot, skillFile } = await makeDemoSkill();
      try {
        const compiled = await loadSkillFromFile(skillFile);

        // SKILL.md body is preserved.
        expect(compiled.narrativeBody).toContain("主入口正文");
        // Index header + guidance text present.
        expect(compiled.narrativeBody).toContain("## On-demand skill modules");
        expect(compiled.narrativeBody).toContain("read_skill_module");
        expect(compiled.narrativeBody).toContain('skill_id="demo-skill"');
        // Index entries reference exact paths with derived summaries.
        expect(compiled.narrativeBody).toContain(
          "- `modules/10-first-step.md` — First Step"
        );
        expect(compiled.narrativeBody).toContain(
          "- `references/lookup-table.md` — Lookup Table"
        );
        // Module bodies are NOT inlined.
        expect(compiled.narrativeBody).not.toContain("step one body");
        expect(compiled.narrativeBody).not.toContain("step two body");
        expect(compiled.narrativeBody).not.toContain("reference body");
        // Excluded subtree never appears.
        expect(compiled.narrativeBody).not.toContain("excluded body");

        // siblingNarratives carries the full content for on-demand serving.
        expect(compiled.siblingNarratives.map((s) => s.relativePath)).toEqual([
          "modules/10-first-step.md",
          "modules/20-second-step.md",
          "references/lookup-table.md",
        ]);
        const firstStep = compiled.siblingNarratives.find(
          (s) => s.relativePath === "modules/10-first-step.md"
        );
        expect(firstStep?.content).toContain("step one body");
      } finally {
        if (previous === undefined) {
          delete process.env[INLINE_ENV];
        } else {
          process.env[INLINE_ENV] = previous;
        }
        await rm(tempRoot, { recursive: true, force: true });
      }
    });

    it("COPILOT_SKILL_MODULES_INLINE=on reproduces the legacy full inline body", async () => {
      const previous = process.env[INLINE_ENV];
      process.env[INLINE_ENV] = "on";
      const { tempRoot, skillFile } = await makeDemoSkill();
      try {
        const compiled = await loadSkillFromFile(skillFile);

        expect(compiled.narrativeBody).toContain("主入口正文");
        expect(compiled.narrativeBody).toContain(
          "<!-- skill module: modules/10-first-step.md -->"
        );
        expect(compiled.narrativeBody.indexOf("step one body")).toBeLessThan(
          compiled.narrativeBody.indexOf("step two body")
        );
        expect(compiled.narrativeBody.indexOf("step two body")).toBeLessThan(
          compiled.narrativeBody.indexOf("reference body")
        );
        expect(compiled.narrativeBody).not.toContain("excluded body");
        // No on-demand index in inline mode.
        expect(compiled.narrativeBody).not.toContain("## On-demand skill modules");
        // siblingNarratives still populated in inline mode.
        expect(compiled.siblingNarratives).toHaveLength(3);
      } finally {
        if (previous === undefined) {
          delete process.env[INLINE_ENV];
        } else {
          process.env[INLINE_ENV] = previous;
        }
        await rm(tempRoot, { recursive: true, force: true });
      }
    });

    it("a skill with no siblings has an unchanged narrative body and empty siblingNarratives", async () => {
      const tempRoot = await mkdtemp(path.join(tmpdir(), "skill-loader-"));
      try {
        const skillDir = path.join(tempRoot, "lonely-skill");
        await mkdir(skillDir, { recursive: true });
        await writeFile(
          path.join(skillDir, "SKILL.md"),
          `---
name: lonely-skill
description: skill with no sibling modules
---

# Lonely Skill

只有正文，没有模块。
`
        );
        const compiled = await loadSkillFromFile(
          path.join(skillDir, "SKILL.md")
        );
        expect(compiled.narrativeBody).not.toContain("## On-demand skill modules");
        expect(compiled.narrativeBody.trim()).toMatch(/只有正文，没有模块。$/);
        expect(compiled.siblingNarratives).toEqual([]);
      } finally {
        await rm(tempRoot, { recursive: true, force: true });
      }
    });
  });
});
