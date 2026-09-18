/** requirements.txt / pyproject.toml → 语言/框架/运行时依赖富化片段。 */
import type { ManifestInsight } from "./insight.js";

const FRAMEWORK_HINTS: Array<[RegExp, string]> = [
  [/(^|[^a-z])django([^a-z]|$)/i, "django"],
  [/(^|[^a-z])fastapi([^a-z]|$)/i, "fastapi"],
  [/(^|[^a-z])flask([^a-z]|$)/i, "flask"],
  [/(^|[^a-z])tornado([^a-z]|$)/i, "tornado"],
];

/** 依赖名 → 推测的运行时外部依赖 */
const RUNTIME_DEP_HINTS: Array<[RegExp, string]> = [
  [/psycopg2|asyncpg/i, "postgres(推测自 psycopg2/asyncpg)"],
  [/mysqlclient|pymysql/i, "mysql(推测自 mysqlclient/pymysql)"],
  [/redis/i, "redis(推测自 redis)"],
  [/pymongo/i, "mongodb(推测自 pymongo)"],
];

export function parsePythonRequirements(
  content: string,
  buildSignal = "requirements.txt"
): ManifestInsight {
  let framework: string | undefined;
  for (const [re, label] of FRAMEWORK_HINTS) {
    if (re.test(content)) {
      framework = label;
      break;
    }
  }

  const runtimeDeps: string[] = [];
  for (const [re, label] of RUNTIME_DEP_HINTS) {
    if (re.test(content) && !runtimeDeps.includes(label)) {
      runtimeDeps.push(label);
    }
  }

  return {
    language: "python",
    framework,
    buildSignal,
    runtimeDeps,
    notes: [],
  };
}
