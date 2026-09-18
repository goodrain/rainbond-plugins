import { fileURLToPath } from "node:url";
import { loadServerEnv } from "./config/load-server-env.js";
import { configureHttpProxy } from "./config/http-proxy.js";
import {
  createServerConfig,
  type CopilotStoreMode,
} from "./config/server-config.js";
import { createCopilotApiServer } from "./http.js";
import { Migrator } from "./db/migrator.js";
import {
  getCurrentSkillSource,
  initializeSkillRegistry,
} from "./skills/skill-registry.js";
import { registerGlobalErrorHandlers } from "./runtime/global-error-handlers.js";
import {
  isGitAvailable,
  sweepOrphanTempDirs,
} from "./integrations/source-profile/manifest-fetcher.js";

function isWorkflowDebugEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.COPILOT_DEBUG_WORKFLOW || env.RAINBOND_DEBUG_WORKFLOW || "";
  return /^(1|true|yes|on)$/i.test(raw.trim());
}

/**
 * Apply pending MySQL migrations before serving traffic.
 *
 * Without this a fresh `mysql`/`file+mysql` deployment boots against an
 * empty schema and every request fails with ER_NO_SUCH_TABLE — so an
 * app-store install of this plugin would not work out of the box. The
 * Migrator holds a `GET_LOCK` advisory lock, so concurrent pods racing
 * the same migration are safe. A failure here is fatal on purpose: the
 * process must not serve requests against a half-initialized schema.
 *
 * Transient-error retry: on a fresh Rainbond app-store install the mysql
 * container's Pod IP is routable before mysqld is listening on 3306, so
 * the first connection attempts return ECONNREFUSED. A short in-process
 * retry covers the normal mysqld cold-start window (~15-25s) so a first
 * deploy doesn't have to ride a K8s CrashLoopBackOff cycle before the
 * api Pod becomes healthy. We only retry network-layer errors.
 *
 * Why the budget is short (25s, not minutes):
 *  - Rainbond injects mysql's Pod IP into COPILOT_MYSQL_HOST at deploy
 *    time; when the mysql Pod is restarted/rescheduled the IP changes
 *    but our env stays frozen, so longer retry is useless — only a Pod
 *    restart re-runs Rainbond's env injection.
 *  - K8s liveness probe on port 8787 fails ~30-50s into bootstrap
 *    because we don't listen until migrate succeeds, so a long retry
 *    budget gets pre-empted by SIGTERM anyway.
 *  - Fail-fast on stale-IP / misconfig cases lets K8s restart us
 *    sooner and pick up the new mysql IP.
 */
const TRANSIENT_DB_CONNECT_ERROR_CODES = new Set([
  "ECONNREFUSED",
  "ENOTFOUND",
  "ETIMEDOUT",
  "EAI_AGAIN",
  "ECONNRESET",
]);

export function isTransientDbConnectError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = (err as { code?: unknown }).code;
  return typeof code === "string" && TRANSIENT_DB_CONNECT_ERROR_CODES.has(code);
}

async function runPendingMigrations(storeMode: CopilotStoreMode): Promise<void> {
  if (storeMode !== "mysql" && storeMode !== "file+mysql") {
    return;
  }
  const budgetMs = 25_000;
  const intervalMs = 5_000;
  const deadline = Date.now() + budgetMs;
  let attempt = 0;
  while (true) {
    attempt += 1;
    try {
      const result = await new Migrator().up();
      console.log(
        `[db-migrate] applied now: [${result.appliedNow.join(", ")}], ` +
          `already applied: [${result.alreadyApplied.join(", ")}]`
      );
      return;
    } catch (err) {
      if (!isTransientDbConnectError(err) || Date.now() >= deadline) {
        throw err;
      }
      const code = (err as { code?: string }).code;
      const remainingS = Math.max(0, Math.floor((deadline - Date.now()) / 1000));
      console.log(
        `[db-migrate] attempt ${attempt} failed (${code}); ` +
          `retrying in ${intervalMs / 1000}s (remaining budget ~${remainingS}s)`
      );
      await new Promise((r) => setTimeout(r, intervalMs));
    }
  }
}

async function bootstrap(): Promise<void> {
  // Install last-resort handlers before anything else so a stray background
  // rejection (e.g. a best-effort DB write after a mysql blip) logs and is
  // contained instead of crashing the whole server. Registered only on the
  // real entry path — tests build the server via createCopilotApiServer and
  // must keep Node's default throw-on-unhandled behavior.
  registerGlobalErrorHandlers();
  loadServerEnv();
  configureHttpProxy();
  if (isWorkflowDebugEnabled()) {
    console.log("[workflow-debug] runtime logging enabled");
  }

  const skillStartedAt = Date.now();
  await initializeSkillRegistry();
  const skillSource = getCurrentSkillSource();
  console.log(
    `[skills] loaded sha=${skillSource.sha} channel=${skillSource.channel} ` +
      `source=${skillSource.source} root=${skillSource.rootDir} ` +
      `(took ${Date.now() - skillStartedAt}ms)`
  );

  const config = createServerConfig();
  await runPendingMigrations(config.storeMode);

  // Best-effort, non-blocking: sweep orphaned source-fetch temp dirs left by
  // a prior crash, and probe git for the read-only project-source tool.
  void sweepOrphanTempDirs()
    .then((removed) => {
      if (removed > 0) {
        console.log(`[source-profile] swept ${removed} orphan temp dir(s)`);
      }
    })
    .catch(() => {});
  void isGitAvailable().then((ok) => {
    if (!ok) {
      console.warn(
        "[source-profile] git binary not found — rainbond_get_project_source_profile will return ok:false"
      );
    }
  });

  const server = createCopilotApiServer({
    config,
    enableFeishuClientLifecycle: true,
  });
  server.listen(config.port, config.host, () => {
    console.log(
      `rainbond-copilot api server listening on http://${config.host}:${config.port}`
    );
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  bootstrap().catch((error) => {
    console.error("[bootstrap] fatal error:", error);
    process.exitCode = 1;
  });
}

export { createCopilotApiServer } from "./http.js";
export { createServerConfig } from "./config/server-config.js";
export {
  getCurrentSkillSource,
  initializeSkillRegistry,
} from "./skills/skill-registry.js";
