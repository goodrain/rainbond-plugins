/**
 * 语言/构建 manifest 解析器的统一产物。
 * 单服务级别的"富化片段"，由 profiler 合并进 ServiceProfile。
 */
export interface ManifestInsight {
  language?: string;
  languageVersion?: string;
  framework?: string;
  buildSignal?: string;
  startHint?: string;
  /** 确定才给；给不出留空（§6.4 未知值纪律） */
  ports?: number[];
  envKeys?: string[];
  runtimeDeps?: string[];
  notes?: string[];
}

/** 端口归一：取容器端口，过滤非法值 */
export function toPort(raw: unknown): number | null {
  const first = String(raw ?? "")
    .split("/")[0]
    .split("-")[0]
    .trim();
  const n = Number.parseInt(first, 10);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : null;
}

export function dedupePorts(ports: Array<number | null>): number[] {
  const out: number[] = [];
  for (const p of ports) {
    if (p !== null && !out.includes(p)) {
      out.push(p);
    }
  }
  return out;
}
