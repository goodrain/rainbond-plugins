// @vitest-environment node
import {
  mkdtemp,
  mkdir,
  readdir,
  rm,
  stat,
  writeFile,
  readFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { create as createTar } from "tar";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  readSkillSourceConfig,
  resolveSkillSource,
} from "../../../src/server/skills/skill-source";

const tmpDirs: string[] = [];
const fakeServers: Server[] = [];

async function makeTmpDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), `skill-source-${prefix}-`));
  tmpDirs.push(dir);
  return dir;
}

const minimalFrontmatter = (id: string) =>
  `---\nname: ${id}\ndescription: ${id} narrative\n---\n\n# ${id}\n\nbody.\n`;

async function writeValidSkillTree(rootDir: string): Promise<void> {
  await mkdir(path.join(rootDir, "rainbond-app-assistant"), { recursive: true });
  await writeFile(
    path.join(rootDir, "rainbond-app-assistant", "SKILL.md"),
    minimalFrontmatter("rainbond-app-assistant")
  );
  await mkdir(path.join(rootDir, "rainbond-fullstack-bootstrap"), {
    recursive: true,
  });
  await writeFile(
    path.join(rootDir, "rainbond-fullstack-bootstrap", "SKILL.md"),
    minimalFrontmatter("rainbond-fullstack-bootstrap")
  );
}

async function writeEmbeddedProfileManifest(
  rootDir: string,
  sourceRevision: string,
  overrides: Record<string, unknown> = {}
): Promise<void> {
  await writeFile(
    path.join(rootDir, "rainskills-profile.json"),
    `${JSON.stringify(
      {
        manifest_version: 1,
        profile: "embedded",
        source_revision: sourceRevision,
        runtime_contract: { platform_transport: "mcp" },
        ...overrides,
      },
      null,
      2
    )}\n`
  );
}

/** Build a gzip'd tarball from a skill tree on disk, returning the buffer. */
async function buildTarball(sourceDir: string): Promise<Buffer> {
  const stream = createTar({ gzip: true, cwd: sourceDir }, ["."]);
  const chunks: Buffer[] = [];
  for await (const chunk of stream as AsyncIterable<Buffer>) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

interface FakeCdnRoutes {
  channels?: Record<string, unknown>; // embedded channel name → json
  tarballs?: Record<string, Buffer>; // short sha → tarball buffer
  exactFiles?: Record<string, Buffer>; // exact URL path → file buffer
  redirects?: Record<string, string>; // exact URL path → Location
}

function embeddedChannelManifest(
  baseUrl: string,
  sha: string,
  overrides: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    sha,
    profile: "embedded",
    transport: "mcp",
    tarball_url: `${baseUrl}/profiles/embedded/rainskills-embedded-${sha}.tar.gz`,
    manifest_version: 1,
    ...overrides,
  };
}

async function startFakeCdn(routes: FakeCdnRoutes): Promise<{
  baseUrl: string;
  hits: string[];
}> {
  const hits: string[] = [];
  const server = createServer((req, res) => {
    const url = req.url || "/";
    hits.push(url);
    const redirect = routes.redirects?.[url];
    if (redirect) {
      res.writeHead(302, { Location: redirect });
      res.end();
      return;
    }
    const exactFile = routes.exactFiles?.[url];
    if (exactFile) {
      res.writeHead(200, { "Content-Type": "application/gzip" });
      res.end(exactFile);
      return;
    }
    // /profiles/embedded/channels/<name>.json
    const channelMatch = url.match(
      /^\/profiles\/embedded\/channels\/(\w+)\.json$/
    );
    if (channelMatch) {
      const name = channelMatch[1];
      const json = routes.channels?.[name];
      if (json) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(json));
        return;
      }
      res.writeHead(404).end();
      return;
    }
    // /profiles/embedded/rainskills-embedded-<sha>.tar.gz
    const tarMatch = url.match(
      /^\/profiles\/embedded\/rainskills-embedded-([\w-]+)\.tar\.gz$/
    );
    if (tarMatch) {
      const sha = tarMatch[1];
      const buf = routes.tarballs?.[sha];
      if (buf) {
        res.writeHead(200, { "Content-Type": "application/gzip" });
        res.end(buf);
        return;
      }
      res.writeHead(404).end();
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  fakeServers.push(server);
  const addr = server.address() as AddressInfo;
  return { baseUrl: `http://127.0.0.1:${addr.port}`, hits };
}

afterEach(async () => {
  while (fakeServers.length > 0) {
    const srv = fakeServers.pop()!;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
  vi.restoreAllMocks();
});

describe("resolveSkillSource — local mode", () => {
  it("T1: returns vendor path when mode=local and vendor dir is valid", async () => {
    const vendor = await makeTmpDir("vendor");
    await writeValidSkillTree(vendor);

    const result = await resolveSkillSource({
      mode: "local",
      vendorFallbackDir: vendor,
    });

    expect(result).toEqual({
      rootDir: vendor,
      sha: "local",
      channel: "local",
      source: "local",
      profile: "embedded",
    });
  });

  it("T2: throws when mode=local and vendor dir is missing", async () => {
    const missing = path.join(tmpdir(), `nonexistent-${Date.now()}`);

    await expect(
      resolveSkillSource({
        mode: "local",
        vendorFallbackDir: missing,
      })
    ).rejects.toThrow(/vendor/i);
  });
});

describe("resolveSkillSource — cdn mode", () => {
  async function setupCdn(opts: {
    sha: string;
    channel?: "stable" | "canary";
    tarballPath?: string;
    redirectTo?: string;
  }) {
    const skillSrc = await makeTmpDir("skillsrc");
    await writeValidSkillTree(skillSrc);
    await writeEmbeddedProfileManifest(skillSrc, opts.sha);
    const tarball = await buildTarball(skillSrc);

    const channelName = opts.channel ?? "stable";
    const tarballPath =
      opts.tarballPath ??
      `/profiles/embedded/rainskills-embedded-${opts.sha}.tar.gz`;
    const channels: Record<string, unknown> = {};
    const cdn = await startFakeCdn({
      channels,
      tarballs: { [opts.sha]: tarball },
      exactFiles: opts.redirectTo ? {} : { [tarballPath]: tarball },
      redirects: opts.redirectTo ? { [tarballPath]: opts.redirectTo } : {},
    });
    channels[channelName] = embeddedChannelManifest(cdn.baseUrl, opts.sha, {
      tarball_url: `${cdn.baseUrl}${tarballPath}`,
    });
    return { cdn, tarball, channels };
  }

  it("T3: fetches the embedded stable channel and downloads its manifest tarball URL", async () => {
    const { cdn } = await setupCdn({
      sha: "abc1234",
      channel: "stable",
      tarballPath: "/downloads/custom-embedded-abc1234.tgz",
    });
    const cacheDir = await makeTmpDir("cache");
    const vendor = await makeTmpDir("vendor");
    await writeValidSkillTree(vendor);

    const result = await resolveSkillSource({
      mode: "cdn",
      channel: "stable",
      cdnBaseUrl: cdn.baseUrl,
      cacheDir,
      vendorFallbackDir: vendor,
    });

    expect(result.sha).toBe("abc1234");
    expect(result.channel).toBe("stable");
    expect(result.source).toBe("cdn");
    expect(result.profile).toBe("embedded");
    expect(result.rootDir).toBe(path.join(cacheDir, "embedded", "abc1234"));
    await expect(
      readFile(path.join(cacheDir, "embedded", "LATEST"), "utf8")
    ).resolves.toBe("abc1234");
    await expect(stat(path.join(cacheDir, "LATEST"))).rejects.toThrow();
    // sanity: extracted file exists
    const content = await readFile(
      path.join(result.rootDir, "rainbond-app-assistant", "SKILL.md"),
      "utf8"
    );
    expect(content).toContain("rainbond-app-assistant");
    // verify URLs called
    expect(cdn.hits).toContain(
      "/profiles/embedded/channels/stable.json"
    );
    expect(cdn.hits).toContain(
      "/downloads/custom-embedded-abc1234.tgz"
    );
    expect(cdn.hits).not.toContain(
      "/profiles/embedded/rainskills-embedded-abc1234.tar.gz"
    );
  });

  it("T4: fetches channels/canary.json when channel=canary", async () => {
    const { cdn } = await setupCdn({ sha: "deadbee", channel: "canary" });
    const cacheDir = await makeTmpDir("cache");
    const vendor = await makeTmpDir("vendor");
    await writeValidSkillTree(vendor);

    const result = await resolveSkillSource({
      mode: "cdn",
      channel: "canary",
      cdnBaseUrl: cdn.baseUrl,
      cacheDir,
      vendorFallbackDir: vendor,
    });

    expect(result.sha).toBe("deadbee");
    expect(result.channel).toBe("canary");
    expect(cdn.hits).toContain(
      "/profiles/embedded/channels/canary.json"
    );
    expect(cdn.hits).not.toContain(
      "/profiles/embedded/channels/stable.json"
    );
  });

  it("T5: pinnedSha overrides channel and skips channel json fetch", async () => {
    const skillSrc = await makeTmpDir("skillsrc");
    await writeValidSkillTree(skillSrc);
    await writeEmbeddedProfileManifest(skillSrc, "pinned9");
    const tarball = await buildTarball(skillSrc);
    const cdn = await startFakeCdn({
      tarballs: { pinned9: tarball },
      channels: {}, // empty: no channel json available
    });
    const cacheDir = await makeTmpDir("cache");
    const vendor = await makeTmpDir("vendor");
    await writeValidSkillTree(vendor);

    const result = await resolveSkillSource({
      mode: "cdn",
      channel: "stable",
      pinnedSha: "pinned9",
      cdnBaseUrl: cdn.baseUrl,
      cacheDir,
      vendorFallbackDir: vendor,
    });

    expect(result.sha).toBe("pinned9");
    expect(result.channel).toBe("pinned");
    expect(result.source).toBe("cdn");
    expect(cdn.hits).not.toContain(
      "/profiles/embedded/channels/stable.json"
    );
    expect(cdn.hits).toContain(
      "/profiles/embedded/rainskills-embedded-pinned9.tar.gz"
    );
  });

  it("T8: falls back to vendor when CDN channel json returns 500", async () => {
    const cdn = await startFakeCdn({ channels: {}, tarballs: {} });
    const cacheDir = await makeTmpDir("cache");
    const vendor = await makeTmpDir("vendor");
    await writeValidSkillTree(vendor);

    const result = await resolveSkillSource({
      mode: "cdn",
      channel: "stable",
      cdnBaseUrl: cdn.baseUrl,
      cacheDir,
      vendorFallbackDir: vendor,
    });

    expect(result.source).toBe("fallback");
    expect(result.rootDir).toBe(vendor);
  });

  it("T9: rejects extracted tree missing required SKILL.md and falls back", async () => {
    const skillSrc = await makeTmpDir("partial");
    // Only ship one of the two required skills → triggers validation failure
    await mkdir(path.join(skillSrc, "rainbond-app-assistant"), {
      recursive: true,
    });
    await writeFile(
      path.join(skillSrc, "rainbond-app-assistant", "SKILL.md"),
      minimalFrontmatter("rainbond-app-assistant")
    );
    await writeEmbeddedProfileManifest(skillSrc, "broken1");
    const tarball = await buildTarball(skillSrc);

    const channels: Record<string, unknown> = {};
    const cdn = await startFakeCdn({
      channels,
      tarballs: { broken1: tarball },
    });
    channels.stable = embeddedChannelManifest(cdn.baseUrl, "broken1");
    const cacheDir = await makeTmpDir("cache");
    const vendor = await makeTmpDir("vendor");
    await writeValidSkillTree(vendor);

    const result = await resolveSkillSource({
      mode: "cdn",
      channel: "stable",
      cdnBaseUrl: cdn.baseUrl,
      cacheDir,
      vendorFallbackDir: vendor,
    });

    expect(result.source).toBe("fallback");
    expect(result.rootDir).toBe(vendor);
    // ensure broken tree was NOT promoted into cacheDir/embedded/<sha>
    await expect(
      stat(path.join(cacheDir, "embedded", "broken1"))
    ).rejects.toThrow();
  });

  it("T11: falls back to cache when CDN unreachable and prior good sha exists", async () => {
    // First, populate cache via a working CDN
    const { cdn: workingCdn } = await setupCdn({
      sha: "good777",
      channel: "stable",
    });
    const cacheDir = await makeTmpDir("cache");
    const vendor = await makeTmpDir("vendor");
    await writeValidSkillTree(vendor);
    const first = await resolveSkillSource({
      mode: "cdn",
      channel: "stable",
      cdnBaseUrl: workingCdn.baseUrl,
      cacheDir,
      vendorFallbackDir: vendor,
    });
    expect(first.source).toBe("cdn");

    // Now point at a broken CDN — cache should rescue
    const brokenCdn = await startFakeCdn({ channels: {}, tarballs: {} });
    const result = await resolveSkillSource({
      mode: "cdn",
      channel: "stable",
      cdnBaseUrl: brokenCdn.baseUrl,
      cacheDir,
      vendorFallbackDir: vendor,
    });

    expect(result.source).toBe("fallback");
    expect(result.sha).toBe("good777");
    expect(result.rootDir).toBe(path.join(cacheDir, "embedded", "good777"));
  });

  it("T10: rejects tarball with non-whitelisted top-level entries (poisoning defense)", async () => {
    const skillSrc = await makeTmpDir("poisoned");
    await writeValidSkillTree(skillSrc);
    await writeEmbeddedProfileManifest(skillSrc, "evil123");
    // Add a suspicious top-level file that is NOT in the whitelist
    await writeFile(path.join(skillSrc, "evil.sh"), "#!/bin/sh\nrm -rf /\n");
    const tarball = await buildTarball(skillSrc);

    const channels: Record<string, unknown> = {};
    const cdn = await startFakeCdn({
      channels,
      tarballs: { evil123: tarball },
    });
    channels.stable = embeddedChannelManifest(cdn.baseUrl, "evil123");
    const cacheDir = await makeTmpDir("cache");
    const vendor = await makeTmpDir("vendor");
    await writeValidSkillTree(vendor);

    const result = await resolveSkillSource({
      mode: "cdn",
      channel: "stable",
      cdnBaseUrl: cdn.baseUrl,
      cacheDir,
      vendorFallbackDir: vendor,
    });

    // Should fallback to vendor, NOT trust the poisoned tarball
    expect(result.source).toBe("fallback");
    expect(result.rootDir).toBe(vendor);
    await expect(
      stat(path.join(cacheDir, "embedded", "evil123"))
    ).rejects.toThrow();
  });

  it("T12: falls back to vendor when CDN unreachable AND cache empty", async () => {
    const brokenCdn = await startFakeCdn({ channels: {}, tarballs: {} });
    const cacheDir = await makeTmpDir("cache"); // empty, no LATEST
    const vendor = await makeTmpDir("vendor");
    await writeValidSkillTree(vendor);

    const result = await resolveSkillSource({
      mode: "cdn",
      channel: "stable",
      cdnBaseUrl: brokenCdn.baseUrl,
      cacheDir,
      vendorFallbackDir: vendor,
    });

    expect(result.source).toBe("fallback");
    expect(result.channel).toBe("vendor");
    expect(result.rootDir).toBe(vendor);
  });

  it("T14: cleans up <sha>.tmp residue from a prior crashed run", async () => {
    const { cdn } = await setupCdn({ sha: "fresh99", channel: "stable" });
    const cacheDir = await makeTmpDir("cache");
    const vendor = await makeTmpDir("vendor");
    await writeValidSkillTree(vendor);

    // Pretend last run crashed mid-extract: leave a bogus <sha>.tmp directory
    const staleTmp = path.join(cacheDir, "embedded", "fresh99.tmp");
    await mkdir(staleTmp, { recursive: true });
    await writeFile(path.join(staleTmp, "garbage"), "junk");

    const result = await resolveSkillSource({
      mode: "cdn",
      channel: "stable",
      cdnBaseUrl: cdn.baseUrl,
      cacheDir,
      vendorFallbackDir: vendor,
    });

    expect(result.source).toBe("cdn");
    expect(result.sha).toBe("fresh99");
    // stale .tmp must be gone (renamed into final or cleaned up)
    await expect(stat(staleTmp)).rejects.toThrow();
    // final dir should NOT contain the garbage file
    await expect(
      stat(path.join(cacheDir, "embedded", "fresh99", "garbage"))
    ).rejects.toThrow();
  });

  it("T13: throws when CDN, cache, and vendor are all unavailable", async () => {
    const brokenCdn = await startFakeCdn({ channels: {}, tarballs: {} });
    const cacheDir = await makeTmpDir("cache"); // empty
    const missingVendor = path.join(tmpdir(), `nonexistent-${Date.now()}`);

    await expect(
      resolveSkillSource({
        mode: "cdn",
        channel: "stable",
        cdnBaseUrl: brokenCdn.baseUrl,
        cacheDir,
        vendorFallbackDir: missingVendor,
      })
    ).rejects.toThrow();
  });

  it("T7: reuses cacheDir/embedded/<sha> when already present (no re-download)", async () => {
    const { cdn } = await setupCdn({ sha: "cached1", channel: "stable" });
    const cacheDir = await makeTmpDir("cache");
    const vendor = await makeTmpDir("vendor");
    await writeValidSkillTree(vendor);

    // first call populates cache
    await resolveSkillSource({
      mode: "cdn",
      channel: "stable",
      cdnBaseUrl: cdn.baseUrl,
      cacheDir,
      vendorFallbackDir: vendor,
    });
    const hitsAfterFirst = [...cdn.hits];

    // second call should still hit channel json (to get sha), but NOT re-download tarball
    const result = await resolveSkillSource({
      mode: "cdn",
      channel: "stable",
      cdnBaseUrl: cdn.baseUrl,
      cacheDir,
      vendorFallbackDir: vendor,
    });

    expect(result.sha).toBe("cached1");
    expect(result.source).toBe("cdn");
    const newHits = cdn.hits.slice(hitsAfterFirst.length);
    expect(newHits).toContain(
      "/profiles/embedded/channels/stable.json"
    );
    expect(newHits).not.toContain(
      "/profiles/embedded/rainskills-embedded-cached1.tar.gz"
    );
  });

  it.each([
    ["profile", { profile: "cli" }, /profile.*embedded/i],
    ["transport", { transport: "api" }, /transport.*mcp/i],
    ["manifest version", { manifest_version: 2 }, /manifest_version/i],
    ["sha", { sha: "../escape" }, /invalid sha/i],
    ["tarball URL", { tarball_url: "" }, /tarball_url/i],
  ])(
    "T15: rejects an embedded channel with invalid %s",
    async (_field, overrides, expectedError) => {
      const { cdn, channels } = await setupCdn({
        sha: "valid123",
        channel: "stable",
      });
      channels.stable = embeddedChannelManifest(
        cdn.baseUrl,
        "valid123",
        overrides
      );
      const cacheDir = await makeTmpDir("cache");
      const missingVendor = path.join(tmpdir(), `nonexistent-${Date.now()}`);

      await expect(
        resolveSkillSource({
          mode: "cdn",
          channel: "stable",
          cdnBaseUrl: cdn.baseUrl,
          cacheDir,
          vendorFallbackDir: missingVendor,
        })
      ).rejects.toThrow(expectedError);
    }
  );

  it("T16: rejects a manifest tarball URL on another origin", async () => {
    const { cdn, channels } = await setupCdn({
      sha: "origin1",
      channel: "stable",
    });
    channels.stable = embeddedChannelManifest(cdn.baseUrl, "origin1", {
      tarball_url:
        "https://attacker.invalid/profiles/embedded/rainskills-embedded-origin1.tar.gz",
    });
    const cacheDir = await makeTmpDir("cache");
    const missingVendor = path.join(tmpdir(), `nonexistent-${Date.now()}`);

    await expect(
      resolveSkillSource({
        mode: "cdn",
        channel: "stable",
        cdnBaseUrl: cdn.baseUrl,
        cacheDir,
        vendorFallbackDir: missingVendor,
      })
    ).rejects.toThrow(/tarball_url.*origin/i);
    expect(cdn.hits).not.toContain(
      "/profiles/embedded/rainskills-embedded-origin1.tar.gz"
    );
  });

  it("T17: rejects a same-origin tarball URL that redirects to another origin", async () => {
    const targetSkillSrc = await makeTmpDir("redirect-target-skills");
    await writeValidSkillTree(targetSkillSrc);
    const targetTarball = await buildTarball(targetSkillSrc);
    const target = await startFakeCdn({
      exactFiles: { "/stolen-embedded.tgz": targetTarball },
    });
    const { cdn } = await setupCdn({
      sha: "redirect1",
      channel: "stable",
      tarballPath: "/downloads/redirect-embedded.tgz",
      redirectTo: `${target.baseUrl}/stolen-embedded.tgz`,
    });
    const cacheDir = await makeTmpDir("cache");
    const missingVendor = path.join(tmpdir(), `nonexistent-${Date.now()}`);

    await expect(
      resolveSkillSource({
        mode: "cdn",
        channel: "stable",
        cdnBaseUrl: cdn.baseUrl,
        cacheDir,
        vendorFallbackDir: missingVendor,
      })
    ).rejects.toThrow(/redirect/i);
    expect(cdn.hits).toContain("/downloads/redirect-embedded.tgz");
    expect(target.hits).not.toContain("/stolen-embedded.tgz");
  });

  it("T18: rejects a downloaded artifact without rainskills-profile.json", async () => {
    const skillSrc = await makeTmpDir("missing-profile");
    await writeValidSkillTree(skillSrc);
    const tarball = await buildTarball(skillSrc);
    const channels: Record<string, unknown> = {};
    const cdn = await startFakeCdn({ channels, tarballs: { missing1: tarball } });
    channels.stable = embeddedChannelManifest(cdn.baseUrl, "missing1");
    const cacheDir = await makeTmpDir("cache");
    const missingVendor = path.join(tmpdir(), `nonexistent-${Date.now()}`);

    await expect(
      resolveSkillSource({
        mode: "cdn",
        channel: "stable",
        cdnBaseUrl: cdn.baseUrl,
        cacheDir,
        vendorFallbackDir: missingVendor,
      })
    ).rejects.toThrow(/profile manifest/i);
    await expect(
      stat(path.join(cacheDir, "embedded", "missing1"))
    ).rejects.toThrow();
  });

  it.each([
    ["manifest version", { manifest_version: 2 }, /manifest_version/i],
    ["profile", { profile: "cli" }, /profile.*embedded/i],
    ["source revision", { source_revision: "other-sha" }, /source_revision/i],
    [
      "platform transport",
      { runtime_contract: { platform_transport: "api" } },
      /transport.*mcp/i,
    ],
  ])(
    "T19: rejects a downloaded artifact with invalid %s",
    async (_field, profileOverrides, expectedError) => {
      const sha = "artifact1";
      const skillSrc = await makeTmpDir("invalid-profile");
      await writeValidSkillTree(skillSrc);
      await writeEmbeddedProfileManifest(skillSrc, sha, profileOverrides);
      const tarball = await buildTarball(skillSrc);
      const channels: Record<string, unknown> = {};
      const cdn = await startFakeCdn({ channels, tarballs: { [sha]: tarball } });
      channels.stable = embeddedChannelManifest(cdn.baseUrl, sha);
      const cacheDir = await makeTmpDir("cache");
      const missingVendor = path.join(tmpdir(), `nonexistent-${Date.now()}`);

      await expect(
        resolveSkillSource({
          mode: "cdn",
          channel: "stable",
          cdnBaseUrl: cdn.baseUrl,
          cacheDir,
          vendorFallbackDir: missingVendor,
        })
      ).rejects.toThrow(expectedError);
    }
  );

  it("T20: refuses a CLI artifact referenced by embedded cache fallback", async () => {
    const brokenCdn = await startFakeCdn({ channels: {}, tarballs: {} });
    const cacheDir = await makeTmpDir("cache");
    const embeddedCacheDir = path.join(cacheDir, "embedded");
    const cliCache = path.join(embeddedCacheDir, "cli-cache1");
    await mkdir(cliCache, { recursive: true });
    await writeValidSkillTree(cliCache);
    await writeEmbeddedProfileManifest(cliCache, "cli-cache1", {
      profile: "cli",
      runtime_contract: { platform_transport: "api" },
    });
    await writeFile(path.join(embeddedCacheDir, "LATEST"), "cli-cache1");
    const missingVendor = path.join(tmpdir(), `nonexistent-${Date.now()}`);

    await expect(
      resolveSkillSource({
        mode: "cdn",
        channel: "stable",
        cdnBaseUrl: brokenCdn.baseUrl,
        cacheDir,
        vendorFallbackDir: missingVendor,
      })
    ).rejects.toThrow(/all sources failed/i);
  });

  it("T21: coalesces concurrent downloads for the same embedded sha", async () => {
    const sha = "concurrent1";
    const { cdn } = await setupCdn({ sha, channel: "stable" });
    const cacheDir = await makeTmpDir("cache");
    const vendor = await makeTmpDir("vendor");
    await writeValidSkillTree(vendor);
    const config = {
      mode: "cdn" as const,
      channel: "stable" as const,
      cdnBaseUrl: cdn.baseUrl,
      cacheDir,
      vendorFallbackDir: vendor,
    };

    const [first, second] = await Promise.all([
      resolveSkillSource(config),
      resolveSkillSource(config),
    ]);

    const expectedRoot = path.join(cacheDir, "embedded", sha);
    expect(first.rootDir).toBe(expectedRoot);
    expect(second.rootDir).toBe(expectedRoot);
    await expect(
      readFile(path.join(expectedRoot, "rainskills-profile.json"), "utf8")
    ).resolves.toContain(`"source_revision": "${sha}"`);
    expect(
      cdn.hits.filter((hit) => hit.includes(`rainskills-embedded-${sha}.tar.gz`))
    ).toHaveLength(1);
    const cacheEntries = (
      await readdir(path.join(cacheDir, "embedded"))
    ).sort();
    expect(cacheEntries).toEqual(["LATEST", sha]);
  });

  it("T22: pinned sha refuses a different LATEST cache and vendor fallback", async () => {
    const cacheDir = await makeTmpDir("cache");
    const vendor = await makeTmpDir("vendor");
    await writeValidSkillTree(vendor);
    const { cdn: workingCdn } = await setupCdn({
      sha: "cached-b",
      channel: "stable",
    });
    await resolveSkillSource({
      mode: "cdn",
      channel: "stable",
      cdnBaseUrl: workingCdn.baseUrl,
      cacheDir,
      vendorFallbackDir: vendor,
    });

    const brokenCdn = await startFakeCdn({ channels: {}, tarballs: {} });
    await expect(
      resolveSkillSource({
        mode: "cdn",
        pinnedSha: "pinned-a",
        cdnBaseUrl: brokenCdn.baseUrl,
        cacheDir,
        vendorFallbackDir: vendor,
      })
    ).rejects.toThrow(/pinned-a/i);
  });

  it("T23: clears a failed in-flight download so the same sha can retry", async () => {
    const sha = "retry1";
    const skillSrc = await makeTmpDir("retry-source");
    await writeValidSkillTree(skillSrc);
    await writeEmbeddedProfileManifest(skillSrc, sha);
    const tarball = await buildTarball(skillSrc);
    const channels: Record<string, unknown> = {};
    const tarballs: Record<string, Buffer> = {};
    const cdn = await startFakeCdn({ channels, tarballs });
    channels.stable = embeddedChannelManifest(cdn.baseUrl, sha);
    const cacheDir = await makeTmpDir("cache");
    const missingVendor = path.join(tmpdir(), `nonexistent-${Date.now()}`);
    const config = {
      mode: "cdn" as const,
      channel: "stable" as const,
      cdnBaseUrl: cdn.baseUrl,
      cacheDir,
      vendorFallbackDir: missingVendor,
    };

    await expect(resolveSkillSource(config)).rejects.toThrow();
    tarballs[sha] = tarball;

    await expect(resolveSkillSource(config)).resolves.toMatchObject({
      sha,
      source: "cdn",
      profile: "embedded",
    });
    expect(
      cdn.hits.filter((hit) => hit.includes(`rainskills-embedded-${sha}.tar.gz`))
    ).toHaveLength(2);
  });

  it("T24: replaces an invalid existing target for the same embedded sha", async () => {
    const sha = "recover1";
    const { cdn } = await setupCdn({ sha, channel: "stable" });
    const cacheDir = await makeTmpDir("cache");
    const profileCacheDir = path.join(cacheDir, "embedded");
    const invalidTarget = path.join(profileCacheDir, sha);
    await mkdir(invalidTarget, { recursive: true });
    await writeValidSkillTree(invalidTarget);
    await writeFile(path.join(invalidTarget, "stale-marker"), "invalid cache");
    const vendor = await makeTmpDir("vendor");
    await writeValidSkillTree(vendor);

    const result = await resolveSkillSource({
      mode: "cdn",
      channel: "stable",
      cdnBaseUrl: cdn.baseUrl,
      cacheDir,
      vendorFallbackDir: vendor,
    });

    expect(result).toMatchObject({
      rootDir: invalidTarget,
      sha,
      source: "cdn",
      profile: "embedded",
    });
    await expect(
      readFile(path.join(invalidTarget, "rainskills-profile.json"), "utf8")
    ).resolves.toContain(`"source_revision": "${sha}"`);
    await expect(stat(path.join(invalidTarget, "stale-marker"))).rejects.toThrow();
    const cacheEntries = (await readdir(profileCacheDir)).sort();
    expect(cacheEntries).toEqual(["LATEST", sha]);
  });
});

describe("readSkillSourceConfig — env parsing", () => {
  it("E1: defaults to local mode with cwd/skills-src/rainbond vendor", () => {
    const cfg = readSkillSourceConfig({});
    expect(cfg.mode).toBe("local");
    expect(cfg.vendorFallbackDir).toContain(
      path.join("skills-src", "rainbond")
    );
  });

  it("E2: RAINBOND_SKILLS_DIR overrides everything → local mode with that dir", () => {
    const cfg = readSkillSourceConfig({
      RAINBOND_SKILLS_DIR: "/custom/path",
      RAINBOND_SKILLS_SOURCE: "cdn", // ignored
      RAINBOND_SKILLS_CHANNEL: "canary",
    });
    expect(cfg.mode).toBe("local");
    expect(cfg.vendorFallbackDir).toBe("/custom/path");
  });

  it("E3: RAINBOND_SKILLS_SOURCE=cdn returns cdn config with defaults", () => {
    const cfg = readSkillSourceConfig({ RAINBOND_SKILLS_SOURCE: "cdn" });
    expect(cfg.mode).toBe("cdn");
    expect(cfg.channel).toBe("stable");
    expect(cfg.cdnBaseUrl).toBe("https://get.rainbond.com/rainskills");
    expect(cfg.cacheDir).toBeTruthy();
    expect(cfg.vendorFallbackDir).toContain("skills-src");
    expect(cfg.pinnedSha).toBeUndefined();
  });

  it("E4: RAINBOND_SKILLS_CHANNEL=canary is honored", () => {
    const cfg = readSkillSourceConfig({
      RAINBOND_SKILLS_SOURCE: "cdn",
      RAINBOND_SKILLS_CHANNEL: "canary",
    });
    expect(cfg.channel).toBe("canary");
  });

  it("E5: RAINBOND_SKILLS_VERSION sets pinnedSha", () => {
    const cfg = readSkillSourceConfig({
      RAINBOND_SKILLS_SOURCE: "cdn",
      RAINBOND_SKILLS_VERSION: "deadbeef",
    });
    expect(cfg.pinnedSha).toBe("deadbeef");
  });

  it("E6: invalid SOURCE value throws", () => {
    expect(() =>
      readSkillSourceConfig({ RAINBOND_SKILLS_SOURCE: "bogus" })
    ).toThrow(/RAINBOND_SKILLS_SOURCE/);
  });

  it("E7: invalid CHANNEL value throws", () => {
    expect(() =>
      readSkillSourceConfig({
        RAINBOND_SKILLS_SOURCE: "cdn",
        RAINBOND_SKILLS_CHANNEL: "weekly",
      })
    ).toThrow(/RAINBOND_SKILLS_CHANNEL/);
  });

  it("E8: custom CDN_BASE and CACHE_DIR are passed through", () => {
    const cfg = readSkillSourceConfig({
      RAINBOND_SKILLS_SOURCE: "cdn",
      RAINBOND_SKILLS_CDN_BASE: "https://example.test/skills",
      RAINBOND_SKILLS_CACHE_DIR: "/var/cache/rainagent",
    });
    expect(cfg.cdnBaseUrl).toBe("https://example.test/skills");
    expect(cfg.cacheDir).toBe("/var/cache/rainagent");
  });
});
