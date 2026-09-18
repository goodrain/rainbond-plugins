/** package.json → 语言/框架/启动命令富化片段。 */
import type { ManifestInsight } from "./insight.js";

const FRAMEWORK_DEPS: Array<[string, string]> = [
  ["next", "next"],
  ["nuxt", "nuxt"],
  ["@nestjs/core", "nestjs"],
  ["vite", "vite"],
  ["@angular/core", "angular"],
  ["vue", "vue"],
  ["react", "react"],
  ["express", "express"],
  ["koa", "koa"],
  ["fastify", "fastify"],
];

function detectFramework(deps: Record<string, unknown>): string | undefined {
  for (const [pkg, label] of FRAMEWORK_DEPS) {
    if (deps[pkg]) {
      return label;
    }
  }
  return undefined;
}

export function parsePackageJson(content: string): ManifestInsight {
  let pkg: Record<string, unknown>;
  try {
    pkg = JSON.parse(content) as Record<string, unknown>;
  } catch {
    return { language: "node", buildSignal: "package.json" };
  }

  const scripts = (pkg.scripts as Record<string, string>) || {};
  const deps = {
    ...((pkg.dependencies as Record<string, unknown>) || {}),
    ...((pkg.devDependencies as Record<string, unknown>) || {}),
  };
  const engines = (pkg.engines as Record<string, string>) || {};

  const startHint = scripts.start || scripts.dev || scripts.serve || undefined;

  return {
    language: "node",
    languageVersion: typeof engines.node === "string" ? engines.node : undefined,
    framework: detectFramework(deps),
    buildSignal: "package.json",
    startHint,
    notes: [],
  };
}
