/**
 * docker-compose 解析 → 部署级 ServiceProfile[]（拓扑真相之一）。
 *
 * compose 给出服务划分、image/build、ports、env keys、depends_on、volumes、command。
 * 语言/框架由 profiler 用各服务子目录的 manifest 再富化。
 *
 * 本解析器处理五类 compose 真实复杂度（§WP1 实测 dify 修正）：
 *   - `profiles:` 门控的可选服务：与 COMPOSE_PROFILES 激活集有交集则激活进 services[]，
 *     否则分流到 optionalServices（§Fix 5 修正 dify 默认部署缺数据库/向量库）
 *   - `${VAR:-default}` 插值（ports / volume 容器路径），失败"宁缺勿错"丢弃
 *   - `expose:` 与长短语法 ports 合并
 *   - depends_on 长语法 + 按激活服务裁剪边
 *   - COMPOSE_PROFILES（来自 .env / .env.example）决定哪些 profile 默认激活，
 *     其值可自引用同一 env 文件的变量（如 dify 的 ${VECTOR_STORE:-weaviate}）
 */
import { parse as parseYaml } from "yaml";
import type {
  OptionalServiceSummary,
  ServiceProfile,
  VolumeIntent,
  VolumeKind,
} from "../types.js";
import { dedupePorts, toPort } from "./insight.js";
import { interpolate } from "./env-interpolation.js";

interface ComposeService {
  image?: unknown;
  build?: unknown;
  command?: unknown;
  ports?: unknown;
  expose?: unknown;
  environment?: unknown;
  depends_on?: unknown;
  volumes?: unknown;
  profiles?: unknown;
}

/** parseCompose 的返回：激活服务 + profile 门控的可选服务摘要 + 激活的 profile 集。 */
export interface ComposeParseResult {
  services: ServiceProfile[];
  optionalServices: OptionalServiceSummary[];
  /** 由 COMPOSE_PROFILES 解析出的、默认激活的 profile 名（已去重/trim/插值）。 */
  activeProfiles: string[];
}

export interface ParseComposeOptions {
  /** 同目录 .env / .env.example 合并后的变量表（.env 优先），用于插值 */
  env?: Map<string, string>;
}

/** 归一相对路径：join(baseDir, rel) 后消解 ./ 和 ../ */
export function normalizeRelPath(baseDir: string, rel: string): string {
  const segs = [...baseDir.split("/"), ...rel.split("/")];
  const out: string[] = [];
  for (const seg of segs) {
    if (!seg || seg === ".") {
      continue;
    }
    if (seg === "..") {
      out.pop();
      continue;
    }
    out.push(seg);
  }
  return out.join("/");
}

function envKeys(env: unknown): string[] {
  if (Array.isArray(env)) {
    return env
      .map((e) => String(e).split("=")[0].trim())
      .filter(Boolean);
  }
  if (env && typeof env === "object") {
    return Object.keys(env as Record<string, unknown>);
  }
  return [];
}

function profilesOf(svc: ComposeService): string[] {
  const p = svc.profiles;
  if (Array.isArray(p)) {
    return p.map(String).filter(Boolean);
  }
  return [];
}

/**
 * 从 env map 的 COMPOSE_PROFILES 解析默认激活的 profile 集（§Fix 5）。
 *
 * compose 语义：COMPOSE_PROFILES 列出的 profile 默认激活，对应服务进入部署。
 * 该值自身可含 `${VAR:-default}` 插值，引用**同一 env 文件**里的其他变量
 * （如 dify 的 `${VECTOR_STORE:-weaviate},${DB_TYPE:-postgresql},collaboration`）。
 *
 * 按逗号先分段、再逐段对 env map 自引用单层插值：无法解析的 token 丢弃、
 * 保留可解析部分（§6.4 宁缺勿错），最后 trim/去空/去重。
 * §7：COMPOSE_PROFILES 解析出的是 profile 名列表，不是密钥值，可进 notes。
 */
function resolveActiveProfiles(env: Map<string, string>): string[] {
  const raw = env.get("COMPOSE_PROFILES");
  if (!raw) {
    return [];
  }
  const out: string[] = [];
  for (const token of raw.split(",")) {
    const resolved = interpolate(token.trim(), env);
    if (resolved === null) {
      continue; // 无默认且未定义 → 丢弃该 token，保留其余
    }
    const name = resolved.trim();
    if (name && !out.includes(name)) {
      out.push(name);
    }
  }
  return out;
}

/** depends_on 短语法（数组）与长语法（map 带 condition）都取依赖名。 */
function dependsKeys(dep: unknown): string[] {
  if (Array.isArray(dep)) {
    return dep.map(String).filter(Boolean);
  }
  if (dep && typeof dep === "object") {
    return Object.keys(dep as Record<string, unknown>);
  }
  return [];
}

/** 取容器侧端口段并插值。短语法 "host:container" 取 container；长语法对象取 target。 */
function portsFromList(
  ports: unknown,
  env: Map<string, string>
): Array<number | null> {
  if (!Array.isArray(ports)) {
    return [];
  }
  return ports.map((spec): number | null => {
    if (spec && typeof spec === "object") {
      // 长语法对象：取 target（容器侧）
      const target = (spec as { target?: unknown }).target;
      const resolved = interpolate(String(target ?? ""), env);
      return resolved === null ? null : toPort(resolved);
    }
    // 短语法字符串："host:container" 取 container 段（插值后）
    const resolved = interpolate(String(spec), env);
    if (resolved === null) {
      return null; // 插值失败 → 宁缺勿错（§6.4），调用方过滤
    }
    const segs = resolved.split(":");
    return toPort(segs[segs.length - 1]);
  });
}

/** expose 列表插值后取端口。 */
function exposeFromList(
  expose: unknown,
  env: Map<string, string>
): Array<number | null> {
  if (!Array.isArray(expose)) {
    return [];
  }
  return expose.map((spec): number | null => {
    const resolved = interpolate(String(spec), env);
    return resolved === null ? null : toPort(resolved);
  });
}

/** 合并 ports + expose（插值、去重）。 */
function containerPorts(svc: ComposeService, env: Map<string, string>): number[] {
  return dedupePorts([
    ...portsFromList(svc.ports, env),
    ...exposeFromList(svc.expose, env),
  ]);
}

/**
 * 解析 volumes，插值容器路径。容器路径无法解析的条目丢弃并返回标记，
 * 由调用方在 service.notes 记一句（§6.4 宁缺勿错）。
 */
function parseVolumes(
  vols: unknown,
  env: Map<string, string>
): { volumes: VolumeIntent[]; dropped: number } {
  if (!Array.isArray(vols)) {
    return { volumes: [], dropped: 0 };
  }
  const out: VolumeIntent[] = [];
  let dropped = 0;
  for (const v of vols) {
    if (v && typeof v === "object") {
      const rawTarget = (v as { target?: unknown }).target;
      const type = (v as { type?: unknown }).type;
      const target = interpolate(String(rawTarget ?? ""), env);
      if (target === null || !target) {
        dropped++;
        continue;
      }
      out.push({ path: target, kind: type === "bind" ? "bind" : "named" });
      continue;
    }
    const resolved = interpolate(String(v), env);
    if (resolved === null) {
      dropped++;
      continue;
    }
    const segs = resolved.split(":");
    if (segs.length === 1) {
      if (segs[0]) {
        out.push({ path: segs[0], kind: "anonymous" });
      }
      continue;
    }
    const source = segs[0];
    const target = segs[1];
    if (!target) {
      dropped++;
      continue;
    }
    const kind: VolumeKind =
      source.startsWith(".") || source.startsWith("/") ? "bind" : "named";
    out.push({ path: target, kind });
  }
  return { volumes: out, dropped };
}

/** build 字段 → 子目录上下文（相对仓库根） */
function buildContextSubdir(composeDir: string, build: unknown): string | null {
  if (typeof build === "string") {
    return normalizeRelPath(composeDir, build);
  }
  if (build && typeof build === "object") {
    const ctx = (build as { context?: unknown }).context;
    if (typeof ctx === "string" && ctx) {
      return normalizeRelPath(composeDir, ctx);
    }
    // build 是对象但没 context → 默认当前目录
    return composeDir;
  }
  return null;
}

function startHintOf(command: unknown): string | undefined {
  if (typeof command === "string" && command.trim()) {
    return command.trim();
  }
  if (Array.isArray(command)) {
    return command.map(String).join(" ");
  }
  return undefined;
}

function deployKindOf(
  hasBuild: boolean,
  image: string | null
): ServiceProfile["deployKind"] {
  if (hasBuild) {
    return "source";
  }
  return image ? "image" : "unknown";
}

/**
 * 解析 compose 文件内容。
 * @param content compose YAML 文本
 * @param composeDir 该 compose 文件所在目录（相对仓库根，根为 ""）
 * @param opts.env  同目录 .env / .env.example 合并表（用于 ${VAR} 插值）
 */
export function parseCompose(
  content: string,
  composeDir = "",
  opts: ParseComposeOptions = {}
): ComposeParseResult {
  const env = opts.env ?? new Map<string, string>();
  let doc: unknown;
  try {
    doc = parseYaml(content);
  } catch {
    return { services: [], optionalServices: [], activeProfiles: [] };
  }
  const services = (doc as { services?: unknown })?.services;
  if (!services || typeof services !== "object") {
    return { services: [], optionalServices: [], activeProfiles: [] };
  }

  const entries = Object.entries(services as Record<string, ComposeService>);

  // COMPOSE_PROFILES 决定哪些 profile 默认激活（§Fix 5）。
  const activeProfiles = resolveActiveProfiles(env);
  const activeProfileSet = new Set(activeProfiles);

  // 某服务是否激活：无 profiles → 激活；有 profiles 且与激活集有交集 → 激活；否则可选。
  const isServiceActive = (svc: ComposeService): boolean => {
    const profiles = profilesOf(svc);
    return (
      profiles.length === 0 || profiles.some((p) => activeProfileSet.has(p))
    );
  };

  // 第一遍：分激活 / 可选（profile 门控 + COMPOSE_PROFILES）。激活服务名用于 depends_on 裁剪。
  const activeNames = new Set<string>();
  for (const [name, rawSvc] of entries) {
    if (isServiceActive(rawSvc || {})) {
      activeNames.add(name);
    }
  }

  const result: ServiceProfile[] = [];
  const optionalServices: OptionalServiceSummary[] = [];

  for (const [name, rawSvc] of entries) {
    const svc = rawSvc || {};
    const image =
      typeof svc.image === "string" && svc.image ? svc.image : null;
    const profiles = profilesOf(svc);
    const ports = containerPorts(svc, env);
    const allDeps = dependsKeys(svc.depends_on);

    if (!activeNames.has(name)) {
      // profile 门控且未被 COMPOSE_PROFILES 激活 → 紧凑摘要，
      // 不进激活 services[]，不算 confidence/readiness
      const subdir = buildContextSubdir(composeDir, svc.build);
      optionalServices.push({
        name,
        image,
        deployKind: deployKindOf(subdir !== null, image),
        profiles,
        ports,
        dependsOn: allDeps,
      });
      continue;
    }

    const subdir = buildContextSubdir(composeDir, svc.build);
    const hasBuild = subdir !== null;
    const { volumes, dropped } = parseVolumes(svc.volumes, env);

    // depends_on 裁剪：只保留指向激活服务的边（§Fix 4）
    const activeDeps = allDeps.filter((d) => activeNames.has(d));
    const inactiveDeps = allDeps.filter((d) => !activeNames.has(d));

    const notes: string[] = [];
    if (inactiveDeps.length > 0) {
      notes.push(
        `可选依赖（profile 门控，未激活）: ${inactiveDeps.join(", ")}`
      );
    }
    if (dropped > 0) {
      notes.push(
        `${dropped} 条数据卷因容器路径无法解析（未提供变量默认值）已丢弃`
      );
    }

    result.push({
      name,
      subdir: hasBuild ? subdir! : "",
      deployKind: deployKindOf(hasBuild, image),
      image,
      // 被 COMPOSE_PROFILES 激活的服务保留其 profiles，供追溯（§Fix 5）
      ...(profiles.length > 0 ? { profiles } : {}),
      dockerfile: hasBuild,
      buildSignal: "docker-compose",
      startHint: startHintOf(svc.command),
      ports,
      envKeys: envKeys(svc.environment),
      dependsOn: activeDeps,
      volumes,
      runtimeDeps: [],
      notes,
    });
  }
  return { services: result, optionalServices, activeProfiles };
}
