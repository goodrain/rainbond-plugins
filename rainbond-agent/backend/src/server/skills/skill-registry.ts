import { access } from "node:fs/promises";
import path from "node:path";
import { loadAllSkillsFromFs } from "../workflows/skill-loader.js";
import type { CompiledSkill } from "../workflows/compiled-types.js";
import type { RequestActor } from "../../shared/types.js";
import {
  readSkillSourceConfig,
  resolveSkillSource,
  type ResolvedSkillSource,
} from "./skill-source.js";

export interface SkillCapabilityKnowledge {
  useWhen: string;
  avoidWhen: string;
  preferredTools: string[];
  scopeHint: string;
  vocabulary?: string[];
}

export interface SkillDisplayMetadata {
  id: string;
  title: string;
  summary: string;
  stages: Array<{
    id: string;
    label: string;
  }>;
}

interface RegistryState {
  skills: CompiledSkill[];
  byId: Map<string, CompiledSkill>;
  source: ResolvedSkillSource;
  loadedAt: Date;
}

let state: RegistryState | null = null;
let pendingInit: Promise<void> | null = null;

function makeLocalSource(rootDir: string): ResolvedSkillSource {
  return {
    rootDir,
    sha: "local",
    channel: "local",
    source: "local",
    profile: "embedded",
  };
}

export async function initializeSkillRegistry(opts?: {
  source?: ResolvedSkillSource;
  rootDir?: string;
  internalRootDir?: string;
  reload?: boolean;
}): Promise<void> {
  if (state && !opts?.reload) {
    return;
  }
  if (pendingInit && !opts?.reload) {
    return pendingInit;
  }

  pendingInit = (async () => {
    let source: ResolvedSkillSource;
    if (opts?.source) {
      source = opts.source;
    } else if (opts?.rootDir) {
      source = makeLocalSource(opts.rootDir);
    } else {
      source = await resolveSkillSource(readSkillSourceConfig());
    }
    const skills = await loadRegistrySkills(source.rootDir, opts?.internalRootDir);
    const sorted = [...skills].sort((a, b) => a.id.localeCompare(b.id));
    state = {
      skills: sorted,
      byId: new Map(sorted.map((skill) => [skill.id, skill])),
      source,
      loadedAt: new Date(),
    };
  })();

  try {
    await pendingInit;
  } finally {
    pendingInit = null;
  }
}

export function getCurrentSkillSource(): ResolvedSkillSource {
  return ensureInitialized().source;
}

export function getSkillRegistryLoadedAt(): Date {
  return ensureInitialized().loadedAt;
}

/**
 * Reload the registry, optionally pinning to a specific sha.
 *
 * When `sha` is given, env is read but cdn mode is required (pinning on
 * a local-mode deployment makes no sense and is rejected). Otherwise the
 * full env-based resolution runs again — picking up channel changes or
 * fresh tarballs.
 */
export async function performSkillReload(opts: {
  sha?: string;
}): Promise<{
  from: ResolvedSkillSource;
  to: ResolvedSkillSource;
  durationMs: number;
}> {
  const from = getCurrentSkillSource();
  const startedAt = Date.now();
  if (opts.sha) {
    const baseConfig = readSkillSourceConfig();
    if (baseConfig.mode !== "cdn") {
      throw new Error(
        "performSkillReload: pinning sha requires RAINBOND_SKILLS_SOURCE=cdn"
      );
    }
    const source = await resolveSkillSource({
      ...baseConfig,
      pinnedSha: opts.sha,
    });
    await initializeSkillRegistry({ source, reload: true });
  } else {
    await initializeSkillRegistry({ reload: true });
  }
  return {
    from,
    to: getCurrentSkillSource(),
    durationMs: Date.now() - startedAt,
  };
}

function ensureInitialized(): RegistryState {
  if (!state) {
    throw new Error(
      "Skill registry has not been initialized. Call initializeSkillRegistry() before accessing skills."
    );
  }
  return state;
}

export function getRegisteredSkills(): CompiledSkill[] {
  return ensureInitialized().skills;
}

export function getRegisteredSkillsForActor(actor?: RequestActor): CompiledSkill[] {
  return getRegisteredSkills().filter((skill) => canActorUseSkill(actor, skill));
}

export function canActorUseSkill(
  actor: RequestActor | undefined,
  skill: CompiledSkill
): boolean {
  if (skill.requiredRoles.length === 0) {
    return true;
  }
  const roles = new Set(actor?.roles || []);
  return skill.requiredRoles.some((role) => roles.has(role));
}

export function getRegisteredSkill(skillId: string): CompiledSkill | null {
  return ensureInitialized().byId.get(skillId) || null;
}

export function isSkillRegistryInitialized(): boolean {
  return state !== null;
}

export function getSkillNarrativeBody(skillId: string): string {
  const skill = getRegisteredSkill(skillId);
  return skill?.narrativeBody || "";
}

/**
 * Fetch the full content of a single on-demand skill module by its exact
 * relative path (e.g. "modules/10-context-loading.md"). Returns null when the
 * skill is unknown or no sibling narrative matches the path.
 *
 * Match is exact against the pre-computed relativePath list, so there is no
 * filesystem access and no path-traversal surface.
 */
export function getSkillModuleContent(
  skillId: string,
  modulePath: string
): string | null {
  const skill = getRegisteredSkill(skillId);
  if (!skill) {
    return null;
  }
  const match = skill.siblingNarratives.find(
    (sibling) => sibling.relativePath === modulePath
  );
  return match ? match.content : null;
}

/** List the relative paths of all on-demand modules for a skill (empty if unknown). */
export function listSkillModulePaths(skillId: string): string[] {
  const skill = getRegisteredSkill(skillId);
  if (!skill) {
    return [];
  }
  return skill.siblingNarratives.map((sibling) => sibling.relativePath);
}

export function getSkillDisplayMetadata(): SkillDisplayMetadata[] {
  return getRegisteredSkills().map(deriveDisplayMetadata);
}

export function getSkillDisplayMetadataForActor(
  actor?: RequestActor
): SkillDisplayMetadata[] {
  return getRegisteredSkillsForActor(actor).map(deriveDisplayMetadata);
}

export function getSkillDisplayMetadataById(
  skillId: string
): SkillDisplayMetadata | null {
  const skill = getRegisteredSkill(skillId);
  return skill ? deriveDisplayMetadata(skill) : null;
}

export function getSkillCapabilityKnowledgeMap(): Record<
  string,
  SkillCapabilityKnowledge
> {
  return Object.fromEntries(
    getRegisteredSkills().map((skill) => [
      skill.id,
      deriveCapabilityKnowledge(skill),
    ])
  );
}

export function getSkillCapabilityKnowledgeMapForActor(
  actor?: RequestActor
): Record<string, SkillCapabilityKnowledge> {
  return Object.fromEntries(
    getRegisteredSkillsForActor(actor).map((skill) => [
      skill.id,
      deriveCapabilityKnowledge(skill),
    ])
  );
}

export function getSkillCapabilityKnowledge(
  skillId: string
): SkillCapabilityKnowledge | undefined {
  const skill = getRegisteredSkill(skillId);
  return skill ? deriveCapabilityKnowledge(skill) : undefined;
}

function deriveDisplayMetadata(skill: CompiledSkill): SkillDisplayMetadata {
  return {
    id: skill.id,
    title: skill.name,
    summary: skill.description,
    stages: skill.workflow.stages.map((stage) => ({
      id: stage.id,
      label: stage.kind,
    })),
  };
}

function deriveCapabilityKnowledge(skill: CompiledSkill): SkillCapabilityKnowledge {
  const intents = skill.workflow.entry?.intents || [];
  const preferredTools = readPreferredTools(skill.toolPolicy);
  const requiredContext = skill.workflow.required_context || [];

  return {
    useWhen:
      intents.length > 0 ? intents.join(" / ") : skill.description,
    avoidWhen: "Not provided in the machine-readable contract yet.",
    preferredTools,
    scopeHint:
      requiredContext.length > 0
        ? `Requires context: ${requiredContext.join(", ")}`
        : "Prefer existing session context.",
    vocabulary: [],
  };
}

function readPreferredTools(
  toolPolicy: Record<string, unknown> | undefined
): string[] {
  if (!toolPolicy) {
    return [];
  }
  const value = toolPolicy.preferred_tools;
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === "string");
}

async function loadRegistrySkills(
  publicRootDir: string,
  internalRootDir = defaultInternalSkillRoot()
): Promise<CompiledSkill[]> {
  const publicSkills = await loadAllSkillsFromFs(publicRootDir);
  const internalSkills = (await directoryExists(internalRootDir))
    ? await loadAllSkillsFromFs(internalRootDir)
    : [];
  const seen = new Map<string, string>();
  for (const skill of [...publicSkills, ...internalSkills]) {
    const previous = seen.get(skill.id);
    if (previous) {
      throw new Error(
        `Duplicate skill id "${skill.id}" found in ${previous} and ${skill.sourcePath}`
      );
    }
    seen.set(skill.id, skill.sourcePath);
  }
  return [...publicSkills, ...internalSkills];
}

function defaultInternalSkillRoot(): string {
  return path.resolve(process.cwd(), "skills-src", "rainagent-internal");
}

async function directoryExists(dir: string): Promise<boolean> {
  try {
    await access(dir);
    return true;
  } catch {
    return false;
  }
}
