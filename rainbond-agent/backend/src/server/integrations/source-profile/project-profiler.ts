/**
 * ProjectProfiler — FetchedRepo → ProjectProfile（纯函数、无网络、可单测）。
 *
 * 证据优先级（高→低，§6.4）：
 *   rainbond.app.json  >  compose  >  目录级 manifest（Dockerfile EXPOSE > 语言）
 * 端口/启动命令给不出确定值时**留空**，不编默认（§6.4 未知值纪律）。
 */
import type {
  ConfidenceBreakdown,
  ConfidenceDeduction,
  FetchedFile,
  FetchedRepo,
  OptionalServiceSummary,
  ProjectProfile,
  ProfileResult,
  ReadinessGate,
  ReadinessIssue,
  ServiceProfile,
} from "./types.js";
import { basenameLower, dirOf, isComposeVariantBasename } from "./manifest-whitelist.js";
import type { ManifestInsight } from "./parsers/insight.js";
import { parseCompose } from "./parsers/compose-parser.js";
import { parseEnvFile } from "./parsers/env-interpolation.js";
import { parsePackageJson } from "./parsers/node-parser.js";
import { parseGoMod } from "./parsers/go-parser.js";
import { parsePythonRequirements } from "./parsers/python-parser.js";
import { parseDockerfile } from "./parsers/dockerfile-parser.js";
import { parseRainbondAppJson } from "./parsers/rbd-app-json-parser.js";

const MAX_ROOT_FILES = 40;
const MINIMUM_CONFIDENCE_SCORE = 70;

type FilesByDir = Map<string, Map<string, string>>;

function indexByDir(files: FetchedFile[]): FilesByDir {
  const byDir: FilesByDir = new Map();
  for (const f of files) {
    const dir = dirOf(f.path);
    const base = basenameLower(f.path);
    if (!byDir.has(dir)) {
      byDir.set(dir, new Map());
    }
    byDir.get(dir)!.set(base, f.content);
  }
  return byDir;
}

function getFile(byDir: FilesByDir, dir: string, base: string): string | undefined {
  return byDir.get(dir)?.get(base);
}

/**
 * 合并 compose 同目录的 .env / .env.example 变量，仅用于插值（§7：env 值不进输出）。
 * .env 优先级高于 .env.example，故先放 example 再用 .env 覆盖。
 */
function collectEnvVars(byDir: FilesByDir, dir: string): Map<string, string> {
  const merged = new Map<string, string>();
  const example = getFile(byDir, dir, ".env.example");
  if (example) {
    for (const [k, v] of parseEnvFile(example)) merged.set(k, v);
  }
  const dotenv = getFile(byDir, dir, ".env");
  if (dotenv) {
    for (const [k, v] of parseEnvFile(dotenv)) merged.set(k, v);
  }
  return merged;
}

/** 取最浅（路径段最少）的某基名文件 */
function findShallowest(files: FetchedFile[], bases: string[]): FetchedFile | undefined {
  const set = new Set(bases);
  return files
    .filter((f) => set.has(basenameLower(f.path)))
    .sort((a, b) => a.path.split("/").length - b.path.split("/").length)[0];
}

/** 把语言/构建 insight 合并进 service，不覆盖已有的权威字段 */
function applyInsight(service: ServiceProfile, insight: ManifestInsight): void {
  if (!service.language && insight.language) service.language = insight.language;
  if (!service.languageVersion && insight.languageVersion)
    service.languageVersion = insight.languageVersion;
  if (!service.framework && insight.framework) service.framework = insight.framework;
  if (!service.buildSignal && insight.buildSignal)
    service.buildSignal = insight.buildSignal;
  if (!service.startHint && insight.startHint) service.startHint = insight.startHint;
  // 端口：已有（compose/rbd 权威）则不动；否则用 insight（Dockerfile EXPOSE）
  if (service.ports.length === 0 && insight.ports?.length) {
    service.ports = insight.ports;
  }
  for (const dep of insight.runtimeDeps || []) {
    if (!service.runtimeDeps.includes(dep)) service.runtimeDeps.push(dep);
  }
  for (const note of insight.notes || []) {
    if (!service.notes.includes(note)) service.notes.push(note);
  }
}

/** 用某子目录的 manifest 富化 service（语言、Dockerfile 端口/启动命令） */
function enrichFromDir(service: ServiceProfile, byDir: FilesByDir, dir: string): void {
  const pkg = getFile(byDir, dir, "package.json");
  if (pkg) applyInsight(service, parsePackageJson(pkg));

  const goMod = getFile(byDir, dir, "go.mod");
  if (goMod) applyInsight(service, parseGoMod(goMod));

  const req = getFile(byDir, dir, "requirements.txt");
  if (req) applyInsight(service, parsePythonRequirements(req));
  const pyproject = getFile(byDir, dir, "pyproject.toml");
  if (pyproject) applyInsight(service, parsePythonRequirements(pyproject, "pyproject.toml"));

  const dockerfile = getFile(byDir, dir, "dockerfile");
  if (dockerfile) {
    service.dockerfile = true;
    applyInsight(service, parseDockerfile(dockerfile));
  }
}

const LANGUAGE_MANIFEST_BASES = [
  "package.json",
  "go.mod",
  "requirements.txt",
  "pyproject.toml",
  "pom.xml",
];

function topologyConfidence(topologySource: ProjectProfile["topologySource"]): ConfidenceBreakdown["topology"] {
  if (topologySource === "rainbond.app.json") {
    return {
      source: topologySource,
      score: 95,
      evidence: ["rainbond.app.json declares deployment topology"],
    };
  }
  if (topologySource === "compose") {
    return {
      source: topologySource,
      score: 90,
      evidence: ["compose file declares services and deployment topology"],
    };
  }
  return {
    source: topologySource,
    score: 70,
    evidence: ["service topology inferred from repository manifests"],
  };
}

function issue(
  service: string,
  code: string,
  severity: ReadinessIssue["severity"],
  message: string
): ReadinessIssue {
  return { service, code, severity, message };
}

function sourceLocationUnknown(service: ServiceProfile): boolean {
  return service.notes.some((note) => note.includes("source location is unknown"));
}

function hasSourceBuildSignal(service: ServiceProfile): boolean {
  return Boolean(service.buildSignal || service.dockerfile || service.language);
}

function evaluateService(service: ServiceProfile): {
  score: number;
  evidence: string[];
  deductions: ConfidenceDeduction[];
  issues: ReadinessIssue[];
} {
  const evidence: string[] = [];
  const deductions: ConfidenceDeduction[] = [];
  const issues: ReadinessIssue[] = [];

  const addDeduction = (code: string, points: number, message: string): void => {
    deductions.push({ code, points, message });
  };

  if (service.deployKind !== "unknown") {
    evidence.push(`deploy kind: ${service.deployKind}`);
  }
  if (service.image) {
    evidence.push(`image: ${service.image}`);
  }
  if (service.subdir !== undefined) {
    evidence.push(`build path: ${service.subdir || "."}`);
  }
  if (service.buildSignal) {
    evidence.push(`build signal: ${service.buildSignal}`);
  }
  if (service.dockerfile) {
    evidence.push("dockerfile");
  }
  if (service.language) {
    evidence.push(`language: ${service.language}`);
  }
  if (service.ports.length > 0) {
    evidence.push(`ports: ${service.ports.join(",")}`);
  }

  if (service.deployKind === "unknown") {
    issues.push(
      issue(
        service.name,
        "missing_deploy_kind",
        "blocking",
        "Service has neither image nor source build evidence; safe component creation is blocked."
      )
    );
    addDeduction(
      "missing_deploy_kind",
      55,
      "No deploy kind could be determined from manifests."
    );
  }

  if (service.deployKind === "image" && !service.image) {
    issues.push(
      issue(
        service.name,
        "missing_image",
        "blocking",
        "Image service is missing an image reference."
      )
    );
    addDeduction("missing_image", 55, "Image deploy kind requires an image reference.");
  }

  if (service.deployKind === "source") {
    if (sourceLocationUnknown(service)) {
      issues.push(
        issue(
          service.name,
          "missing_source_location",
          "blocking",
          "Source service does not include a usable repository location or subdirectory evidence."
        )
      );
      addDeduction(
        "missing_source_location",
        60,
        "Source component lacks reliable source location evidence."
      );
    }

    if (!hasSourceBuildSignal(service)) {
      issues.push(
        issue(
          service.name,
          "missing_source_build_signal",
          "blocking",
          "Source service has no language, Dockerfile, compose, or Rainbond build signal."
        )
      );
      addDeduction(
        "missing_source_build_signal",
        45,
        "Source component lacks build signal evidence."
      );
    }
  }

  if (service.ports.length === 0) {
    issues.push(
      issue(
        service.name,
        "missing_ports",
        "warning",
        "No explicit container port was found; Rainbond creation may require user confirmation."
      )
    );
    addDeduction("missing_ports", 10, "No explicit port evidence.");
  }

  if (service.deployKind === "source" && !service.language && !service.dockerfile) {
    issues.push(
      issue(
        service.name,
        "missing_language_signal",
        "recommendation",
        "No language manifest or Dockerfile was found for this source service."
      )
    );
    addDeduction("missing_language_signal", 10, "No language or Dockerfile evidence.");
  }

  const score = Math.max(
    0,
    100 - deductions.reduce((sum, deduction) => sum + deduction.points, 0)
  );

  return { score, evidence, deductions, issues };
}

function buildConfidenceAndReadiness(
  topologySource: ProjectProfile["topologySource"],
  services: ServiceProfile[]
): {
  confidenceScore: number;
  confidenceBreakdown: ConfidenceBreakdown;
  readinessGate: ReadinessGate;
} {
  const topology = topologyConfidence(topologySource);
  const evaluated = services.map((service) => ({
    service,
    result: evaluateService(service),
  }));
  const serviceScores = evaluated.map(({ result }) => result.score);
  const averageServiceScore =
    serviceScores.length > 0
      ? Math.round(serviceScores.reduce((sum, score) => sum + score, 0) / serviceScores.length)
      : 0;
  const blockers = evaluated.flatMap(({ result }) =>
    result.issues.filter((item) => item.severity === "blocking")
  );
  const warnings = evaluated.flatMap(({ result }) =>
    result.issues.filter((item) => item.severity === "warning")
  );
  const recommendations = evaluated.flatMap(({ result }) =>
    result.issues.filter((item) => item.severity === "recommendation")
  );
  const rawScore = Math.round(topology.score * 0.4 + averageServiceScore * 0.6);
  const confidenceScore = blockers.length > 0 ? Math.min(rawScore, 60) : rawScore;
  const readinessGate: ReadinessGate = {
    ready: blockers.length === 0 && confidenceScore >= MINIMUM_CONFIDENCE_SCORE,
    minimumConfidenceScore: MINIMUM_CONFIDENCE_SCORE,
    blockers,
    warnings,
    recommendations,
  };

  return {
    confidenceScore,
    confidenceBreakdown: {
      topology,
      services: evaluated.map(({ service, result }) => ({
        service: service.name,
        score: result.score,
        evidence: result.evidence,
        deductions: result.deductions,
      })),
    },
    readinessGate,
  };
}

/** 无 compose / rbd 时，按目录推断服务（每个含语言 manifest 的目录一个服务） */
function servicesFromDirs(byDir: FilesByDir): ServiceProfile[] {
  const dirs: string[] = [];
  for (const [dir, files] of byDir) {
    if (LANGUAGE_MANIFEST_BASES.some((b) => files.has(b)) || files.has("dockerfile")) {
      dirs.push(dir);
    }
  }
  dirs.sort((a, b) => a.split("/").length - b.split("/").length);

  return dirs.map((dir): ServiceProfile => {
    const service: ServiceProfile = {
      name: dir === "" ? "app" : dir.split("/").pop()!,
      subdir: dir,
      deployKind: "source",
      image: null,
      dockerfile: false,
      ports: [],
      envKeys: [],
      dependsOn: [],
      volumes: [],
      runtimeDeps: [],
      notes: [],
    };
    enrichFromDir(service, byDir, dir);
    return service;
  });
}

export interface BuildProjectProfileOptions {
  /**
   * 用户显式指定的 compose 文件仓库内路径（如 docker-compose.production.yaml）。
   * 命中时优先于默认 compose 选择与 rainbond.app.json——该参数只在用户
   * 明确指向某个编排文件时传入，是最强的意图信号。
   */
  composeFilePath?: string;
}

function normalizeRepoPath(path: string): string {
  return path.replace(/^\.\//, "").replace(/^\//, "").toLowerCase();
}

export function buildProjectProfile(
  repo: FetchedRepo,
  opts?: BuildProjectProfileOptions
): ProfileResult {
  if (repo.files.length === 0) {
    return {
      ok: false,
      reason: "no_manifest",
      message: "未在仓库中找到可识别的 manifest 文件，画像不可用。",
    };
  }

  const byDir = indexByDir(repo.files);
  const notes: string[] = [];
  let services: ServiceProfile[];
  let optionalServices: OptionalServiceSummary[] = [];
  let topologySource: ProjectProfile["topologySource"];

  let rbdFile = findShallowest(repo.files, ["rainbond.app.json"]);
  let composeFile = findShallowest(repo.files, [
    "docker-compose.yml",
    "docker-compose.yaml",
    "compose.yml",
    "compose.yaml",
  ]);

  const requestedComposePath = opts?.composeFilePath?.trim();
  if (requestedComposePath) {
    const wanted = normalizeRepoPath(requestedComposePath);
    const explicit = repo.files.find(
      (f) => normalizeRepoPath(f.path) === wanted
    );
    if (explicit) {
      composeFile = explicit;
      // 用户点名了编排文件，跳过 rainbond.app.json 的默认最高优先级。
      rbdFile = undefined;
      notes.push(
        `按用户指定使用 ${explicit.path} 作为编排拓扑来源。`
      );
    } else {
      notes.push(
        `未在仓库中找到用户指定的 compose 文件「${requestedComposePath}」` +
          `（可能路径有误或超出探测深度），已回退到默认 manifest 选择；` +
          `请与用户确认路径后重试。`
      );
    }
  } else {
    // 无显式指定时，提醒存在其它 compose 变体（生产/override 等），
    // 避免默认拿开发版 compose 误导部署拓扑。
    const variants = repo.files
      .map((f) => f.path)
      .filter((path) => {
        const base = basenameLower(path);
        return (
          isComposeVariantBasename(base) &&
          normalizeRepoPath(path) !== normalizeRepoPath(composeFile?.path || "")
        );
      });
    if (variants.length > 0) {
      notes.push(
        `仓库内还存在其它 compose 编排文件：${variants.join(", ")}。` +
          `当前画像基于 ${composeFile ? composeFile.path : "默认 manifest"}；` +
          `若用户意图是生产部署或指明了某个文件，请带 compose_file_path 重新读取画像。`
      );
    }
  }

  if (rbdFile) {
    services = parseRainbondAppJson(rbdFile.content);
    topologySource = "rainbond.app.json";
    notes.push("检测到 rainbond.app.json，按用户自带拓扑处理（最高优先级）。");
    // 源码组件仍可用其子目录 manifest 富化语言信息
    for (const svc of services) {
      if (svc.subdir || svc.deployKind === "source") {
        enrichFromDir(svc, byDir, svc.subdir);
      }
    }
  } else if (composeFile) {
    const composeDir = dirOf(composeFile.path);
    const env = collectEnvVars(byDir, composeDir);
    const parsed = parseCompose(composeFile.content, composeDir, { env });
    services = parsed.services;
    optionalServices = parsed.optionalServices;
    topologySource = "compose";
    notes.push(
      `检测到 ${basenameLower(composeFile.path)}，按 compose 拓扑解析 services/ports/depends_on/volumes。`
    );
    if (parsed.activeProfiles.length > 0) {
      notes.push(
        `按 .env / .env.example 的 COMPOSE_PROFILES 默认激活 profiles: ${parsed.activeProfiles.join(
          ", "
        )}。`
      );
    }
    if (optionalServices.length > 0) {
      const profileNames = [
        ...new Set(optionalServices.flatMap((s) => s.profiles)),
      ];
      notes.push(
        `检测到 ${optionalServices.length} 个 profile 门控的可选服务（profiles: ${profileNames.join(
          ", "
        )}），默认不部署；需要时让用户选择。`
      );
    }
    for (const svc of services) {
      if (svc.deployKind === "source") {
        enrichFromDir(svc, byDir, svc.subdir);
      }
    }
  } else {
    services = servicesFromDirs(byDir);
    topologySource = "none";
  }

  if (services.length === 0) {
    return {
      ok: false,
      reason: "no_manifest",
      message: "找到 manifest 但未能解析出任何服务，画像不可用。",
    };
  }

  const layout: ProjectProfile["layout"] =
    services.length > 1 ? "monorepo" : "single";
  const readiness = buildConfidenceAndReadiness(topologySource, services);

  return {
    ok: true,
    repo: repo.repo,
    layout,
    topologySource,
    services,
    ...(optionalServices.length > 0 ? { optionalServices } : {}),
    ...readiness,
    rootFiles: repo.tree.slice(0, MAX_ROOT_FILES),
    notes,
    truncated: repo.truncated || repo.tree.length > MAX_ROOT_FILES,
  };
}
