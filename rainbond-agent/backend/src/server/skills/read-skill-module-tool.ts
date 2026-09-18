/**
 * Read-only LLM tool `read_skill_module`.
 *
 * On-demand fetch for a single skill module that was NOT inlined into the
 * skill narrative (see skill-loader's module index). The default compile mode
 * emits a compact index of `modules/*.md` / `references/*.md`; this tool lets
 * the LLM pull the full body of one module right before executing the phase
 * that depends on it.
 *
 * Read-only and side-effect free: like `rainbond_get_*` tools it never enters
 * the mutable-tool policy / approval gate.
 */
import type { ToolDefinition } from "../../llm/types.js";
import type { RequestActor } from "../../shared/types.js";
import type { CompiledSkill } from "../workflows/compiled-types.js";
import { canActorUseSkill } from "./skill-registry.js";

export const READ_SKILL_MODULE_TOOL_NAME = "read_skill_module";

export function readSkillModuleToolDefinition(): ToolDefinition {
  return {
    type: "function",
    function: {
      name: READ_SKILL_MODULE_TOOL_NAME,
      description:
        "Fetch the full content of an on-demand skill module listed in the active skill's module index. " +
        "The active skill's narrative shows an 'On-demand skill modules' section with entries like " +
        "`modules/10-context-loading.md`; whenever that narrative tells you to read a module/reference, " +
        "call this tool with the skill_id and the exact module_path BEFORE executing that phase. " +
        "Omit module_path to list available paths first; never guess a path. Read-only and side-effect free.",
      parameters: {
        type: "object",
        properties: {
          skill_id: {
            type: "string",
            description:
              "The id of the active skill that owns the module (e.g. the skill you just expanded).",
          },
          module_path: {
            type: "string",
            description:
              "Exact relative path of the module as shown in the module index, " +
              'e.g. "modules/10-context-loading.md" or "references/quick-reference.md".',
          },
        },
        required: ["skill_id"],
      },
    },
  };
}

/**
 * Minimal registry view the handler needs. Keeping this as an interface (rather
 * than importing the registry directly) makes the handler trivially unit-testable.
 */
export interface SkillModuleRegistry {
  getRegisteredSkill?: (skillId: string) => CompiledSkill | null;
  getSkillModuleContent(skillId: string, modulePath: string): string | null;
  listSkillModulePaths(skillId: string): string[];
}

export interface ReadSkillModuleResult {
  isError: boolean;
  text: string;
}

/**
 * Pure handler: resolves a module by exact path against the registry.
 *
 * On miss (unknown skill OR unknown path) returns an isError result whose text
 * enumerates every available module_path for the skill, so the LLM can
 * self-correct instead of guessing.
 */
export function handleReadSkillModule(
  registry: SkillModuleRegistry,
  args: { skill_id?: unknown; module_path?: unknown },
  actor?: RequestActor
): ReadSkillModuleResult {
  const skillId = typeof args.skill_id === "string" ? args.skill_id.trim() : "";
  const modulePath =
    typeof args.module_path === "string" ? args.module_path.trim() : "";

  if (!skillId) {
    return {
      isError: true,
      text:
        "read_skill_module requires a non-empty skill_id. Omit module_path to list available modules.",
    };
  }

  const skill = registry.getRegisteredSkill?.(skillId);
  if (skill && !canActorUseSkill(actor, skill)) {
    return {
      isError: true,
      text: `Skill "${skillId}" is not allowed for the current actor.`,
    };
  }

  if (!modulePath) {
    const paths = registry.listSkillModulePaths(skillId);
    return {
      isError: paths.length === 0,
      text: paths.length > 0
        ? `Available module_path values for "${skillId}":\n${paths.map(p => `- ${p}`).join("\n")}\nRead only the modules needed for the current phase.`
        : `No on-demand modules are available for skill "${skillId}".`,
    };
  }

  const content = registry.getSkillModuleContent(skillId, modulePath);
  if (content !== null) {
    return { isError: false, text: content };
  }

  const available = registry.listSkillModulePaths(skillId);
  if (available.length === 0) {
    return {
      isError: true,
      text:
        `No on-demand modules are available for skill "${skillId}". ` +
        "Either the skill id is wrong or this skill has no modules — do not call read_skill_module for it.",
    };
  }

  return {
    isError: true,
    text:
      `Module "${modulePath}" was not found for skill "${skillId}". ` +
      `Available module_path values are:\n${available
        .map((p) => `- ${p}`)
        .join("\n")}\nCall read_skill_module again with one of these exact paths.`,
  };
}
