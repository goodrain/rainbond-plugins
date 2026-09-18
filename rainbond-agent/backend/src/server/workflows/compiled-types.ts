export type CompiledSkillMode = "embedded" | "workspace";
export type CompiledSkillVisibility = "public" | "internal";

export type CompiledMachineBlockKind =
  | "workflow"
  | "tool_policy"
  | "output_contract";

export interface CompiledWorkflowBranch {
  id: string;
  tool: string;
  args?: Record<string, unknown>;
  when?: string;
}

export interface CompiledWorkflowStage {
  id: string;
  kind: string;
  tool?: string;
  args?: Record<string, unknown>;
  branches?: CompiledWorkflowBranch[];
  max_iterations?: number;
  tool_pool?: string[];
  exposed_inputs?: string[];
}

export interface CompiledWorkflowInputSchema {
  required?: string[];
  properties?: Record<string, Record<string, unknown>>;
}

export interface CompiledWorkflowDefinition {
  id: string;
  entry?: {
    intents?: string[];
  };
  input_schema?: CompiledWorkflowInputSchema;
  required_context?: string[];
  stages: CompiledWorkflowStage[];
}

/**
 * A markdown file that lives next to a skill's SKILL.md (under modules/ or
 * references/) and is treated as on-demand narrative material. In the default
 * compile mode these are NOT inlined into narrativeBody; the LLM fetches them
 * via the `read_skill_module` tool when the SKILL.md text instructs it to.
 */
export interface SkillSiblingNarrative {
  /** Path relative to the skill directory, using forward slashes, e.g. "modules/10-context-loading.md". */
  relativePath: string;
  content: string;
}

export interface CompiledSkill {
  id: string;
  name: string;
  description: string;
  mode: CompiledSkillMode;
  visibility: CompiledSkillVisibility;
  requiredRoles: string[];
  sourcePath: string;
  workflow: CompiledWorkflowDefinition;
  toolPolicy?: Record<string, unknown>;
  outputContract?: Record<string, unknown>;
  narrativeBody: string;
  /**
   * Sibling markdown modules discovered next to SKILL.md. Always populated
   * (possibly empty). Whether their content is inlined into narrativeBody
   * depends on COPILOT_SKILL_MODULES_INLINE; either way the full content is
   * retained here so the registry can serve it on demand.
   */
  siblingNarratives: SkillSiblingNarrative[];
}

export interface CompileReport {
  generatedAt: string;
  compiled: Array<{
    id: string;
    sourcePath: string;
    stageCount: number;
  }>;
  skipped: Array<{
    sourcePath: string;
    reason: string;
  }>;
  errors: Array<{
    sourcePath: string;
    error: string;
  }>;
}

export interface ToolCallTraceEntry {
  name: string;
  args: Record<string, unknown>;
  output: unknown;
  sequence: number;
  stage_id: string;
  iteration?: number;
}

export type ToolCallTrace = ToolCallTraceEntry[];
