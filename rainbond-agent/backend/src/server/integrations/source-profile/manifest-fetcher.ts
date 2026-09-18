/**
 * ManifestFetcher — 用已验证的 git 命令拉白名单 manifest（§6.1）。
 *
 *   1) git clone --depth 1 --filter=blob:none --no-checkout   （零 blob、零工作区）
 *   2) git ls-tree -r --name-only HEAD                         （免费拿全树 = layout 证据）
 *   3) 代码侧精确筛白名单 → 对命中文件逐个 cat-file              （只下命中 blob）
 *
 * 临时目录读完即删（try/finally），秒级回收，磁盘零残留（§6.1.1）。
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { selectManifestPaths } from "./manifest-whitelist.js";
import type { FetchedFile, FetchedRepo, RepoRef } from "./types.js";

const execFileAsync = promisify(execFile);

const TEMP_DIR_PREFIX = "rainagent-src-";

function fetchTmpRoot(opts?: { tmpRoot?: string }): string {
  return opts?.tmpRoot || process.env.COPILOT_SRC_FETCH_TMPDIR || tmpdir();
}

let gitAvailable: boolean | undefined;

/** 探测容器内是否有 git 二进制（memoized）。无 git 时工具应降级。 */
export async function isGitAvailable(): Promise<boolean> {
  if (gitAvailable !== undefined) {
    return gitAvailable;
  }
  try {
    await execFileAsync("git", ["--version"], { timeout: 3000 });
    gitAvailable = true;
  } catch {
    gitAvailable = false;
  }
  return gitAvailable;
}

/**
 * 启动清扫：删掉残留的 rainagent-src-* 临时目录（防进程崩在 clone 中途）。
 * 返回删除个数。失败静默（清扫是 best-effort）。
 */
export async function sweepOrphanTempDirs(opts?: {
  tmpRoot?: string;
  olderThanMs?: number;
  now?: number;
}): Promise<number> {
  const root = fetchTmpRoot(opts);
  const olderThanMs = opts?.olderThanMs ?? 60 * 60 * 1000; // 默认 1h 前的才清
  const now = opts?.now ?? Date.now();
  let removed = 0;
  let entries: string[];
  try {
    entries = await readdir(root);
  } catch {
    return 0;
  }
  for (const name of entries) {
    if (!name.startsWith(TEMP_DIR_PREFIX)) {
      continue;
    }
    const full = join(root, name);
    try {
      const info = await stat(full);
      if (now - info.mtimeMs < olderThanMs) {
        continue; // 可能是正在进行的拉取，跳过
      }
      await rm(full, { recursive: true, force: true });
      removed++;
    } catch {
      // 单个清扫失败不影响其它
    }
  }
  return removed;
}

export type SourceFetchReason =
  | "private_or_unreachable"
  | "timeout"
  | "too_large"
  | "unsupported_host";

export class SourceFetchError extends Error {
  constructor(public reason: SourceFetchReason, message: string) {
    super(message);
    this.name = "SourceFetchError";
  }
}

export interface FetchOptions {
  /** 分支/标签/commit；缺省用仓库默认分支 */
  ref?: string;
  /** clone 超时；实测直连 GitHub 可达 ~13s，默认放宽到 15s（§9 切片发现 1） */
  cloneTimeoutMs?: number;
  /** ls-tree / cat-file 单步超时 */
  timeoutMs?: number;
  maxTotalBytes?: number;
  maxFileBytes?: number;
  tmpRoot?: string;
}

const DEFAULTS = {
  cloneTimeoutMs: 15000,
  timeoutMs: 8000,
  maxTotalBytes: 2 * 1024 * 1024,
  maxFileBytes: 256 * 1024,
};

/** clone 时隔离全局 hooks/config，避免执行仓库内脚本（§7 只读安全） */
const SAFE_GIT_ENV = {
  ...process.env,
  GIT_TERMINAL_PROMPT: "0", // 私有仓库不弹交互式凭据输入
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
};

const DEFAULT_GITHUB_PROXY = "https://ghfast.top";

/**
 * 国内集群直连不了 github.com，整个 Rainbond 生态用 ghfast.top 代理克隆。
 * 把裸 github / raw.githubusercontent URL 归一到代理；已带代理或非 github 的原样返回。
 * 可用 COPILOT_GITHUB_PROXY 覆盖代理地址；设为空字符串则关闭代理（如海外部署）。
 */
export function resolveCloneUrl(gitUrl: string): string {
  const url = gitUrl.trim();
  if (/(?:ghfast\.top|gh\.rainbond\.cc)\//i.test(url)) {
    return url; // 已经是代理 URL
  }
  const proxyRaw = process.env.COPILOT_GITHUB_PROXY ?? DEFAULT_GITHUB_PROXY;
  const proxy = proxyRaw.trim().replace(/\/+$/, "");
  if (!proxy) {
    return url; // 显式关闭
  }
  if (
    /^https?:\/\/(?:www\.)?github\.com\//i.test(url) ||
    /^https?:\/\/raw\.githubusercontent\.com\//i.test(url)
  ) {
    return `${proxy}/${url}`;
  }
  return url;
}

function parseRepoRef(gitUrl: string, ref?: string): RepoRef {
  const m = gitUrl.match(/([^/]+)\/([^/]+?)(?:\.git)?(?:[?#].*)?$/);
  const hostMatch = gitUrl.match(/https?:\/\/(?:[^/]*\/)*?([^/]+\.[^/]+)\//);
  return {
    host: hostMatch ? hostMatch[1] : undefined,
    owner: m ? m[1] : undefined,
    name: m ? m[2] : undefined,
    ref,
  };
}

async function git(
  args: string[],
  cwd: string | undefined,
  timeoutMs: number,
  maxBuffer: number
): Promise<string> {
  const { stdout } = await execFileAsync("git", args, {
    cwd,
    timeout: timeoutMs,
    maxBuffer,
    env: SAFE_GIT_ENV,
  });
  return stdout;
}

function classifyGitError(err: unknown): SourceFetchError {
  const e = err as { killed?: boolean; signal?: string; stderr?: string; message?: string };
  if (e.killed || e.signal === "SIGTERM") {
    return new SourceFetchError("timeout", "git 操作超时");
  }
  const text = `${e.stderr || ""} ${e.message || ""}`.toLowerCase();
  if (/ssl|certificate|tls|unable to get local issuer/.test(text)) {
    return new SourceFetchError(
      "private_or_unreachable",
      "TLS/证书验证失败（容器可能缺 ca-certificates，或代理证书不被信任）"
    );
  }
  if (/authentication|could not read|terminal prompts disabled|403|permission|not found|repository not found/.test(text)) {
    return new SourceFetchError("private_or_unreachable", "仓库不可匿名访问或不存在");
  }
  if (/maxbuffer/.test(text)) {
    return new SourceFetchError("too_large", "仓库内容超出大小限制");
  }
  return new SourceFetchError("private_or_unreachable", e.message || "git 拉取失败");
}

/**
 * 拉取一个仓库的白名单 manifest，产出 FetchedRepo。
 * 失败抛 SourceFetchError（调用方据 reason 安全降级）。
 */
export async function fetchRepoManifests(
  gitUrl: string,
  opts: FetchOptions = {}
): Promise<FetchedRepo> {
  const cloneTimeoutMs = opts.cloneTimeoutMs ?? DEFAULTS.cloneTimeoutMs;
  const timeoutMs = opts.timeoutMs ?? DEFAULTS.timeoutMs;
  const maxTotalBytes = opts.maxTotalBytes ?? DEFAULTS.maxTotalBytes;
  const maxFileBytes = opts.maxFileBytes ?? DEFAULTS.maxFileBytes;
  const root = fetchTmpRoot(opts);

  const workdir = await mkdtemp(join(root, TEMP_DIR_PREFIX));
  const repoDir = join(workdir, "repo");
  try {
    const cloneArgs = [
      "clone",
      "--depth",
      "1",
      "--filter=blob:none",
      "--no-checkout",
    ];
    if (opts.ref) {
      cloneArgs.push("--branch", opts.ref);
    }
    cloneArgs.push(resolveCloneUrl(gitUrl), repoDir);

    try {
      await git(cloneArgs, undefined, cloneTimeoutMs, maxTotalBytes);
    } catch (err) {
      throw classifyGitError(err);
    }

    // 解析仓库默认分支（clone 把 HEAD 指向远端默认分支，即使 --no-checkout）。
    // 暴露给 LLM，避免它建源码组件时把分支猜成 master 然后失败重试。
    let defaultBranch: string | undefined;
    try {
      const headRef = await git(
        ["symbolic-ref", "--short", "HEAD"],
        repoDir,
        timeoutMs,
        4096
      );
      defaultBranch = headRef.trim() || undefined;
    } catch {
      defaultBranch = undefined; // detached / 无法解析时留空
    }

    const treeOut = await git(
      ["ls-tree", "-r", "--name-only", "HEAD"],
      repoDir,
      timeoutMs,
      maxTotalBytes
    );
    const tree = treeOut.split("\n").map((s) => s.trim()).filter(Boolean);

    const { selected, truncated: selTruncated } = selectManifestPaths(tree);

    const files: FetchedFile[] = [];
    let totalBytes = 0;
    let truncated = selTruncated;
    for (const path of selected) {
      let content: string;
      try {
        content = await git(["cat-file", "-p", `HEAD:${path}`], repoDir, timeoutMs, maxFileBytes);
      } catch {
        truncated = true; // 单文件超限/读失败 → 跳过，标截断
        continue;
      }
      const bytes = Buffer.byteLength(content, "utf8");
      if (bytes > maxFileBytes) {
        truncated = true;
        continue;
      }
      if (totalBytes + bytes > maxTotalBytes) {
        truncated = true;
        break;
      }
      totalBytes += bytes;
      files.push({ path, content });
    }

    const repo: RepoRef = {
      ...parseRepoRef(gitUrl, opts.ref),
      ref: opts.ref || defaultBranch,
      defaultBranch,
    };
    return { repo, tree, files, truncated };
  } finally {
    await rm(workdir, { recursive: true, force: true }).catch(() => {});
  }
}
