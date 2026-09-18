// @vitest-environment node
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { create as createTar } from "tar";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  getCurrentSkillSource,
  getRegisteredSkills,
  initializeSkillRegistry,
} from "../../../src/server/skills/skill-registry";
import {
  resolveSkillSource,
  type ResolvedSkillSource,
} from "../../../src/server/skills/skill-source";

const tmpDirs: string[] = [];
const servers: Server[] = [];

async function makeTmpDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), `reg-int-${prefix}-`));
  tmpDirs.push(dir);
  return dir;
}

const FRONTMATTER = (id: string) =>
  `---\nname: ${id}\ndescription: ${id} narrative\n---\n\n# ${id}\n\nbody.\n`;

async function writeFullSkillTree(root: string): Promise<void> {
  const skills = [
    "rainbond-app-assistant",
    "rainbond-fullstack-bootstrap",
    "rainbond-delivery-verifier",
  ];
  for (const id of skills) {
    await mkdir(path.join(root, id), { recursive: true });
    await writeFile(path.join(root, id, "SKILL.md"), FRONTMATTER(id));
  }
}

async function writeEmbeddedProfileManifest(
  root: string,
  sourceRevision: string
): Promise<void> {
  await writeFile(
    path.join(root, "rainskills-profile.json"),
    `${JSON.stringify(
      {
        manifest_version: 1,
        profile: "embedded",
        source_revision: sourceRevision,
        runtime_contract: { platform_transport: "mcp" },
      },
      null,
      2
    )}\n`
  );
}

async function buildTarball(sourceDir: string): Promise<Buffer> {
  const stream = createTar({ gzip: true, cwd: sourceDir }, ["."]);
  const chunks: Buffer[] = [];
  for await (const chunk of stream as AsyncIterable<Buffer>) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function startFakeCdn(
  sha: string,
  tarball: Buffer
): Promise<{ baseUrl: string }> {
  let baseUrl = "";
  const server = createServer((req, res) => {
    const url = req.url || "/";
    if (url === `/profiles/embedded/channels/stable.json`) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          sha,
          profile: "embedded",
          transport: "mcp",
          tarball_url: `${baseUrl}/profiles/embedded/rainskills-embedded-${sha}.tar.gz`,
          manifest_version: 1,
        })
      );
      return;
    }
    if (url === `/profiles/embedded/rainskills-embedded-${sha}.tar.gz`) {
      res.writeHead(200, { "Content-Type": "application/gzip" });
      res.end(tarball);
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", resolve)
  );
  servers.push(server);
  const addr = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;
  return { baseUrl };
}

afterAll(async () => {
  while (servers.length > 0) {
    const srv = servers.pop()!;
    await new Promise<void>((r) => srv.close(() => r()));
  }
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("skill-registry integration with skill-source", () => {
  let cdnSource: ResolvedSkillSource;

  beforeAll(async () => {
    // Build a fake skill tree, package it, host it, resolve via CDN path
    const skillSrc = await makeTmpDir("src");
    await writeFullSkillTree(skillSrc);
    const sha = "intg001";
    await writeEmbeddedProfileManifest(skillSrc, sha);
    const tarball = await buildTarball(skillSrc);

    const cdn = await startFakeCdn(sha, tarball);
    const cacheDir = await makeTmpDir("cache");
    const vendor = await makeTmpDir("vendor");
    await writeFullSkillTree(vendor);

    cdnSource = await resolveSkillSource({
      mode: "cdn",
      channel: "stable",
      cdnBaseUrl: cdn.baseUrl,
      cacheDir,
      vendorFallbackDir: vendor,
    });
    expect(cdnSource.sha).toBe(sha);
    expect(cdnSource.source).toBe("cdn");
    expect(cdnSource.rootDir).toBe(path.join(cacheDir, "embedded", sha));
  });

  it("INT1: initializeSkillRegistry({source}) loads skills from CDN-resolved root", async () => {
    const emptyInternalRoot = await makeTmpDir("empty-internal");
    await initializeSkillRegistry({
      source: cdnSource,
      internalRootDir: emptyInternalRoot,
      reload: true,
    });

    const current = getCurrentSkillSource();
    expect(current.sha).toBe("intg001");
    expect(current.channel).toBe("stable");
    expect(current.source).toBe("cdn");
    expect(current.profile).toBe("embedded");
    expect(current.rootDir).toBe(cdnSource.rootDir);

    const skills = getRegisteredSkills();
    expect(skills.length).toBeGreaterThanOrEqual(3);
    expect(skills.map((s) => s.id).sort()).toEqual([
      "rainbond-app-assistant",
      "rainbond-delivery-verifier",
      "rainbond-fullstack-bootstrap",
    ]);
  });

  it("INT2: initializeSkillRegistry({rootDir}) wraps it as local source (back-compat)", async () => {
    const vendor = await makeTmpDir("backcompat");
    const emptyInternalRoot = await makeTmpDir("empty-internal");
    await writeFullSkillTree(vendor);

    await initializeSkillRegistry({
      rootDir: vendor,
      internalRootDir: emptyInternalRoot,
      reload: true,
    });

    const current = getCurrentSkillSource();
    expect(current.sha).toBe("local");
    expect(current.channel).toBe("local");
    expect(current.source).toBe("local");
    expect(current.profile).toBe("embedded");
    expect(current.rootDir).toBe(vendor);
    expect(getRegisteredSkills().length).toBeGreaterThanOrEqual(3);
  });
});
