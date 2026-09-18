import { readFile } from "node:fs/promises";
import path from "node:path";
import matter from "gray-matter";
import { glob } from "glob";
import MarkdownIt from "markdown-it";
import YAML from "yaml";
import { z } from "zod";
import type {
  CompiledWorkflowBranch,
  CompiledMachineBlockKind,
  CompiledSkill,
  CompiledSkillMode,
  CompiledSkillVisibility,
  CompiledWorkflowDefinition,
  SkillSiblingNarrative,
} from "./compiled-types.js";

// Re-exported so existing importers (tests, registry) keep their import path.
export type { SkillSiblingNarrative } from "./compiled-types.js";

// When set to "on", sibling modules are inlined into narrativeBody verbatim
// (the legacy behavior). This is the rollback escape hatch — the registry
// reads env once at load time, so flipping it requires a reload/restart.
const SKILL_MODULES_INLINE_ENV = "COPILOT_SKILL_MODULES_INLINE";

function isModulesInlineMode(): boolean {
  return process.env[SKILL_MODULES_INLINE_ENV] === "on";
}
interface ParsedMachineBlock {
  kind: CompiledMachineBlockKind;
  raw: string;
}

const MACHINE_BLOCK_KINDS = new Set<CompiledMachineBlockKind>([
  "workflow",
  "tool_policy",
  "output_contract",
]);

const markdownParser = new MarkdownIt();

const skillFrontmatterSchema = z.object({
  name: z.string().min(1),
  description: z.string().min(1),
  mode: z.enum(["embedded", "workspace"]).optional(),
  visibility: z.enum(["public", "internal"]).optional(),
  required_roles: z.array(z.string().min(1)).optional(),
});

const workflowBranchSchema: z.ZodType<CompiledWorkflowBranch> = z.object({
  id: z.string().min(1),
  tool: z.string().min(1),
  args: z.record(z.unknown()).optional(),
  when: z.string().min(1).optional(),
});

const workflowStageSchema = z.object({
  id: z.string().min(1),
  kind: z.string().min(1),
  tool: z.string().min(1).optional(),
  args: z.record(z.unknown()).optional(),
  branches: z.array(workflowBranchSchema).min(1).optional(),
  max_iterations: z.number().int().min(1).max(20).optional(),
  tool_pool: z.array(z.string().min(1)).min(1).optional(),
  exposed_inputs: z.array(z.string().min(1)).optional(),
}).superRefine((stage, ctx) => {
  if (stage.kind === "tool_call" && !stage.tool) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "tool_call stage requires a tool field",
    });
  }
  if (stage.kind === "branch" && (!stage.branches || stage.branches.length === 0)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "branch stage requires at least one branch entry",
    });
  }
  if (stage.kind === "loop") {
    if (stage.max_iterations === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "loop stage requires max_iterations",
      });
    }
    for (const toolName of stage.tool_pool || []) {
      if (!(toolName in toolRequiredArgsMap)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `loop tool_pool entry "${toolName}" is not registered in toolRequiredArgsMap`,
        });
      }
    }
  }
});

const workflowDefinitionSchema = z.object({
  id: z.string().min(1),
  entry: z
    .object({
      intents: z.array(z.string().min(1)).min(1).optional(),
    })
    .optional(),
  input_schema: z
    .object({
      required: z.array(z.string().min(1)).optional(),
      properties: z.record(z.record(z.unknown())).optional(),
    })
    .optional(),
  required_context: z.array(z.string().min(1)).optional(),
  // Stages are optional in source. A SKILL.md without any yaml workflow
  // block becomes a narrative-only skill: the runtime treats its
  // description + body as a system prompt and lets the LLM drive the
  // conversation, instead of going through the compiled state machine.
  // We default to an empty array so downstream code (which expects a
  // non-optional list) doesn't have to pepper itself with null checks.
  stages: z.array(workflowStageSchema).default([]),
});

const genericObjectBlockSchema = z.record(z.unknown());
const toolRequiredArgsMap: Record<string, string[]> = {
  rainbond_query_components: ["enterprise_id", "app_id"],
  rainbond_query_cloud_markets: ["enterprise_id"],
  rainbond_query_local_app_models: ["enterprise_id"],
  rainbond_query_cloud_app_models: ["enterprise_id", "market_name"],
  rainbond_query_app_model_versions: ["enterprise_id", "source", "app_model_id"],
  rainbond_get_component_pods: ["team_name", "region_name", "app_id", "service_id"],
  rainbond_get_pod_detail: [
    "team_name",
    "region_name",
    "app_id",
    "service_id",
    "pod_name",
  ],
  rainbond_get_component_summary: ["team_name", "region_name", "app_id", "service_id"],
  rainbond_get_component_logs: ["team_name", "region_name", "app_id", "service_id"],
  rainbond_get_component_build_logs: [
    "team_name",
    "region_name",
    "app_id",
    "service_id",
    "event_id",
  ],
  rainbond_get_component_events: ["team_name", "region_name", "app_id", "service_id"],
  rainbond_install_app_model: [
    "team_name",
    "region_name",
    "app_id",
    "source",
    "app_model_id",
    "app_model_version",
  ],
  rainbond_get_app_version_overview: ["team_name", "region_name", "app_id"],
  rainbond_list_app_version_snapshots: ["team_name", "region_name", "app_id"],
  rainbond_get_app_version_snapshot_detail: [
    "team_name",
    "region_name",
    "app_id",
    "version_id",
  ],
  rainbond_create_app_version_snapshot: ["team_name", "region_name", "app_id"],
  rainbond_create_app_share_record: ["team_name", "region_name", "app_id"],
  rainbond_get_app_publish_candidates: ["team_name", "region_name", "app_id"],
  rainbond_manage_component_envs: [
    "team_name",
    "region_name",
    "app_id",
    "service_id",
    "operation",
  ],
  rainbond_manage_component_connection_envs: [
    "team_name",
    "region_name",
    "app_id",
    "service_id",
    "operation",
  ],
  rainbond_manage_component_probe: [
    "team_name",
    "region_name",
    "app_id",
    "service_id",
    "operation",
  ],
  rainbond_manage_component_dependency: [
    "team_name",
    "region_name",
    "app_id",
    "service_id",
    "operation",
  ],
  rainbond_rollback_app_version_snapshot: [
    "team_name",
    "region_name",
    "app_id",
    "version_id",
  ],
};

export async function discoverSkillMarkdownFiles(
  rootDir: string
): Promise<string[]> {
  const matched = await glob("*/SKILL.md", {
    cwd: rootDir,
    absolute: true,
    nodir: true,
  });

  return matched.sort();
}

// Skill directory subtrees that are NOT narrative content. Test fixtures and
// recorded eval runs are markdown but they are signals for human reviewers,
// not material the LLM should treat as instructions. Anything else under the
// skill root (root-level *.md, modules/**, references/**, etc.) is treated
// as narrative and concatenated after the SKILL.md body in stable order.
const NON_NARRATIVE_SUBTREES = new Set(["evals", "runs", "tests"]);

export async function discoverSkillSiblingNarratives(
  skillFilePath: string
): Promise<SkillSiblingNarrative[]> {
  const skillDir = path.dirname(skillFilePath);
  const matched = await glob("**/*.md", {
    cwd: skillDir,
    absolute: true,
    nodir: true,
  });

  const siblings: SkillSiblingNarrative[] = [];
  for (const absolutePath of matched) {
    if (absolutePath === skillFilePath) {
      continue;
    }
    const relativePath = path.relative(skillDir, absolutePath);
    const segments = relativePath.split(path.sep);
    if (segments.length > 0 && NON_NARRATIVE_SUBTREES.has(segments[0])) {
      continue;
    }
    const content = await readFile(absolutePath, "utf-8");
    siblings.push({
      relativePath: segments.join("/"),
      content,
    });
  }

  siblings.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  return siblings;
}

export async function loadSkillFromFile(sourcePath: string): Promise<CompiledSkill> {
  const rawContent = await readFile(sourcePath, "utf-8");
  const siblingNarratives = await discoverSkillSiblingNarratives(sourcePath);
  return compileSkillMarkdown({
    sourcePath,
    rawContent,
    siblingNarratives,
  });
}

export async function loadAllSkillsFromFs(rootDir: string): Promise<CompiledSkill[]> {
  const files = await discoverSkillMarkdownFiles(rootDir);
  const skills: CompiledSkill[] = [];
  const errors: string[] = [];

  for (const file of files) {
    try {
      skills.push(await loadSkillFromFile(file));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errors.push(`${file}: ${message}`);
    }
  }

  if (errors.length > 0) {
    throw new Error(
      `Failed to load ${errors.length} skill(s) from ${rootDir}:\n  - ${errors.join("\n  - ")}`
    );
  }

  return skills;
}

export function compileSkillMarkdown(input: {
  sourcePath: string;
  rawContent: string;
  siblingNarratives?: SkillSiblingNarrative[];
}): CompiledSkill {
  const parsedMatter = matter(input.rawContent);
  const frontmatter = skillFrontmatterSchema.parse(parsedMatter.data);
  const blocks = extractMachineBlocks(parsedMatter.content);

  const workflowBlock = blocks.find((block) => block.kind === "workflow");
  // Narrative-only skills omit the workflow block entirely. We synthesize an
  // empty workflow so downstream code (skill registry, capability knowledge,
  // display metadata) keeps working without per-call branches; the absence
  // of stages is the signal to canExecuteCompiledSkill that this skill must
  // run via the narrative path.
  const workflow: CompiledWorkflowDefinition = workflowBlock
    ? workflowDefinitionSchema.parse(
        parseYamlBlock(workflowBlock.raw, "workflow", input.sourcePath)
      )
    : { id: frontmatter.name, stages: [] };
  const toolPolicy = parseOptionalObjectBlock(
    blocks,
    "tool_policy",
    input.sourcePath
  );
  const outputContract = parseOptionalObjectBlock(
    blocks,
    "output_contract",
    input.sourcePath
  );

  const siblingNarratives = input.siblingNarratives || [];
  const compiledSkill: CompiledSkill = {
    id: frontmatter.name,
    name: frontmatter.name,
    description: frontmatter.description,
    mode: (frontmatter.mode || "embedded") as CompiledSkillMode,
    visibility: (frontmatter.visibility || "public") as CompiledSkillVisibility,
    requiredRoles: frontmatter.required_roles || [],
    sourcePath: input.sourcePath,
    workflow,
    toolPolicy,
    outputContract,
    narrativeBody: assembleNarrativeBody(
      frontmatter.name,
      extractNarrativeBody(parsedMatter.content),
      siblingNarratives
    ),
    siblingNarratives,
  };

  validateCompiledSkillContract(compiledSkill);

  return compiledSkill;
}

function extractNarrativeBody(markdownBody: string): string {
  return markdownBody
    .replace(
      /```ya?ml\s+(?:workflow|tool_policy|output_contract)[\s\S]*?\n```\s*/g,
      ""
    )
    .trim();
}

const MODULE_SUMMARY_MAX_LENGTH = 80;

function assembleNarrativeBody(
  skillId: string,
  skillBody: string,
  siblings: SkillSiblingNarrative[]
): string {
  if (siblings.length === 0) {
    return skillBody;
  }
  if (isModulesInlineMode()) {
    return assembleInlinedNarrativeBody(skillBody, siblings);
  }
  return [skillBody, buildModuleIndexSection(skillId, siblings)].join("\n");
}

// Legacy full-inline assembly, kept verbatim for the COPILOT_SKILL_MODULES_INLINE=on
// rollback escape hatch.
function assembleInlinedNarrativeBody(
  skillBody: string,
  siblings: SkillSiblingNarrative[]
): string {
  const sections = [skillBody];
  for (const sibling of siblings) {
    sections.push(
      [
        "",
        "---",
        "",
        `<!-- skill module: ${sibling.relativePath} -->`,
        "",
        sibling.content.trim(),
      ].join("\n")
    );
  }
  return sections.join("\n").trim();
}

// Default mode: emit a compact index of on-demand modules instead of their
// full bodies. The LLM is told to fetch each module via `read_skill_module`
// before executing the corresponding phase.
function buildModuleIndexSection(
  skillId: string,
  siblings: SkillSiblingNarrative[]
): string {
  const header = [
    "",
    "---",
    "",
    "## On-demand skill modules",
    "",
    "The following modules of this skill are NOT inlined. Wherever the text above says " +
      '"Read modules/..." or "see references/...", it refers to these. Call the ' +
      "`read_skill_module` tool with skill_id=" +
      `"${skillId}"` +
      " and the exact module_path to fetch the full content BEFORE executing the " +
      "corresponding phase. Do not guess or improvise the content of an unread module.",
    "",
  ];
  const entries = siblings.map(
    (sibling) =>
      `- \`${sibling.relativePath}\` — ${summarizeModule(sibling.content)}`
  );
  return [...header, ...entries].join("\n");
}

// Derive a one-line label from a module: its first markdown heading, else the
// first non-empty line, truncated to MODULE_SUMMARY_MAX_LENGTH.
function summarizeModule(content: string): string {
  const lines = content.split(/\r?\n/);
  let summary = "";
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }
    const headingMatch = trimmed.match(/^#{1,6}\s+(.*)$/);
    summary = headingMatch ? headingMatch[1].trim() : trimmed;
    break;
  }
  if (summary.length > MODULE_SUMMARY_MAX_LENGTH) {
    return summary.slice(0, MODULE_SUMMARY_MAX_LENGTH - 1).trimEnd() + "…";
  }
  return summary;
}

function parseOptionalObjectBlock(
  blocks: ParsedMachineBlock[],
  kind: Exclude<CompiledMachineBlockKind, "workflow">,
  sourcePath: string
): Record<string, unknown> | undefined {
  const block = blocks.find((candidate) => candidate.kind === kind);
  if (!block) {
    return undefined;
  }

  return genericObjectBlockSchema.parse(
    parseYamlBlock(block.raw, kind, sourcePath)
  );
}

function extractMachineBlocks(markdown: string): ParsedMachineBlock[] {
  const tokens = markdownParser.parse(markdown, {});
  const blocks: ParsedMachineBlock[] = [];

  for (const token of tokens) {
    if (token.type !== "fence") {
      continue;
    }

    const infoParts = token.info
      .trim()
      .split(/\s+/)
      .map((part: string) => part.trim())
      .filter(Boolean);

    if (infoParts.length < 2) {
      continue;
    }

    const [language, kind] = infoParts;
    if (!language || (language !== "yaml" && language !== "yml")) {
      continue;
    }
    if (!kind || !MACHINE_BLOCK_KINDS.has(kind as CompiledMachineBlockKind)) {
      continue;
    }

    blocks.push({
      kind: kind as CompiledMachineBlockKind,
      raw: token.content,
    });
  }

  return blocks;
}

function parseYamlBlock(
  rawBlock: string,
  blockKind: CompiledMachineBlockKind,
  sourcePath: string
): unknown {
  try {
    const parsed = YAML.parse(rawBlock);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("block must parse to an object");
    }
    return parsed;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Failed to parse ${blockKind} block for ${sourcePath}: ${message}`
    );
  }
}

function validateCompiledSkillContract(skill: CompiledSkill): void {
  const declaredContext = new Set(skill.workflow.required_context || []);
  const declaredInputs = new Set<string>([
    ...(skill.workflow.input_schema?.required || []),
    ...Object.keys(skill.workflow.input_schema?.properties || {}),
  ]);

  for (const stage of skill.workflow.stages) {
    if (stage.tool) {
      validateToolInvocation({
        skill,
        location: `stage ${stage.id}`,
        toolName: stage.tool,
        args: stage.args,
        declaredContext,
        declaredInputs,
      });
    }

    for (const branch of stage.branches || []) {
      validateToolInvocation({
        skill,
        location: `stage ${stage.id} branch ${branch.id}`,
        toolName: branch.tool,
        args: branch.args,
        declaredContext,
        declaredInputs,
      });
    }
  }

  for (const stage of skill.workflow.stages) {
    if (stage.kind !== "loop") continue;
    for (const exposed of stage.exposed_inputs || []) {
      if (!declaredInputs.has(exposed)) {
        throw new Error(
          `Skill ${skill.id} loop stage ${stage.id} exposed_inputs references undeclared input "${exposed}"`
        );
      }
    }
  }
}

function validateToolInvocation(params: {
  skill: CompiledSkill;
  location: string;
  toolName: string;
  args: Record<string, unknown> | undefined;
  declaredContext: Set<string>;
  declaredInputs: Set<string>;
}): void {
  const { skill, location, toolName, args, declaredContext, declaredInputs } = params;
  const requiredArgs = toolRequiredArgsMap[toolName] || [];

  for (const requiredArg of requiredArgs) {
    if (!args || !(requiredArg in args)) {
      throw new Error(
        `Skill ${skill.id} ${location} calling ${toolName} is missing required arg "${requiredArg}"`
      );
    }
  }

  if (
    (toolName === "rainbond_query_app_model_versions" ||
      toolName === "rainbond_install_app_model") &&
    sourceMayRequireCloudMarket(args?.source) &&
    (!args || !("market_name" in args))
  ) {
    throw new Error(
      `Skill ${skill.id} ${location} calling ${toolName} must declare "market_name" when source may be cloud`
    );
  }

  validateTemplateReferences(
    args,
    skill,
    location,
    declaredContext,
    declaredInputs
  );
}

function sourceMayRequireCloudMarket(source: unknown): boolean {
  return !(typeof source === "string" && source === "local");
}

function validateTemplateReferences(
  value: unknown,
  skill: CompiledSkill,
  location: string,
  declaredContext: Set<string>,
  declaredInputs: Set<string>
): void {
  if (typeof value === "string" && value.startsWith("$")) {
    if (value.startsWith("$context.")) {
      const contextKey = value.slice("$context.".length);
      if (!declaredContext.has(contextKey)) {
        throw new Error(
          `Skill ${skill.id} ${location} uses undeclared context placeholder ${value}`
        );
      }
      return;
    }

    if (value.startsWith("$input.")) {
      const inputKey = value.slice("$input.".length);
      if (!declaredInputs.has(inputKey)) {
        throw new Error(
          `Skill ${skill.id} ${location} uses undeclared input placeholder ${value}`
        );
      }
      return;
    }

    if (value.startsWith("$actor.")) {
      return;
    }

    throw new Error(
      `Skill ${skill.id} ${location} uses unsupported placeholder ${value}`
    );
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      validateTemplateReferences(
        item,
        skill,
        location,
        declaredContext,
        declaredInputs
      );
    }
    return;
  }

  if (value && typeof value === "object") {
    for (const nestedValue of Object.values(value)) {
      validateTemplateReferences(
        nestedValue,
        skill,
        location,
        declaredContext,
        declaredInputs
      );
    }
  }
}
