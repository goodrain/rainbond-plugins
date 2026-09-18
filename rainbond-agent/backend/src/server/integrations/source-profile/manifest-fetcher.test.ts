import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveCloneUrl } from "./manifest-fetcher.js";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("resolveCloneUrl", () => {
  it("proxies a bare github.com URL via ghfast.top by default", () => {
    expect(resolveCloneUrl("https://github.com/docker/welcome-to-docker")).toBe(
      "https://ghfast.top/https://github.com/docker/welcome-to-docker"
    );
  });

  it("proxies raw.githubusercontent.com URLs", () => {
    expect(
      resolveCloneUrl("https://raw.githubusercontent.com/foo/bar/main/x")
    ).toBe("https://ghfast.top/https://raw.githubusercontent.com/foo/bar/main/x");
  });

  it("leaves an already-proxied URL untouched", () => {
    const proxied = "https://ghfast.top/https://github.com/foo/bar.git";
    expect(resolveCloneUrl(proxied)).toBe(proxied);
    const cc = "https://gh.rainbond.cc/https://github.com/foo/bar.git";
    expect(resolveCloneUrl(cc)).toBe(cc);
  });

  it("leaves non-github hosts untouched (gitee / gitlab / self-hosted)", () => {
    expect(resolveCloneUrl("https://gitee.com/foo/bar.git")).toBe(
      "https://gitee.com/foo/bar.git"
    );
    expect(resolveCloneUrl("https://gitlab.com/foo/bar.git")).toBe(
      "https://gitlab.com/foo/bar.git"
    );
  });

  it("honors COPILOT_GITHUB_PROXY override", () => {
    vi.stubEnv("COPILOT_GITHUB_PROXY", "https://my.proxy/");
    expect(resolveCloneUrl("https://github.com/foo/bar")).toBe(
      "https://my.proxy/https://github.com/foo/bar"
    );
  });

  it("disables proxying when COPILOT_GITHUB_PROXY is empty", () => {
    vi.stubEnv("COPILOT_GITHUB_PROXY", "");
    expect(resolveCloneUrl("https://github.com/foo/bar")).toBe(
      "https://github.com/foo/bar"
    );
  });
});
