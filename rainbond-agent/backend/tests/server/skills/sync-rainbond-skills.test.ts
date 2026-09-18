// @vitest-environment node
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const repositoryRoot = process.cwd();
const syncScriptSource = join(repositoryRoot, "scripts", "sync-rainbond-skills.mjs");
const shellScriptSource = join(repositoryRoot, "scripts", "sync-skills.sh");
const forbiddenCliMarkers = [
  "rainskills-tools.js",
  "credentials.env",
  "mcp.env",
  "--api-only",
  "/console/mcp/rainskills/api/query",
];

describe("embedded RainSkills vendor sync", () => {
  let fixtureRoot: string;
  let agentRoot: string;
  let upstreamRoot: string;
  let targetRoot: string;
  let upstreamRevision: string;

  beforeEach(() => {
    fixtureRoot = mkdtempSync(join(tmpdir(), "rainagent-skills-sync-test-"));
    agentRoot = join(fixtureRoot, "rainbond-agent");
    upstreamRoot = join(fixtureRoot, "custom-rainskills-upstream");
    targetRoot = join(agentRoot, "skills-src", "rainbond");

    mkdirSync(join(agentRoot, "scripts"), { recursive: true });
    mkdirSync(targetRoot, { recursive: true });
    cpSync(syncScriptSource, join(agentRoot, "scripts", "sync-rainbond-skills.mjs"));
    cpSync(shellScriptSource, join(agentRoot, "scripts", "sync-skills.sh"));
    createFakeUpstream(upstreamRoot);
    upstreamRevision = commitFakeUpstream(upstreamRoot);
  });

  afterEach(() => {
    rmSync(fixtureRoot, { recursive: true, force: true });
  });

  it("installs only the explicit upstream's validated embedded artifact", () => {
    writeFileSync(join(targetRoot, "stale-vendor-file.txt"), "old vendor\n", "utf8");

    const result = runSync(join(agentRoot, "scripts", "sync-rainbond-skills.mjs"), {
      RAINBOND_SKILLS_UPSTREAM: upstreamRoot,
    });

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(upstreamRoot);
    expect(readVendorManifest(targetRoot)).toMatchObject({
      profile: "embedded",
      source_revision: upstreamRevision,
      runtime_contract: { platform_transport: "mcp" },
    });
    expect(existsSync(join(targetRoot, "embedded-skill", "SKILL.md"))).toBe(true);
    expect(existsSync(join(targetRoot, "cli-only.txt"))).toBe(false);
    expect(existsSync(join(targetRoot, "stale-vendor-file.txt"))).toBe(false);

    const installedText = readAllFiles(targetRoot).join("\n");
    for (const marker of forbiddenCliMarkers) {
      expect(installedText).not.toContain(marker);
    }
    expect(syncTemporaryEntries(agentRoot)).toEqual([]);
  });

  it.each([
    [
      "manifest version",
      { FAKE_MANIFEST_VERSION: "2" },
      /manifest_version.*1/i,
    ],
    ["profile", { FAKE_MANIFEST_PROFILE: "cli" }, /profile.*embedded/i],
    [
      "platform transport",
      { FAKE_MANIFEST_TRANSPORT: "api" },
      /platform_transport.*mcp/i,
    ],
    [
      "source revision",
      { FAKE_MANIFEST_REVISION: "wrong-revision" },
      /source_revision.*match/i,
    ],
  ])(
    "rejects a bad %s without replacing the existing vendor",
    (_label, badManifestEnv, expectedError) => {
      const sentinel = join(targetRoot, "keep-existing-vendor.txt");
      writeFileSync(sentinel, "existing vendor\n", "utf8");

      const result = runSync(
        join(agentRoot, "scripts", "sync-rainbond-skills.mjs"),
        {
          RAINBOND_SKILLS_UPSTREAM: upstreamRoot,
          ...badManifestEnv,
        }
      );

      expect(result.status).not.toBe(0);
      expect(result.stderr).toMatch(expectedError);
      expect(readFileSync(sentinel, "utf8")).toBe("existing vendor\n");
      expect(existsSync(join(targetRoot, "rainskills-profile.json"))).toBe(false);
      expect(syncTemporaryEntries(agentRoot)).toEqual([]);
    }
  );

  it("rejects a dirty upstream so source_revision cannot misrepresent vendor content", () => {
    const sentinel = join(targetRoot, "keep-existing-vendor.txt");
    writeFileSync(sentinel, "existing vendor\n", "utf8");
    writeFileSync(join(upstreamRoot, "dirty-input.txt"), "not committed\n", "utf8");

    const result = runSync(join(agentRoot, "scripts", "sync-rainbond-skills.mjs"), {
      RAINBOND_SKILLS_UPSTREAM: upstreamRoot,
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/uncommitted|dirty/i);
    expect(readFileSync(sentinel, "utf8")).toBe("existing vendor\n");
    expect(syncTemporaryEntries(agentRoot)).toEqual([]);
  });

  it("allows an explicitly requested dirty development source and stamps a dirty revision", () => {
    writeFileSync(join(upstreamRoot, "dirty-input.txt"), "development source\n", "utf8");
    const result = runSyncWithArgs(
      join(agentRoot, "scripts", "sync-rainbond-skills.mjs"),
      ["--source", upstreamRoot, "--allow-dirty"],
      { RAINBOND_SKILLS_UPSTREAM: "" }
    );

    expect(result.status, result.stderr).toBe(0);
    expect(readVendorManifest(targetRoot).source_revision).toMatch(
      new RegExp(`^${upstreamRevision}\\+dirty\\.[a-f0-9]{12}$`)
    );
    expect(existsSync(join(targetRoot, "embedded-skill", "SKILL.md"))).toBe(true);
  });

  it.each([
    ["unsafe skill path", { FAKE_SKILL_NAME: "../escaped" }, /skill.*name|unsafe/i],
    ["duplicate skill", { FAKE_DUPLICATE_SKILL: "1" }, /duplicate/i],
    ["symbolic link", { FAKE_EMIT_SYMLINK: "1" }, /symbolic link/i],
  ])("rejects an artifact containing an %s", (_label, artifactEnv, expectedError) => {
    const sentinel = join(targetRoot, "keep-existing-vendor.txt");
    writeFileSync(sentinel, "existing vendor\n", "utf8");

    const result = runSync(join(agentRoot, "scripts", "sync-rainbond-skills.mjs"), {
      RAINBOND_SKILLS_UPSTREAM: upstreamRoot,
      ...artifactEnv,
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(expectedError);
    expect(readFileSync(sentinel, "utf8")).toBe("existing vendor\n");
    expect(syncTemporaryEntries(agentRoot)).toEqual([]);
  });

  it("routes the legacy shell entrypoint through the embedded profile sync", () => {
    const result = runSync(join(agentRoot, "scripts", "sync-skills.sh"), {
      RAINBOND_SKILLS_UPSTREAM: upstreamRoot,
    });

    expect(result.status, result.stderr).toBe(0);
    expect(readVendorManifest(targetRoot)).toMatchObject({
      profile: "embedded",
      source_revision: upstreamRevision,
      runtime_contract: { platform_transport: "mcp" },
    });
    expect(syncTemporaryEntries(agentRoot)).toEqual([]);
  });
});

function createFakeUpstream(upstreamRoot: string): void {
  mkdirSync(join(upstreamRoot, "scripts"), { recursive: true });
  writeFileSync(
    join(upstreamRoot, "scripts", "build-skill-profile.mjs"),
    `import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const args = new Map();
for (let index = 2; index < process.argv.length; index += 2) {
  args.set(process.argv[index], process.argv[index + 1]);
}
if (args.get("--profile") !== "embedded") throw new Error("expected embedded profile");
if (process.env.RAINBOND_SKILLS_UPSTREAM && args.get("--source-root") !== process.env.RAINBOND_SKILLS_UPSTREAM) {
  throw new Error("expected the explicit upstream as source root");
}
if (!args.get("--revision")) throw new Error("expected an upstream revision");
const output = args.get("--output");
const skillName = process.env.FAKE_SKILL_NAME || "embedded-skill";
mkdirSync(output, { recursive: true });
mkdirSync(join(output, skillName), { recursive: true });
writeFileSync(join(output, skillName, "SKILL.md"), "---\\nmode: embedded\\n---\\n\\nUse session rainbond_* MCP tools only.\\n");
if (process.env.FAKE_EMIT_SYMLINK) {
  symlinkSync("/etc/passwd", join(output, skillName, "escaped-link"));
}
const skills = process.env.FAKE_DUPLICATE_SKILL
  ? [skillName, skillName]
  : [skillName];
writeFileSync(join(output, "rainskills-profile.json"), JSON.stringify({
  manifest_version: Number(process.env.FAKE_MANIFEST_VERSION || "1"),
  profile: process.env.FAKE_MANIFEST_PROFILE || "embedded",
  source_revision: process.env.FAKE_MANIFEST_REVISION || args.get("--revision"),
  skills,
  runtime_contract: {
    platform_transport: process.env.FAKE_MANIFEST_TRANSPORT || "mcp",
  },
}, null, 2) + "\\n");
`,
    "utf8"
  );
  writeFileSync(
    join(upstreamRoot, "cli-only.txt"),
    "rainskills-tools.js --api-only /console/mcp/rainskills/api/query\n",
    "utf8"
  );
}

function commitFakeUpstream(upstreamRoot: string): string {
  execFileSync("git", ["init", "--quiet"], { cwd: upstreamRoot });
  execFileSync("git", ["add", "."], { cwd: upstreamRoot });
  execFileSync(
    "git",
    [
      "-c",
      "user.name=RainSkills Test",
      "-c",
      "user.email=rainskills-test@example.invalid",
      "commit",
      "--quiet",
      "-m",
      "test fixture",
    ],
    { cwd: upstreamRoot }
  );
  return execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: upstreamRoot,
    encoding: "utf8",
  }).trim();
}

function runSync(
  script: string,
  extraEnv: Record<string, string>
): ReturnType<typeof spawnSync> {
  const executable = script.endsWith(".sh") ? "bash" : process.execPath;
  return spawnSync(executable, [script], {
    cwd: agentRootFor(script),
    env: { ...process.env, ...extraEnv },
    encoding: "utf8",
  });
}

function runSyncWithArgs(
  script: string,
  args: string[],
  extraEnv: Record<string, string>
): ReturnType<typeof spawnSync> {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: agentRootFor(script),
    env: { ...process.env, ...extraEnv },
    encoding: "utf8",
  });
}

function agentRootFor(script: string): string {
  return resolve(script, "..", "..");
}

function readVendorManifest(targetRoot: string): Record<string, unknown> {
  return JSON.parse(
    readFileSync(join(targetRoot, "rainskills-profile.json"), "utf8")
  ) as Record<string, unknown>;
}

function readAllFiles(root: string): string[] {
  const contents: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) contents.push(...readAllFiles(path));
    else contents.push(readFileSync(path, "utf8"));
  }
  return contents;
}

function syncTemporaryEntries(agentRoot: string): string[] {
  const skillsRoot = join(agentRoot, "skills-src");
  return readdirSync(skillsRoot).filter((name) =>
    name.startsWith(".rainbond-skills-sync-")
  );
}
