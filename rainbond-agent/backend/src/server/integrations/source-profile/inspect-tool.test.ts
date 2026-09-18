import { describe, expect, it, vi, beforeEach } from "vitest";

// Mock the fetcher so the tool can be tested without network/git.
vi.mock("./manifest-fetcher.js", async (importActual) => {
  const actual = await importActual<typeof import("./manifest-fetcher.js")>();
  return {
    ...actual, // keep the real SourceFetchError class
    isGitAvailable: vi.fn(),
    fetchRepoManifests: vi.fn(),
  };
});

import {
  INSPECT_PROJECT_SOURCE_TOOL_NAME,
  inspectProjectSourceToolDefinition,
  runInspectProjectSource,
} from "./inspect-tool.js";
import {
  fetchRepoManifests,
  isGitAvailable,
  SourceFetchError,
} from "./manifest-fetcher.js";
import type { FetchedRepo } from "./types.js";

const mockGit = vi.mocked(isGitAvailable);
const mockFetch = vi.mocked(fetchRepoManifests);

beforeEach(() => {
  vi.clearAllMocks();
  mockGit.mockResolvedValue(true);
});

describe("inspectProjectSourceToolDefinition", () => {
  it("uses a read-only name and requires git_url", () => {
    const def = inspectProjectSourceToolDefinition();
    expect(def.function.name).toBe(INSPECT_PROJECT_SOURCE_TOOL_NAME);
    expect(INSPECT_PROJECT_SOURCE_TOOL_NAME.startsWith("rainbond_get_")).toBe(true);
    expect(def.function.parameters.required).toContain("git_url");
  });

  it("documents source-profile capability boundaries", () => {
    const def = inspectProjectSourceToolDefinition();

    expect(def.function.description).toContain("not a raw file reader");
    expect(def.function.description).toContain("not read arbitrary paths");
    expect(def.function.description).toContain("not look up official deployment docs");
  });
});

describe("runInspectProjectSource", () => {
  it("returns ok:false without fetching when git_url is missing", async () => {
    const r = await runInspectProjectSource({});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("unsupported_host");
    expect(r.capability_boundaries.not_supported).toContain(
      "raw_file_contents"
    );
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("returns ok:false when git is unavailable", async () => {
    mockGit.mockResolvedValue(false);
    const r = await runInspectProjectSource({ git_url: "https://x/git-missing.git" });
    expect(r.ok).toBe(false);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("builds a profile from fetched manifests", async () => {
    const fetched: FetchedRepo = {
      tree: ["go.mod", "Dockerfile"],
      files: [
        { path: "go.mod", content: "module x\n\ngo 1.22\n" },
        { path: "Dockerfile", content: "FROM golang\nEXPOSE 8080\n" },
      ],
      truncated: false,
    };
    mockFetch.mockResolvedValue(fetched);
    const r = await runInspectProjectSource({ git_url: "https://x/go-app.git" });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.services[0].language).toBe("go");
      expect(r.services[0].ports).toEqual([8080]);
    }
    expect(r.capability_boundaries.returns).toContain(
      "compact_profile_evidence"
    );
    expect(r.capability_boundaries.not_supported).toEqual(
      expect.arrayContaining([
        "raw_file_contents",
        "arbitrary_path_reads",
        "official_deployment_docs_lookup",
      ])
    );
  });

  it("maps SourceFetchError to ok:false with its reason", async () => {
    mockFetch.mockRejectedValue(
      new SourceFetchError("private_or_unreachable", "private repo")
    );
    const r = await runInspectProjectSource({ git_url: "https://x/private.git" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("private_or_unreachable");
  });

  it("caches results so identical calls fetch only once", async () => {
    mockFetch.mockResolvedValue({
      tree: ["package.json"],
      files: [{ path: "package.json", content: JSON.stringify({ name: "a" }) }],
      truncated: false,
    });
    const url = "https://x/cache-me.git";
    await runInspectProjectSource({ git_url: url });
    await runInspectProjectSource({ git_url: url });
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });
});
