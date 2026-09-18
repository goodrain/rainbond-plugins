/**
 * Dockerfile → 端口 / 启动命令富化片段。
 * 最高可信度证据（EXPOSE / CMD / ENTRYPOINT 是显式声明），优先于语言默认。
 */
import type { ManifestInsight } from "./insight.js";
import { dedupePorts, toPort } from "./insight.js";

function parseExposePorts(content: string): number[] {
  const ports: Array<number | null> = [];
  const re = /^\s*EXPOSE\s+(.+)$/gim;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    for (const tok of m[1].trim().split(/\s+/)) {
      ports.push(toPort(tok));
    }
  }
  return dedupePorts(ports);
}

/** 取最后一条 CMD 或 ENTRYPOINT 作为启动线索 */
function parseStartHint(content: string): string | undefined {
  const re = /^\s*(CMD|ENTRYPOINT)\s+(.+)$/gim;
  let last: string | undefined;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    const raw = m[2].trim();
    try {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        last = arr.map(String).join(" ");
        continue;
      }
    } catch {
      // shell 形式，原样保留
    }
    last = raw;
  }
  return last;
}

export function parseDockerfile(content: string): ManifestInsight {
  return {
    buildSignal: "Dockerfile",
    ports: parseExposePorts(content),
    startHint: parseStartHint(content),
    notes: [],
  };
}
