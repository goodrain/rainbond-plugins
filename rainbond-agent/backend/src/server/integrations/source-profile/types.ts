/**
 * Source Project Profile — 类型定义。
 *
 * 画像是"部署级"结构化证据：字段足以驱动在 Rainbond 建组件，
 * 不只是给 LLM 看的 hint。见 docs/plans/2026-05-29-source-project-profile-design.md。
 */

export type DeployKind = "source" | "image" | "unknown";

export type VolumeKind = "named" | "bind" | "anonymous";

export interface VolumeIntent {
  /** 容器内挂载路径（持久化意图所在） */
  path: string;
  kind: VolumeKind;
}

/**
 * profile 门控的可选服务的紧凑摘要（控制 token）。
 * 不进 `services[]`、不算 confidence/readiness，仅作"需要时让用户选择"的线索。
 */
export interface OptionalServiceSummary {
  name: string;
  image: string | null;
  deployKind: DeployKind;
  /** 触发该服务所属的 compose profile 名（如 mysql / weaviate） */
  profiles: string[];
  ports: number[];
  dependsOn: string[];
}

export interface ServiceProfile {
  /** 服务名（compose service 名 / 子目录名 / manifest 声明名） */
  name: string;
  /** 相对仓库根的子目录；根服务为 "" */
  subdir: string;
  deployKind: DeployKind;
  /** image 模式时的镜像地址；否则 null */
  image: string | null;
  /** compose `profiles:`（profile 门控）。激活服务无此字段或为空。 */
  profiles?: string[];
  language?: string;
  languageVersion?: string;
  framework?: string;
  /** 是哪个 manifest 暴露了语言/构建信号，便于追溯 */
  buildSignal?: string;
  dockerfile: boolean;
  /** 启动命令线索：来自 Dockerfile CMD / Procfile / compose command */
  startHint?: string;
  /** 监听端口；**确定才给，给不出留空 []**（§6.4 未知值纪律） */
  ports: number[];
  /** 仅环境变量 key，绝不带值（§7 密钥红线） */
  envKeys: string[];
  /** 显式依赖边：compose depends_on / rainbond.app.json depends_on */
  dependsOn: string[];
  /** 持久化意图，喂 Rainbond 存储配置 */
  volumes: VolumeIntent[];
  /** 推测的运行时依赖（如 postgres(推测自 lib/pq)） */
  runtimeDeps: string[];
  notes: string[];
}

export type TopologySource = "none" | "compose" | "rainbond.app.json";

export type ReadinessIssueSeverity = "blocking" | "warning" | "recommendation";

export interface ReadinessIssue {
  service?: string;
  code: string;
  severity: ReadinessIssueSeverity;
  message: string;
}

export interface ReadinessGate {
  ready: boolean;
  minimumConfidenceScore: number;
  blockers: ReadinessIssue[];
  warnings: ReadinessIssue[];
  recommendations: ReadinessIssue[];
}

export interface ConfidenceDeduction {
  code: string;
  points: number;
  message: string;
}

export interface ServiceConfidenceBreakdown {
  service: string;
  score: number;
  evidence: string[];
  deductions: ConfidenceDeduction[];
}

export interface ConfidenceBreakdown {
  topology: {
    source: TopologySource;
    score: number;
    evidence: string[];
  };
  services: ServiceConfidenceBreakdown[];
}

export interface RepoRef {
  host?: string;
  owner?: string;
  name?: string;
  /** 实际使用的 ref（调用方传入的 ref，缺省时等于 defaultBranch） */
  ref?: string;
  /** clone 时解析到的仓库默认分支（如 main / master）。LLM 建源码组件时应直接用它，不要猜。 */
  defaultBranch?: string;
}

export interface ProjectProfile {
  ok: true;
  repo?: RepoRef;
  layout: "single" | "monorepo" | "unknown";
  topologySource: TopologySource;
  services: ServiceProfile[];
  /** profile 门控的可选服务摘要（默认不部署，需用户选择时启用） */
  optionalServices?: OptionalServiceSummary[];
  confidenceScore: number;
  confidenceBreakdown: ConfidenceBreakdown;
  readinessGate: ReadinessGate;
  /** 顶层目录树（截断后），来自 git ls-tree，layout 推断证据 */
  rootFiles: string[];
  notes: string[];
  truncated: boolean;
}

export type ProfileFailureReason =
  | "private_or_unreachable"
  | "timeout"
  | "too_large"
  | "unsupported_host"
  | "git_unavailable"
  | "no_manifest";

export interface ProfileFailure {
  ok: false;
  reason: ProfileFailureReason;
  message: string;
}

export type ProfileResult = ProjectProfile | ProfileFailure;

/** 已拉取的单个文件（解耦解析与 git 拉取） */
export interface FetchedFile {
  /** 相对仓库根的路径 */
  path: string;
  content: string;
}

/** ManifestFetcher 的产物，喂给 ProjectProfiler */
export interface FetchedRepo {
  repo?: RepoRef;
  /** 完整文件路径列表（ls-tree 结果，截断后） */
  tree: string[];
  /** 命中白名单、已取内容的 manifest 文件 */
  files: FetchedFile[];
  truncated: boolean;
}
