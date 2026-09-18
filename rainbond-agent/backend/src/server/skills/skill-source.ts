import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { extract } from "tar";

const LATEST_FILE = "LATEST";
const SKILL_PROFILE = "embedded" as const;
const PLATFORM_TRANSPORT = "mcp" as const;
const CHANNEL_MANIFEST_VERSION = 1;
const PROFILE_MANIFEST_FILE = "rainskills-profile.json";
const PROFILE_MANIFEST_VERSION = 1;
const inFlightArtifactDownloads = new Map<string, Promise<void>>();

/**
 * Allowed top-level entries in an extracted skill tree. Anything else
 * triggers a poisoning-defense rejection. Matches what `git archive` would
 * produce from the rainskills public repo (see rainbond-skills/CLAUDE.md §6.2).
 */
const ALLOWED_TOP_LEVEL_PATTERNS: RegExp[] = [
  /^rainbond-[\w-]+$/,
  /^tests$/,
  /^docs$/,
  /^\.github$/,
  /^README\.md$/,
  /^LICENSE$/,
  /^install\.sh$/,
  /^\.gitignore$/,
  /^CLAUDE\.md$/,
  /^AGENTS\.md$/,
  /^rainskills-profile\.json$/,
];

export type SkillSourceMode = "local" | "cdn";
export type SkillSourceChannel = "stable" | "canary";

export interface SkillSourceConfig {
  mode: SkillSourceMode;
  cdnBaseUrl?: string;
  channel?: SkillSourceChannel;
  pinnedSha?: string;
  cacheDir?: string;
  vendorFallbackDir?: string;
}

export type ResolvedSkillSourceKind = "local" | "cdn" | "fallback";
export type SkillSourceProfile = typeof SKILL_PROFILE;

export interface ResolvedSkillSource {
  rootDir: string;
  sha: string;
  channel: string;
  source: ResolvedSkillSourceKind;
  profile: SkillSourceProfile;
}

interface ChannelManifest {
  sha: string;
  profile: typeof SKILL_PROFILE;
  transport: typeof PLATFORM_TRANSPORT;
  tarball_url: string;
  manifest_version: typeof CHANNEL_MANIFEST_VERSION;
}

interface EmbeddedProfileManifest {
  manifest_version: typeof PROFILE_MANIFEST_VERSION;
  profile: typeof SKILL_PROFILE;
  source_revision: string;
  runtime_contract: {
    platform_transport: typeof PLATFORM_TRANSPORT;
  };
}

/**
 * Skills that MUST exist in any valid skill tree (CDN tarball or vendor).
 * If any of these are missing after extraction, the tree is rejected
 * (treated as tarball poisoning or upstream regression).
 */
const REQUIRED_SKILL_FILES = [
  "rainbond-app-assistant/SKILL.md",
  "rainbond-fullstack-bootstrap/SKILL.md",
];

async function isDirectory(p: string): Promise<boolean> {
  try {
    const st = await stat(p);
    return st.isDirectory();
  } catch {
    return false;
  }
}

async function isFile(p: string): Promise<boolean> {
  try {
    const st = await stat(p);
    return st.isFile();
  } catch {
    return false;
  }
}

const DEFAULT_CDN_BASE = "https://get.rainbond.com/rainskills";
const DEFAULT_CACHE_DIR = "/tmp/rainagent-skills";

function defaultVendorDir(): string {
  return path.resolve(process.cwd(), "skills-src", "rainbond");
}

/**
 * Translate process.env into a SkillSourceConfig.
 *
 * Precedence (highest first):
 *   1. RAINBOND_SKILLS_DIR        → local mode, that dir as vendor (back-compat / tests)
 *   2. RAINBOND_SKILLS_SOURCE     → 'local' | 'cdn'
 *   3. RAINBOND_SKILLS_VERSION    → pin to specific sha (overrides channel inside cdn mode)
 *   4. RAINBOND_SKILLS_CHANNEL    → 'stable' (default) | 'canary'
 */
export function readSkillSourceConfig(
  env: NodeJS.ProcessEnv = process.env
): SkillSourceConfig {
  const explicitDir = env.RAINBOND_SKILLS_DIR?.trim();
  if (explicitDir) {
    return { mode: "local", vendorFallbackDir: explicitDir };
  }

  const vendor = defaultVendorDir();
  const sourceRaw = env.RAINBOND_SKILLS_SOURCE?.trim().toLowerCase() ?? "local";

  if (sourceRaw === "local") {
    return { mode: "local", vendorFallbackDir: vendor };
  }
  if (sourceRaw !== "cdn") {
    throw new Error(
      `skill-source: unknown RAINBOND_SKILLS_SOURCE='${sourceRaw}' (expected 'local' or 'cdn')`
    );
  }

  const channelRaw = env.RAINBOND_SKILLS_CHANNEL?.trim().toLowerCase();
  let channel: SkillSourceChannel = "stable";
  if (channelRaw) {
    if (channelRaw !== "stable" && channelRaw !== "canary") {
      throw new Error(
        `skill-source: unknown RAINBOND_SKILLS_CHANNEL='${channelRaw}' (expected 'stable' or 'canary')`
      );
    }
    channel = channelRaw;
  }

  return {
    mode: "cdn",
    cdnBaseUrl: env.RAINBOND_SKILLS_CDN_BASE?.trim() || DEFAULT_CDN_BASE,
    channel,
    pinnedSha: env.RAINBOND_SKILLS_VERSION?.trim() || undefined,
    cacheDir: env.RAINBOND_SKILLS_CACHE_DIR?.trim() || DEFAULT_CACHE_DIR,
    vendorFallbackDir: vendor,
  };
}

export async function resolveSkillSource(
  config: SkillSourceConfig
): Promise<ResolvedSkillSource> {
  if (config.mode === "local") {
    return resolveLocalMode(config);
  }
  return resolveCdnMode(config);
}

async function resolveLocalMode(
  config: SkillSourceConfig
): Promise<ResolvedSkillSource> {
  const vendor = config.vendorFallbackDir;
  if (!vendor) {
    throw new Error(
      "skill-source: mode=local requires vendorFallbackDir to be set"
    );
  }
  if (!(await isDirectory(vendor))) {
    throw new Error(`skill-source: vendor directory not found at ${vendor}`);
  }
  return {
    rootDir: vendor,
    sha: "local",
    channel: "local",
    source: "local",
    profile: SKILL_PROFILE,
  };
}

async function resolveCdnMode(
  config: SkillSourceConfig
): Promise<ResolvedSkillSource> {
  const baseUrl = config.cdnBaseUrl;
  const cacheDir = config.cacheDir;
  if (!baseUrl) {
    throw new Error("skill-source: mode=cdn requires cdnBaseUrl");
  }
  if (!cacheDir) {
    throw new Error("skill-source: mode=cdn requires cacheDir");
  }

  const errors: string[] = [];
  const profileCacheDir = path.join(cacheDir, SKILL_PROFILE);

  if (config.pinnedSha) {
    const pinnedSha = validateSha(config.pinnedSha, "pinned skill version");
    try {
      return await tryCdn(
        { ...config, pinnedSha },
        baseUrl,
        profileCacheDir
      );
    } catch (err) {
      const exactCache = await tryExactCache(
        profileCacheDir,
        pinnedSha,
        "pinned"
      );
      if (exactCache) {
        return exactCache;
      }
      throw new Error(
        `skill-source: pinned version '${pinnedSha}' unavailable → cdn: ${formatError(err)} | cache: exact embedded cache not found`
      );
    }
  }

  // Layer 1: try CDN
  try {
    return await tryCdn(config, baseUrl, profileCacheDir);
  } catch (err) {
    errors.push(`cdn: ${formatError(err)}`);
  }

  // Layer 2: try cache (LATEST pointer)
  try {
    const cached = await tryCacheFallback(profileCacheDir);
    if (cached) {
      return cached;
    }
    errors.push("cache: no LATEST sha available");
  } catch (err) {
    errors.push(`cache: ${formatError(err)}`);
  }

  // Layer 3: try vendor
  try {
    return await tryVendorFallback(config);
  } catch (err) {
    errors.push(`vendor: ${formatError(err)}`);
  }

  throw new Error(
    `skill-source: all sources failed → ${errors.join(" | ")}`
  );
}

async function tryCdn(
  config: SkillSourceConfig,
  baseUrl: string,
  cacheDir: string
): Promise<ResolvedSkillSource> {
  // Decide target sha: pinned > channel manifest
  let targetSha: string;
  let channelLabel: string;
  let tarballUrl: string;
  if (config.pinnedSha) {
    targetSha = validateSha(config.pinnedSha, "pinned skill version");
    channelLabel = "pinned";
    tarballUrl = `${normalizeCdnBase(baseUrl)}/profiles/${SKILL_PROFILE}/rainskills-${SKILL_PROFILE}-${targetSha}.tar.gz`;
  } else {
    const channel = config.channel ?? "stable";
    const manifest = await fetchChannelManifest(baseUrl, channel);
    targetSha = manifest.sha;
    channelLabel = channel;
    tarballUrl = manifest.tarball_url;
  }

  const cacheTarget = path.join(cacheDir, targetSha);
  if (await isValidEmbeddedSkillTree(cacheTarget, targetSha)) {
    await writeLatest(cacheDir, targetSha);
    return {
      rootDir: cacheTarget,
      sha: targetSha,
      channel: channelLabel,
      source: "cdn",
      profile: SKILL_PROFILE,
    };
  }

  await ensureEmbeddedArtifact(
    cacheDir,
    cacheTarget,
    targetSha,
    tarballUrl
  );
  await writeLatest(cacheDir, targetSha);

  return {
    rootDir: cacheTarget,
    sha: targetSha,
    channel: channelLabel,
    source: "cdn",
    profile: SKILL_PROFILE,
  };
}

async function tryCacheFallback(
  cacheDir: string
): Promise<ResolvedSkillSource | null> {
  const sha = await readLatest(cacheDir);
  if (!sha) {
    return null;
  }
  return tryExactCache(cacheDir, sha, "cache");
}

async function tryExactCache(
  cacheDir: string,
  sha: string,
  channel: string
): Promise<ResolvedSkillSource | null> {
  const dir = path.join(cacheDir, sha);
  if (!(await isValidEmbeddedSkillTree(dir, sha))) {
    return null;
  }
  return {
    rootDir: dir,
    sha,
    channel,
    source: "fallback",
    profile: SKILL_PROFILE,
  };
}

async function tryVendorFallback(
  config: SkillSourceConfig
): Promise<ResolvedSkillSource> {
  const vendor = config.vendorFallbackDir;
  if (!vendor) {
    throw new Error("vendorFallbackDir not configured");
  }
  if (!(await isDirectory(vendor))) {
    throw new Error(`vendor directory not found at ${vendor}`);
  }
  return {
    rootDir: vendor,
    sha: "vendor",
    channel: "vendor",
    source: "fallback",
    profile: SKILL_PROFILE,
  };
}

async function writeLatest(cacheDir: string, sha: string): Promise<void> {
  await mkdir(cacheDir, { recursive: true });
  const latestPath = path.join(cacheDir, LATEST_FILE);
  const tmpPath = path.join(
    cacheDir,
    `.${LATEST_FILE}.${randomUUID()}.tmp`
  );
  try {
    await writeFile(tmpPath, sha, "utf8");
    await rename(tmpPath, latestPath);
  } finally {
    await rm(tmpPath, { force: true });
  }
}

async function readLatest(cacheDir: string): Promise<string | null> {
  try {
    const content = await readFile(path.join(cacheDir, LATEST_FILE), "utf8");
    const trimmed = content.trim();
    return trimmed ? validateSha(trimmed, "cache LATEST pointer") : null;
  } catch {
    return null;
  }
}

function formatError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function fetchChannelManifest(
  baseUrl: string,
  channel: string
): Promise<ChannelManifest> {
  const normalizedBase = normalizeCdnBase(baseUrl);
  const url = `${normalizedBase}/profiles/${SKILL_PROFILE}/channels/${channel}.json`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(
      `skill-source: failed to fetch channel manifest ${url} (HTTP ${res.status})`
    );
  }
  const raw = (await res.json()) as unknown;
  if (!raw || typeof raw !== "object") {
    throw new Error(
      `skill-source: invalid channel manifest at ${url} (expected object)`
    );
  }

  const manifest = raw as Record<string, unknown>;
  if (manifest.profile !== SKILL_PROFILE) {
    throw new Error(
      `skill-source: invalid channel manifest at ${url} (profile must be '${SKILL_PROFILE}')`
    );
  }
  if (manifest.transport !== PLATFORM_TRANSPORT) {
    throw new Error(
      `skill-source: invalid channel manifest at ${url} (transport must be '${PLATFORM_TRANSPORT}')`
    );
  }
  if (manifest.manifest_version !== CHANNEL_MANIFEST_VERSION) {
    throw new Error(
      `skill-source: invalid channel manifest at ${url} (manifest_version must be ${CHANNEL_MANIFEST_VERSION})`
    );
  }

  const sha = validateSha(manifest.sha, `channel manifest at ${url}`);
  if (
    typeof manifest.tarball_url !== "string" ||
    manifest.tarball_url.length === 0
  ) {
    throw new Error(
      `skill-source: invalid channel manifest at ${url} (tarball_url must be a non-empty string)`
    );
  }

  let configuredCdn: URL;
  let tarballUrl: URL;
  try {
    configuredCdn = new URL(normalizedBase);
    tarballUrl = new URL(manifest.tarball_url);
  } catch {
    throw new Error(
      `skill-source: invalid channel manifest at ${url} (tarball_url must be an absolute URL)`
    );
  }
  if (tarballUrl.origin !== configuredCdn.origin) {
    throw new Error(
      `skill-source: invalid channel manifest at ${url} (tarball_url origin must match configured CDN origin)`
    );
  }

  return {
    sha,
    profile: SKILL_PROFILE,
    transport: PLATFORM_TRANSPORT,
    tarball_url: tarballUrl.toString(),
    manifest_version: CHANNEL_MANIFEST_VERSION,
  };
}

function normalizeCdnBase(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "");
}

function validateSha(value: unknown, context: string): string {
  if (
    typeof value !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value)
  ) {
    throw new Error(`skill-source: invalid sha in ${context}`);
  }
  return value;
}

async function ensureEmbeddedArtifact(
  cacheDir: string,
  cacheTarget: string,
  targetSha: string,
  tarballUrl: string
): Promise<void> {
  const key = path.resolve(cacheTarget);
  const existing = inFlightArtifactDownloads.get(key);
  if (existing) {
    await existing;
    return;
  }

  const operation = downloadAndPublishEmbeddedArtifact(
    cacheDir,
    cacheTarget,
    targetSha,
    tarballUrl
  );
  inFlightArtifactDownloads.set(key, operation);
  try {
    await operation;
  } finally {
    if (inFlightArtifactDownloads.get(key) === operation) {
      inFlightArtifactDownloads.delete(key);
    }
  }
}

async function downloadAndPublishEmbeddedArtifact(
  cacheDir: string,
  cacheTarget: string,
  targetSha: string,
  tarballUrl: string
): Promise<void> {
  await mkdir(cacheDir, { recursive: true });
  const stagingId = randomUUID();
  const tmpDir = path.join(cacheDir, `.${targetSha}.${stagingId}.tmp`);
  const tarballPath = path.join(
    cacheDir,
    `.rainskills-${SKILL_PROFILE}-${targetSha}.${stagingId}.tar.gz`
  );
  const quarantinePath = path.join(
    cacheDir,
    `.${targetSha}.${stagingId}.invalid`
  );
  let quarantinedTarget = false;

  // Clean residue left by the deterministic staging path used before profile
  // cache downloads switched to unique names.
  await rm(`${cacheTarget}.tmp`, { recursive: true, force: true });
  await mkdir(tmpDir, { recursive: true });
  try {
    await downloadFile(tarballUrl, tarballPath);
    await extract({ file: tarballPath, cwd: tmpDir });
    await stripWrapperPrefix(tmpDir);
    await validateEmbeddedSkillTreeOrThrow(tmpDir, targetSha);

    // Re-check inside the in-flight critical section. A concurrent caller in
    // this process may already have published a valid target while this
    // operation was preparing its staging tree.
    if (await isValidEmbeddedSkillTree(cacheTarget, targetSha)) {
      return;
    }

    try {
      await rename(cacheTarget, quarantinePath);
      quarantinedTarget = true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        // If another publisher won the race, accept only its validated tree.
        if (await isValidEmbeddedSkillTree(cacheTarget, targetSha)) {
          return;
        }
        throw err;
      }
    }

    try {
      await rename(tmpDir, cacheTarget);
    } catch (err) {
      // Another publisher may have won between the initial cache check and
      // rename. Accept only a fully validated target and never remove it.
      if (!(await isValidEmbeddedSkillTree(cacheTarget, targetSha))) {
        throw err;
      }
    }
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
    await rm(tarballPath, { force: true });
    if (quarantinedTarget) {
      await rm(quarantinePath, { recursive: true, force: true });
    }
  }
}

async function downloadFile(url: string, destPath: string): Promise<void> {
  const res = await fetch(url, { redirect: "manual" });
  if (res.status >= 300 && res.status < 400) {
    throw new Error(
      `skill-source: refused redirect while downloading ${url} (HTTP ${res.status})`
    );
  }
  if (!res.ok) {
    throw new Error(
      `skill-source: failed to download ${url} (HTTP ${res.status})`
    );
  }
  const arrayBuf = await res.arrayBuffer();
  await writeFile(destPath, Buffer.from(arrayBuf));
}

async function isValidEmbeddedSkillTree(
  rootDir: string,
  expectedRevision: string
): Promise<boolean> {
  try {
    await validateEmbeddedSkillTreeOrThrow(rootDir, expectedRevision);
    return true;
  } catch {
    return false;
  }
}

async function validateEmbeddedSkillTreeOrThrow(
  rootDir: string,
  expectedRevision: string
): Promise<void> {
  if (!(await isDirectory(rootDir))) {
    throw new Error(`skill-source: embedded skill tree not found at ${rootDir}`);
  }
  await readEmbeddedProfileManifest(rootDir, expectedRevision);
  for (const rel of REQUIRED_SKILL_FILES) {
    if (!(await isFile(path.join(rootDir, rel)))) {
      throw new Error(
        `skill-source: extracted tree missing required file ${rel}`
      );
    }
  }
  // Poisoning defense: every top-level entry must match the whitelist
  const entries = await readdir(rootDir);
  for (const entry of entries) {
    if (!ALLOWED_TOP_LEVEL_PATTERNS.some((re) => re.test(entry))) {
      throw new Error(
        `skill-source: tarball contains unexpected top-level entry '${entry}' (possible tampering)`
      );
    }
  }
}

async function readEmbeddedProfileManifest(
  rootDir: string,
  expectedRevision: string
): Promise<EmbeddedProfileManifest> {
  const manifestPath = path.join(rootDir, PROFILE_MANIFEST_FILE);
  let rawText: string;
  try {
    rawText = await readFile(manifestPath, "utf8");
  } catch {
    throw new Error(
      `skill-source: embedded profile manifest ${PROFILE_MANIFEST_FILE} is missing`
    );
  }

  let raw: unknown;
  try {
    raw = JSON.parse(rawText);
  } catch {
    throw new Error(
      `skill-source: embedded profile manifest ${PROFILE_MANIFEST_FILE} is not valid JSON`
    );
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("skill-source: embedded profile manifest must be an object");
  }

  const manifest = raw as Record<string, unknown>;
  if (manifest.manifest_version !== PROFILE_MANIFEST_VERSION) {
    throw new Error(
      `skill-source: embedded profile manifest manifest_version must be ${PROFILE_MANIFEST_VERSION}`
    );
  }
  if (manifest.profile !== SKILL_PROFILE) {
    throw new Error(
      `skill-source: embedded profile manifest profile must be '${SKILL_PROFILE}'`
    );
  }
  if (manifest.source_revision !== expectedRevision) {
    throw new Error(
      `skill-source: embedded profile manifest source_revision must match '${expectedRevision}'`
    );
  }

  const runtimeContract = manifest.runtime_contract;
  if (
    !runtimeContract ||
    typeof runtimeContract !== "object" ||
    Array.isArray(runtimeContract) ||
    (runtimeContract as Record<string, unknown>).platform_transport !==
      PLATFORM_TRANSPORT
  ) {
    throw new Error(
      `skill-source: embedded profile manifest platform transport must be '${PLATFORM_TRANSPORT}'`
    );
  }

  return manifest as unknown as EmbeddedProfileManifest;
}

/**
 * Some upstream tarballs wrap content in a single `rainskills/` directory
 * (e.g. `git archive --prefix=rainskills/` from the public CI). If the
 * extracted tree has exactly one top-level dir named 'rainskills', promote
 * its contents to the root so the rest of the pipeline sees a flat layout.
 */
async function stripWrapperPrefix(rootDir: string): Promise<void> {
  const entries = await readdir(rootDir);
  if (entries.length !== 1 || entries[0] !== "rainskills") {
    return;
  }
  const inner = path.join(rootDir, entries[0]);
  if (!(await isDirectory(inner))) {
    return;
  }
  const innerEntries = await readdir(inner);
  for (const e of innerEntries) {
    await rename(path.join(inner, e), path.join(rootDir, e));
  }
  await rm(inner, { recursive: true, force: true });
}
