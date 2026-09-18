/**
 * Manifest 白名单 + 路径匹配。
 *
 * 拉取层用它从 `git ls-tree` 的全路径列表里精确筛出要 `cat-file` 的文件
 * （见 §6.1 实测修正：不靠 sparse glob，靠代码侧精确筛）。
 * profiler 也用它做基础名归类。
 */

/** 命中即取内容的 manifest 文件基名（小写比较） */
export const MANIFEST_BASENAMES = new Set<string>([
  "package.json",
  "pnpm-workspace.yaml",
  "go.mod",
  "go.work",
  "requirements.txt",
  "pyproject.toml",
  "pipfile",
  "pom.xml",
  "build.gradle",
  "settings.gradle",
  "gemfile",
  "composer.json",
  "cargo.toml",
  "dockerfile",
  "procfile",
  "docker-compose.yml",
  "docker-compose.yaml",
  "compose.yml",
  "compose.yaml",
  "rainbond.app.json",
  // 其余 compose 命名变体（docker-compose.production.yaml /
  // docker-compose.prod.yml / compose.override.yaml 等）由
  // COMPOSE_VARIANT_PATTERN 兜底匹配，见 isComposeVariantBasename。
  // compose `${VAR:-default}` 插值的变量来源（仅用于推断 ports/路径，值不进输出 §7）
  ".env",
  ".env.example",
]);

/** 探到这些目录段直接跳过（vendor / 依赖 / 构建产物，不是用户源码意图） */
const EXCLUDED_PATH_SEGMENTS = [
  "node_modules",
  "vendor",
  ".git",
  "dist",
  "build",
  "testdata",
  "__pycache__",
  ".venv",
];

/**
 * compose 命名变体：`docker-compose.<suffix>.yml` / `compose-<suffix>.yaml` 等。
 * 用户给的往往是 docker-compose.production.yaml 这类具名编排文件，
 * 不进白名单就根本不会被拉取，画像只能退回开发版 compose（错误拓扑）。
 */
const COMPOSE_VARIANT_PATTERN = /^(docker-)?compose[.-][a-z0-9._-]+\.ya?ml$/;

export function isComposeVariantBasename(basename: string): boolean {
  return COMPOSE_VARIANT_PATTERN.test(basename);
}

export function basenameLower(path: string): string {
  const parts = path.split("/");
  return (parts[parts.length - 1] || "").toLowerCase();
}

export function dirOf(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx === -1 ? "" : path.slice(0, idx);
}

export function isExcludedPath(path: string): boolean {
  const segments = path.toLowerCase().split("/");
  return segments.some((seg) => EXCLUDED_PATH_SEGMENTS.includes(seg));
}

/** 是否是要取内容的白名单 manifest（已排除 vendor 等） */
export function isManifestPath(path: string): boolean {
  if (isExcludedPath(path)) {
    return false;
  }
  const basename = basenameLower(path);
  return MANIFEST_BASENAMES.has(basename) || isComposeVariantBasename(basename);
}

/**
 * 从 ls-tree 全路径列表筛出 manifest 路径。
 * 限制子目录探测深度（默认 2 段，根 + 一级 + 二级），避免深树爆炸（§6.1）。
 */
export function selectManifestPaths(
  treePaths: string[],
  opts?: { maxDepth?: number; maxFiles?: number }
): { selected: string[]; truncated: boolean } {
  const maxDepth = opts?.maxDepth ?? 3;
  const maxFiles = opts?.maxFiles ?? 60;

  const matched = treePaths.filter((p) => {
    if (!isManifestPath(p)) {
      return false;
    }
    const depth = p.split("/").length;
    return depth <= maxDepth;
  });

  if (matched.length <= maxFiles) {
    return { selected: matched, truncated: false };
  }
  return { selected: matched.slice(0, maxFiles), truncated: true };
}
