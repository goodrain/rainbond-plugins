#!/usr/bin/env node
/**
 * Generate and install the RainSkills embedded profile used as rainbond-agent's
 * local fallback. The upstream profile builder owns all transformations; this
 * script only resolves a revision, validates the generated contract, and swaps
 * the complete vendor tree into place.
 *
 * Usage:
 *   npm run skills:sync
 *   npm run skills:sync -- --source /path/to/rainskills --allow-dirty
 *   RAINBOND_SKILLS_UPSTREAM=/path/to/rainskills npm run skills:sync
 */

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptRoot = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(scriptRoot, "..");
const options = parseArgs(process.argv.slice(2));
const sourceRoot = options.source
  ? resolve(options.source)
  : process.env.RAINBOND_SKILLS_UPSTREAM
  ? resolve(process.env.RAINBOND_SKILLS_UPSTREAM)
  : resolve(projectRoot, "..", "rainskills");
const targetParent = join(projectRoot, "skills-src");
const targetRoot = join(targetParent, "rainbond");
const profileManifestName = "rainskills-profile.json";
const forbiddenCliMarkers = [
  "rainskills-tools.js",
  "credentials.env",
  "mcp.env",
  "--api-only",
  "/console/mcp/rainskills/api/query",
];

try {
  if (options.help) {
    process.stdout.write(
      "Usage: node scripts/sync-rainbond-skills.mjs [--source <directory>] [--allow-dirty]\n" +
        "       RAINBOND_SKILLS_UPSTREAM=/path/to/rainskills npm run skills:sync\n"
    );
  } else {
    syncEmbeddedProfile(options.allowDirty);
  }
} catch (error) {
  process.stderr.write(
    `error: ${error instanceof Error ? error.message : String(error)}\n`
  );
  process.exitCode = 1;
}

function parseArgs(args) {
  const parsed = { source: "", allowDirty: false, help: false };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--help" || arg === "-h") parsed.help = true;
    else if (arg === "--allow-dirty") parsed.allowDirty = true;
    else if (arg === "--source") {
      const value = args[index + 1];
      if (!value || value.startsWith("--")) throw new Error("--source requires a directory");
      parsed.source = value;
      index += 1;
    } else {
      throw new Error(`unsupported argument '${arg}'; partial skill sync is unsupported`);
    }
  }
  return parsed;
}

function syncEmbeddedProfile(allowDirty) {
  assertDirectory(sourceRoot, "RainSkills upstream");
  const builder = join(sourceRoot, "scripts", "build-skill-profile.mjs");
  if (!existsSync(builder) || !lstatSync(builder).isFile()) {
    throw new Error(`RainSkills embedded profile builder is missing: ${builder}`);
  }

  const upstreamRevision = resolveUpstreamRevision(allowDirty);
  mkdirSync(targetParent, { recursive: true });
  const temporaryRoot = mkdtempSync(join(targetParent, ".rainbond-skills-sync-"));
  const stagingRoot = join(temporaryRoot, "embedded-profile");

  process.stdout.write(`source:   ${sourceRoot}\n`);
  process.stdout.write(`revision: ${upstreamRevision}\n`);
  process.stdout.write(`target:   ${targetRoot}\n`);

  try {
    execFileSync(
      process.execPath,
      [
        builder,
        "--profile",
        "embedded",
        "--source-root",
        sourceRoot,
        "--revision",
        upstreamRevision,
        "--output",
        stagingRoot,
      ],
      { stdio: "inherit" }
    );

    if (resolveUpstreamRevision(allowDirty) !== upstreamRevision) {
      throw new Error(
        "RainSkills upstream revision changed while generating the embedded profile"
      );
    }

    const manifest = validateEmbeddedArtifact(stagingRoot, upstreamRevision);
    replaceVendorTree(stagingRoot, temporaryRoot);
    process.stdout.write(
      `synced embedded profile (${manifest.skills.length} skills)\n`
    );
  } finally {
    rmSync(temporaryRoot, { recursive: true, force: true });
  }
}

function upstreamStatus() {
  let status;
  try {
    status = execFileSync(
      "git",
      ["-C", sourceRoot, "status", "--porcelain", "--untracked-files=all"],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }
    ).trim();
  } catch {
    throw new Error(`cannot inspect RainSkills upstream status: ${sourceRoot}`);
  }
  return status;
}

function resolveUpstreamHead() {
  try {
    return execFileSync("git", ["-C", sourceRoot, "rev-parse", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch {
    throw new Error(`cannot resolve RainSkills upstream revision: ${sourceRoot}`);
  }
}

function dirtyFingerprint(status) {
  const digest = createHash("sha256");
  digest.update(status);
  digest.update(execFileSync("git", ["-C", sourceRoot, "diff", "--binary", "HEAD"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }));
  const untracked = execFileSync(
    "git",
    ["-C", sourceRoot, "ls-files", "--others", "--exclude-standard", "-z"],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
  ).split("\0").filter(Boolean).sort();
  for (const relative of untracked) {
    const absolute = join(sourceRoot, relative);
    digest.update(relative);
    if (lstatSync(absolute).isFile()) digest.update(readFileSync(absolute));
  }
  return digest.digest("hex").slice(0, 12);
}

function resolveUpstreamRevision(allowDirty) {
  const head = resolveUpstreamHead();
  const status = upstreamStatus();
  if (!status) return head;
  if (!allowDirty) {
    throw new Error(
      "RainSkills upstream has uncommitted or untracked changes; commit or clean it before syncing so source_revision remains truthful"
    );
  }
  return `${head}+dirty.${dirtyFingerprint(status)}`;
}

function validateEmbeddedArtifact(stagingRoot, upstreamRevision) {
  assertDirectory(stagingRoot, "generated embedded profile");
  const manifestPath = join(stagingRoot, profileManifestName);
  if (!existsSync(manifestPath) || !lstatSync(manifestPath).isFile()) {
    throw new Error(`generated artifact is missing ${profileManifestName}`);
  }

  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch {
    throw new Error(`${profileManifestName} is not valid JSON`);
  }

  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new Error(`${profileManifestName} must contain an object`);
  }
  if (manifest.manifest_version !== 1) {
    throw new Error(`${profileManifestName} manifest_version must be 1`);
  }
  if (manifest.profile !== "embedded") {
    throw new Error(`${profileManifestName} profile must be 'embedded'`);
  }
  if (manifest.runtime_contract?.platform_transport !== "mcp") {
    throw new Error(
      `${profileManifestName} runtime_contract.platform_transport must be 'mcp'`
    );
  }
  if (manifest.source_revision !== upstreamRevision) {
    throw new Error(
      `${profileManifestName} source_revision must match ${upstreamRevision}`
    );
  }
  if (!Array.isArray(manifest.skills) || manifest.skills.length === 0) {
    throw new Error(`${profileManifestName} skills must be a non-empty string array`);
  }

  for (const skill of manifest.skills) {
    if (
      typeof skill !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(skill) ||
      skill === "." ||
      skill === ".."
    ) {
      throw new Error(
        `${profileManifestName} contains an unsafe skill name: ${String(skill)}`
      );
    }
  }

  const expectedSkills = new Set(manifest.skills);
  if (expectedSkills.size !== manifest.skills.length) {
    throw new Error(`${profileManifestName} contains duplicate skill names`);
  }
  for (const skill of expectedSkills) {
    const skillRoot = join(stagingRoot, skill);
    assertDirectory(skillRoot, `generated skill '${skill}'`);
    const skillFile = join(skillRoot, "SKILL.md");
    if (!existsSync(skillFile) || !lstatSync(skillFile).isFile()) {
      throw new Error(`generated skill '${skill}' is missing SKILL.md`);
    }
  }

  for (const entry of readdirSync(stagingRoot, { withFileTypes: true })) {
    if (entry.name === profileManifestName && entry.isFile()) continue;
    if (entry.isDirectory() && expectedSkills.has(entry.name)) continue;
    throw new Error(`generated embedded profile contains unexpected entry: ${entry.name}`);
  }

  assertNoCliMarkers(stagingRoot);
  return manifest;
}

function assertNoCliMarkers(root) {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const entryPath = join(root, entry.name);
    if (entry.isSymbolicLink()) {
      throw new Error(
        `generated embedded profile contains a symbolic link: ${entryPath}`
      );
    }
    if (entry.isDirectory()) {
      assertNoCliMarkers(entryPath);
      continue;
    }
    if (!entry.isFile()) {
      throw new Error(
        `generated embedded profile contains an unsupported filesystem entry: ${entryPath}`
      );
    }
    if (!/\.(?:md|json|ya?ml|txt)$/i.test(entry.name)) continue;
    const content = readFileSync(entryPath, "utf8");
    for (const marker of forbiddenCliMarkers) {
      if (content.includes(marker)) {
        throw new Error(
          `generated embedded profile contains forbidden CLI marker '${marker}'`
        );
      }
    }
  }
}

function replaceVendorTree(stagingRoot, temporaryRoot) {
  const backupRoot = join(temporaryRoot, "previous-vendor");
  const hadExistingVendor = existsSync(targetRoot);

  if (hadExistingVendor) renameSync(targetRoot, backupRoot);
  try {
    renameSync(stagingRoot, targetRoot);
  } catch (error) {
    if (hadExistingVendor && existsSync(backupRoot) && !existsSync(targetRoot)) {
      renameSync(backupRoot, targetRoot);
    }
    throw error;
  }

  rmSync(backupRoot, { recursive: true, force: true });
}

function assertDirectory(path, label) {
  if (!existsSync(path) || !lstatSync(path).isDirectory()) {
    throw new Error(`${label} is not a directory: ${path}`);
  }
}
