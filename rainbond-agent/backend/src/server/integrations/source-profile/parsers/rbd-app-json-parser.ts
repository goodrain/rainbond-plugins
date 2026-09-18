/**
 * rainbond.app.json → 部署级 ServiceProfile[]（最高优先级拓扑真相）。
 * 用户自带这份 = 已写明拓扑（components/role/port/env/depends_on/code_from）。
 */
import type { ServiceProfile, VolumeIntent } from "../types.js";
import { dedupePorts, toPort } from "./insight.js";

interface RbdComponent {
  name?: unknown;
  role?: unknown;
  image?: unknown;
  code_from?: unknown;
  git_url?: unknown;
  port?: unknown;
  ports?: unknown;
  env?: unknown;
  connection_envs?: unknown;
  depends_on?: unknown;
  volume_path?: unknown;
}

function keysOf(obj: unknown): string[] {
  return obj && typeof obj === "object" && !Array.isArray(obj)
    ? Object.keys(obj as Record<string, unknown>)
    : [];
}

/** git_url 里的 ?dir= / &dir= 子目录参数 */
function subdirFromGitUrl(gitUrl: unknown): string {
  if (typeof gitUrl !== "string") {
    return "";
  }
  const m = gitUrl.match(/[?&]dir=([^&]+)/);
  return m ? decodeURIComponent(m[1]).replace(/^\/+|\/+$/g, "") : "";
}

export function parseRainbondAppJson(content: string): ServiceProfile[] {
  let doc: unknown;
  try {
    doc = JSON.parse(content);
  } catch {
    return [];
  }
  const components = (doc as { components?: unknown })?.components;
  if (!Array.isArray(components)) {
    return [];
  }

  const result: ServiceProfile[] = [];
  for (const raw of components as RbdComponent[]) {
    const comp = raw || {};
    if (typeof comp.name !== "string" || !comp.name) {
      continue;
    }
    const image =
      typeof comp.image === "string" && comp.image ? comp.image : null;
    const hasGitUrl = typeof comp.git_url === "string" && comp.git_url.trim() !== "";
    const isSource = comp.code_from === "git" || hasGitUrl;

    const ports = dedupePorts(
      Array.isArray(comp.ports)
        ? comp.ports.map(toPort)
        : [toPort(comp.port)]
    );

    const volumes: VolumeIntent[] =
      typeof comp.volume_path === "string" && comp.volume_path
        ? [{ path: comp.volume_path, kind: "named" }]
        : [];

    result.push({
      name: comp.name,
      subdir: subdirFromGitUrl(comp.git_url),
      deployKind: isSource ? "source" : image ? "image" : "unknown",
      image,
      dockerfile: false,
      buildSignal: "rainbond.app.json",
      ports,
      envKeys: [...keysOf(comp.env), ...keysOf(comp.connection_envs)],
      dependsOn: Array.isArray(comp.depends_on)
        ? comp.depends_on.map(String).filter(Boolean)
        : [],
      volumes,
      runtimeDeps: [],
      notes:
        isSource && !hasGitUrl
          ? ["rainbond.app.json source component missing git_url; source location is unknown."]
          : [],
    });
  }
  return result;
}
