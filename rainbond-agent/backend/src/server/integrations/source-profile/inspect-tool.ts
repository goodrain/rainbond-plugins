/**
 * 只读 LLM 工具 `rainbond_inspect_project_source`。
 *
 * 给主 LLM 在创建/修复 source 组件**之前**读源码画像用，替代"靠猜"。
 * read-only：不进 mutable-tool-policy / 审批闸门。
 * 内置 TTL 缓存 + in-flight 去重 + clone 并发上限 + 无 git 降级。
 */
import type { ToolDefinition } from "../../../llm/types.js";
import type { ProfileResult } from "./types.js";
import {
  fetchRepoManifests,
  isGitAvailable,
  SourceFetchError,
} from "./manifest-fetcher.js";
import { buildProjectProfile } from "./project-profiler.js";
import { Semaphore, TtlCache } from "./profile-cache.js";

// 用 read-only 前缀（rainbond_get_）命名：isReadOnlyMcpToolName 据此分类，
// 永不会被 isMutableMcpToolName 误判为写工具 / 误进审批闸门。
export const INSPECT_PROJECT_SOURCE_TOOL_NAME =
  "rainbond_get_project_source_profile";

const CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_CONCURRENT_FETCHES = 3;

const profileCache = new TtlCache<ProfileResult>(CACHE_TTL_MS);
const fetchSemaphore = new Semaphore(MAX_CONCURRENT_FETCHES);

export const SOURCE_PROFILE_CAPABILITY_BOUNDARIES = {
  returns: [
    "compact_profile_evidence",
    "manifest-derived service topology hints",
    "language/framework/build/dependency/port/env-key signals",
  ],
  not_supported: [
    "raw_file_contents",
    "arbitrary_path_reads",
    "official_deployment_docs_lookup",
    "internet_search",
  ],
  instruction:
    "Use this tool as compact source-profile evidence only. If you need raw docker-compose content, arbitrary files, or official deployment documentation, stop and explain that this tool cannot provide them instead of retrying.",
} as const;

export type SourceProfileToolResult = ProfileResult & {
  capability_boundaries: typeof SOURCE_PROFILE_CAPABILITY_BOUNDARIES;
};

function withCapabilityBoundaries(
  result: ProfileResult
): SourceProfileToolResult {
  return {
    ...result,
    capability_boundaries: SOURCE_PROFILE_CAPABILITY_BOUNDARIES,
  };
}

export function inspectProjectSourceToolDefinition(): ToolDefinition {
  return {
    type: "function",
    function: {
      name: INSPECT_PROJECT_SOURCE_TOOL_NAME,
      description:
        "读取一个 git 源码仓库的 manifest 文件（package.json / go.mod / requirements.txt / pom.xml / Dockerfile / docker-compose.yml / rainbond.app.json 等），返回紧凑的『项目画像』：服务划分、语言/框架/版本、image 还是源码构建、声明的端口、依赖关系(depends_on)、数据卷、环境变量 key、启动命令线索。" +
        "若 compose 用 `profiles:` 门控了可选服务（如多个互斥的向量库/数据库），它们不进 `services[]`（默认不部署），而是汇总到 `optionalServices`（含 name/image/profiles/ports/dependsOn 摘要）；需要时再让用户选择启用哪个。" +
        "在创建或修复任何 source-backed 组件之前，先调用本工具拿到画像，并据此填写构建参数 / 端口 / 子目录 / 依赖 / 分支，**不要在没读画像时凭默认值猜**。" +
        "创建组件的分支用画像返回的 `repo.defaultBranch`（仓库真实默认分支），不要凭习惯猜 master / main。" +
        "只读、安全、无副作用。私有/不可达仓库会返回 ok:false，此时应明确告知用户『基于有限信息』并回退到后端检测，而不是猜。" +
        "Capability boundary: this is not a raw file reader, does not read arbitrary paths, and does not look up official deployment docs or internet sources. If you need those, stop and summarize the capability mismatch instead of retrying this tool.",
      parameters: {
        type: "object",
        properties: {
          git_url: {
            type: "string",
            description:
              "仓库 git URL，必须是用户在本会话中提供过的原值（含已有的代理前缀，如 ghfast.top）。不要自行编造或改写。",
          },
          ref: {
            type: "string",
            description: "分支 / tag / commit，可选；缺省用仓库默认分支。",
          },
          subdirectory: {
            type: "string",
            description: "monorepo 时关注的子目录，可选（当前版本仅作提示，画像仍覆盖全仓）。",
          },
          compose_file_path: {
            type: "string",
            description:
              "可选：compose 编排文件在仓库内的路径（如 docker-compose.production.yaml）。" +
              "当用户给出的链接或描述明确指向某个具体的 compose 文件时（例如 GitHub blob URL 末尾的文件名），必须传入该路径，画像将强制以该文件为拓扑来源；" +
              "不传则按默认顺序选择根目录 compose。不要在用户没有指明时凭空猜测。",
          },
        },
        required: ["git_url"],
      },
    },
  };
}

function cacheKey(gitUrl: string, ref?: string, composeFilePath?: string): string {
  return `${gitUrl.trim()}\n${ref?.trim() || ""}\n${composeFilePath?.trim() || ""}`;
}

/**
 * 执行画像。永不抛出——失败一律转成 ok:false 的 ProfileResult，
 * 让主流程安全降级（§八 失败矩阵）。
 */
export async function runInspectProjectSource(args: {
  git_url?: unknown;
  ref?: unknown;
  subdirectory?: unknown;
  compose_file_path?: unknown;
}): Promise<SourceProfileToolResult> {
  const gitUrl = typeof args.git_url === "string" ? args.git_url.trim() : "";
  const ref = typeof args.ref === "string" && args.ref.trim() ? args.ref.trim() : undefined;
  const composeFilePath =
    typeof args.compose_file_path === "string" && args.compose_file_path.trim()
      ? args.compose_file_path.trim()
      : undefined;

  if (!gitUrl) {
    return withCapabilityBoundaries({
      ok: false,
      reason: "unsupported_host",
      message: "缺少 git_url，无法读取源码画像。",
    });
  }

  if (!(await isGitAvailable())) {
    return withCapabilityBoundaries({
      ok: false,
      reason: "git_unavailable",
      message: "运行环境缺少 git，无法读取源码画像；请回退到后端检测。",
    });
  }

  const result = await profileCache.getOrLoad(
    cacheKey(gitUrl, ref, composeFilePath),
    async () => {
    try {
      const fetched = await fetchSemaphore.run(() =>
        fetchRepoManifests(gitUrl, { ref })
      );
      return buildProjectProfile(fetched, { composeFilePath });
    } catch (err) {
      if (err instanceof SourceFetchError) {
        return { ok: false, reason: err.reason, message: err.message };
      }
      return {
        ok: false,
        reason: "private_or_unreachable",
        message: err instanceof Error ? err.message : "源码拉取失败",
      };
    }
    }
  );
  return withCapabilityBoundaries(result);
}
