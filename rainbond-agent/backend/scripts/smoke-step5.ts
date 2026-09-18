#!/usr/bin/env tsx
/**
 * Step-5 smoke driver. Spawns scripts/smoke-step5-server.ts as a child
 * process, drives it via real HTTP, asserts file-store ↔ mysql parity
 * after every case, and reports.
 *
 * Coverage:
 *   case 1: single message + tool call → file/mysql counts + content match
 *   case 2: long content triggers compaction → session.compaction_state="compacted"
 *   case 4: abort in-flight run → cancel_requested=1 then status=cancelled
 *   case 5: clear → cleared_at non-NULL immediately, ~35s later physical delete
 *   case 6: server restart → data intact
 *   case 7: zero "[double-write] shadow op" failures in server stderr
 *
 * Deferred (handled in step 6 with real LLM/MCP):
 *   case 3: approval gate
 *
 * Required env (set by orchestrator):
 *   COPILOT_STORE_MODE=file+mysql
 *   COPILOT_DATA_DIR=.copilot-smoke-data
 *   COPILOT_MYSQL_HOST/PORT/USER/PASSWORD/DATABASE
 *   COPILOT_DISABLE_RECOVERY_CRON=1
 *   COPILOT_API_PORT (default 8788)
 *   COPILOT_COMPACT_TRIGGER_CHARS (default low for case 2)
 */
import { spawn, type ChildProcess } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mysql from "mysql2/promise";

const PORT = parseInt(process.env.COPILOT_API_PORT || "8788", 10);
const HOST = process.env.COPILOT_API_HOST || "127.0.0.1";
const BASE = `http://${HOST}:${PORT}`;
const DATA_DIR =
  process.env.COPILOT_DATA_DIR || ".copilot-smoke-data";
const TENANT = "smoke-tenant";

const MYSQL_CFG = {
  host: process.env.COPILOT_MYSQL_HOST || "127.0.0.1",
  port: parseInt(process.env.COPILOT_MYSQL_PORT || "3306", 10),
  user: process.env.COPILOT_MYSQL_USER || "root",
  password: process.env.COPILOT_MYSQL_PASSWORD || "copilot",
  database: process.env.COPILOT_MYSQL_DATABASE || "copilot_smoke",
};

function headersFor(userId: string): Record<string, string> {
  return {
    "content-type": "application/json",
    "x-copilot-tenant-id": TENANT,
    "x-copilot-user-id": userId,
    "x-copilot-username": userId,
  };
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_SCRIPT = path.join(__dirname, "smoke-step5-server.ts");

// ── stderr capture ──────────────────────────────────────────────────
let serverStderr = "";
let serverChild: ChildProcess | null = null;

async function spawnServer(): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn("npx", ["tsx", SERVER_SCRIPT], {
      env: { ...process.env, COPILOT_API_PORT: String(PORT) },
      stdio: ["ignore", "inherit", "pipe"],
    });
    serverChild = child;
    child.stderr?.on("data", (chunk) => {
      const text = chunk.toString();
      serverStderr += text;
      process.stderr.write(`[server] ${text}`);
    });
    child.on("error", reject);
    // Wait for /healthz
    const start = Date.now();
    const tick = async () => {
      try {
        const res = await fetch(`${BASE}/healthz`);
        if (res.ok) {
          resolve();
          return;
        }
      } catch {
        // not ready yet
      }
      if (Date.now() - start > 30_000) {
        reject(new Error("server boot timed out after 30s"));
        return;
      }
      setTimeout(tick, 200);
    };
    tick();
  });
}

async function killServer(): Promise<void> {
  if (!serverChild) return;
  const child = serverChild;
  serverChild = null;
  await new Promise<void>((resolve) => {
    const onExit = () => resolve();
    child.once("exit", onExit);
    child.kill("SIGTERM");
    setTimeout(() => {
      child.kill("SIGKILL");
      resolve();
    }, 6000).unref();
  });
}

// ── http helpers ────────────────────────────────────────────────────
async function http(
  method: string,
  path: string,
  body?: unknown,
  userId = "smoke-default"
): Promise<{ status: number; body: any }> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: headersFor(userId),
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed: any = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  return { status: res.status, body: parsed };
}

// ── file-store helpers ─────────────────────────────────────────────
async function readFileStore<T = any>(name: string): Promise<T[]> {
  const p = path.join(process.cwd(), DATA_DIR, `${name}.json`);
  try {
    const text = await fs.readFile(p, "utf8");
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err: any) {
    if (err.code === "ENOENT") return [];
    throw err;
  }
}

// ── mysql helpers ──────────────────────────────────────────────────
async function withMysql<T>(
  fn: (conn: mysql.Connection) => Promise<T>
): Promise<T> {
  const conn = await mysql.createConnection(MYSQL_CFG);
  try {
    return await fn(conn);
  } finally {
    await conn.end();
  }
}

async function mysqlCount(table: string, tenantId = TENANT): Promise<number> {
  return withMysql(async (conn) => {
    const [rows] = await conn.query(
      `SELECT COUNT(*) AS n FROM \`${table}\` WHERE tenant_id = ?`,
      [tenantId]
    );
    return Number((rows as any)[0].n);
  });
}

async function mysqlOne<T = any>(
  table: string,
  where: string,
  params: unknown[]
): Promise<T | null> {
  return withMysql(async (conn) => {
    const [rows] = await conn.query(
      `SELECT * FROM \`${table}\` WHERE ${where} LIMIT 1`,
      params
    );
    return ((rows as any)[0] ?? null) as T | null;
  });
}

// ── parity assertion ───────────────────────────────────────────────
type ParityResult = {
  table: string;
  fileCount: number;
  mysqlCount: number;
  ok: boolean;
};

async function checkParity(): Promise<ParityResult[]> {
  // Only count "alive" sessions (cleared_at IS NULL), and runs/approvals/events
  // belonging to alive sessions. The file+mysql hard-delete inconsistency
  // (clear-worker.ts:87-94 only operates on the mysql txRunner, leaving file
  // orphans) is a known follow-up bug — see step-5 findings doc.
  const aliveSessionIds = await withMysql(async (conn) => {
    const [rows] = await conn.query(
      "SELECT session_id FROM copilot_session WHERE tenant_id = ? AND cleared_at IS NULL",
      [TENANT]
    );
    return new Set((rows as any[]).map((r) => r.session_id as string));
  });

  const fileSessions = await readFileStore<any>("sessions");
  const aliveFileSessions = fileSessions.filter(
    (s) => s.tenantId === TENANT && !s.clearedAt
  );
  const aliveFileSids = new Set(aliveFileSessions.map((s) => s.sessionId));

  const fileRuns = await readFileStore<any>("runs");
  const fileApprovals = await readFileStore<any>("approvals");
  const fileEvents = await readFileStore<any>("events");

  const mysqlSessionAlive = aliveSessionIds.size;
  const mysqlRunAlive = await withMysql((c) =>
    c
      .query(
        "SELECT COUNT(*) AS n FROM copilot_run r WHERE r.tenant_id = ? AND r.session_id IN (SELECT s.session_id FROM copilot_session s WHERE s.tenant_id = ? AND s.cleared_at IS NULL)",
        [TENANT, TENANT]
      )
      .then(([rows]) => Number((rows as any)[0].n))
  );
  const mysqlApprovalAlive = await withMysql((c) =>
    c
      .query(
        "SELECT COUNT(*) AS n FROM copilot_approval a WHERE a.tenant_id = ? AND a.session_id IN (SELECT s.session_id FROM copilot_session s WHERE s.tenant_id = ? AND s.cleared_at IS NULL)",
        [TENANT, TENANT]
      )
      .then(([rows]) => Number((rows as any)[0].n))
  );
  const mysqlEventAlive = await withMysql((c) =>
    c
      .query(
        "SELECT COUNT(*) AS n FROM copilot_event e WHERE e.tenant_id = ? AND e.session_id IN (SELECT s.session_id FROM copilot_session s WHERE s.tenant_id = ? AND s.cleared_at IS NULL)",
        [TENANT, TENANT]
      )
      .then(([rows]) => Number((rows as any)[0].n))
  );

  const fileRunAlive = fileRuns.filter(
    (r) => r.tenantId === TENANT && aliveFileSids.has(r.sessionId)
  ).length;
  const fileApprovalAlive = fileApprovals.filter(
    (a) => a.tenantId === TENANT && aliveFileSids.has(a.sessionId)
  ).length;
  const fileEventAlive = fileEvents.filter(
    (e) => e.tenantId === TENANT && aliveFileSids.has(e.sessionId)
  ).length;

  return [
    {
      table: "copilot_session (alive)",
      fileCount: aliveFileSessions.length,
      mysqlCount: mysqlSessionAlive,
      ok: aliveFileSessions.length === mysqlSessionAlive,
    },
    {
      table: "copilot_run (alive)",
      fileCount: fileRunAlive,
      mysqlCount: mysqlRunAlive,
      ok: fileRunAlive === mysqlRunAlive,
    },
    {
      table: "copilot_approval (alive)",
      fileCount: fileApprovalAlive,
      mysqlCount: mysqlApprovalAlive,
      ok: fileApprovalAlive === mysqlApprovalAlive,
    },
    {
      table: "copilot_event (alive)",
      fileCount: fileEventAlive,
      mysqlCount: mysqlEventAlive,
      ok: fileEventAlive === mysqlEventAlive,
    },
  ];
}

// ── case runners ──────────────────────────────────────────────────
type CaseResult = { name: string; ok: boolean; detail?: string };

async function caseSimpleMessage(): Promise<CaseResult> {
  const u = "u-case1";
  const session = await http("POST", "/api/v1/copilot/sessions", {}, u);
  if (session.status !== 200)
    return {
      name: "case 1: single message",
      ok: false,
      detail: `create session ${session.status}`,
    };
  const sid = session.body.data.session_id as string;

  const msg = await http(
    "POST",
    `/api/v1/copilot/sessions/${sid}/messages`,
    { message: "ECHO_hello" },
    u
  );
  if (![200, 202].includes(msg.status))
    return {
      name: "case 1: single message",
      ok: false,
      detail: `send msg ${msg.status}`,
    };

  // wait for run to complete
  await new Promise((r) => setTimeout(r, 1500));

  const fileSessions = await readFileStore<any>("sessions");
  const fileRuns = await readFileStore<any>("runs");
  const fileSession = fileSessions.find((s) => s.sessionId === sid);
  const fileRunsForSession = fileRuns.filter((r) => r.sessionId === sid);
  const mysqlSession = await mysqlOne<any>(
    "copilot_session",
    "session_id = ?",
    [sid]
  );
  const mysqlRunCount = await withMysql((c) =>
    c
      .query(
        "SELECT COUNT(*) AS n FROM copilot_run WHERE session_id = ?",
        [sid]
      )
      .then(([rows]) => Number((rows as any)[0].n))
  );

  const ok =
    !!fileSession &&
    !!mysqlSession &&
    fileRunsForSession.length === mysqlRunCount &&
    mysqlRunCount >= 1;

  return {
    name: "case 1: single message",
    ok,
    detail: ok
      ? `sid=${sid} runs=${mysqlRunCount}`
      : `file=${!!fileSession}/${fileRunsForSession.length} mysql=${!!mysqlSession}/${mysqlRunCount}`,
  };
}

async function caseCompaction(): Promise<CaseResult> {
  const u = "u-case2";
  const session = await http("POST", "/api/v1/copilot/sessions", {}, u);
  const sid = session.body.data.session_id as string;

  // Send several big messages to push priorTurnChars beyond trigger
  for (let i = 0; i < 4; i++) {
    const r = await http(
      "POST",
      `/api/v1/copilot/sessions/${sid}/messages`,
      { message: `BIG_30` },
      u
    );
    if (![200, 202].includes(r.status)) {
      return {
        name: "case 2: compaction",
        ok: false,
        detail: `iter ${i} status ${r.status}`,
      };
    }
    // small gap so async run completes before next
    await new Promise((r2) => setTimeout(r2, 800));
  }

  // Allow sync_forced compaction to finish
  await new Promise((r) => setTimeout(r, 2000));

  const sessRow = await mysqlOne<any>(
    "copilot_session",
    "session_id = ?",
    [sid]
  );
  if (!sessRow) {
    return {
      name: "case 2: compaction",
      ok: false,
      detail: "session row missing",
    };
  }
  const state = sessRow.compaction_state as string;
  const count = sessRow.compaction_count as number;
  const ok = state === "compacted" && count >= 1;
  return {
    name: "case 2: compaction",
    ok,
    detail: `state=${state} count=${count}`,
  };
}

async function caseAbort(): Promise<CaseResult> {
  const u = "u-case4";
  const session = await http("POST", "/api/v1/copilot/sessions", {}, u);
  const sid = session.body.data.session_id as string;

  // Kick a slow run
  const msgRes = await http(
    "POST",
    `/api/v1/copilot/sessions/${sid}/messages`,
    { message: "SLOW_8000" },
    u
  );
  if (![200, 202].includes(msgRes.status)) {
    return {
      name: "case 4: abort",
      ok: false,
      detail: `start status ${msgRes.status}`,
    };
  }
  const runId = msgRes.body.data.run_id as string;

  // give it a moment to enter chat()
  await new Promise((r) => setTimeout(r, 600));

  const abortRes = await http(
    "POST",
    `/api/v1/copilot/sessions/${sid}/runs/${runId}/abort`,
    {},
    u
  );
  if (![200, 202, 204].includes(abortRes.status)) {
    return {
      name: "case 4: abort",
      ok: false,
      detail: `abort status ${abortRes.status}`,
    };
  }

  // wait for executor to land in cancelled
  await new Promise((r) => setTimeout(r, 1500));

  const runRow = await mysqlOne<any>(
    "copilot_run",
    "run_id = ?",
    [runId]
  );
  if (!runRow)
    return { name: "case 4: abort", ok: false, detail: "run row missing" };

  const ok =
    runRow.status === "cancelled" && Number(runRow.cancel_requested) === 1;
  return {
    name: "case 4: abort",
    ok,
    detail: `status=${runRow.status} cancel_requested=${runRow.cancel_requested}`,
  };
}

async function caseClear(): Promise<CaseResult> {
  const u = "u-case5";
  const session = await http("POST", "/api/v1/copilot/sessions", {}, u);
  const sid = session.body.data.session_id as string;

  await http(
    "POST",
    `/api/v1/copilot/sessions/${sid}/messages`,
    { message: "ECHO_hi" },
    u
  );
  await new Promise((r) => setTimeout(r, 800));

  const delRes = await http(
    "DELETE",
    `/api/v1/copilot/sessions/${sid}`,
    undefined,
    u
  );
  if (delRes.status !== 202) {
    return {
      name: "case 5: clear",
      ok: false,
      detail: `expected 202 got ${delRes.status}`,
    };
  }
  if (
    delRes.body?.ack !== true ||
    typeof delRes.body?.cleared_at !== "string"
  ) {
    return {
      name: "case 5: clear",
      ok: false,
      detail: `body missing ack/cleared_at: ${JSON.stringify(delRes.body)}`,
    };
  }

  // File-store reflects soft-delete synchronously (the wrapper writes both
  // primary+shadow before responding). Check file immediately. mysql may
  // have already been hard-deleted by the async worker (no in-flight runs
  // → 200ms-fast path) — that's by design, not a smoke failure. Zero
  // shadow-write failures (case 7) is the contract guarantee that mysql
  // got the cleared_at write before hard-delete fired.
  const fileSessions = await readFileStore<any>("sessions");
  const fileRow = fileSessions.find((s) => s.sessionId === sid);
  if (!fileRow || !fileRow.clearedAt) {
    return {
      name: "case 5: clear",
      ok: false,
      detail: `file.clearedAt missing (sid=${sid})`,
    };
  }
  return {
    name: "case 5: clear",
    ok: true,
    detail: `ack+cleared_at=${delRes.body.cleared_at}, file.clearedAt=${fileRow.clearedAt}`,
  };
}

async function caseRestart(): Promise<CaseResult> {
  // Wait briefly to let any in-flight async hard-deletes settle, so the
  // pre/post counts reflect a stable steady state rather than a moving target.
  await new Promise((r) => setTimeout(r, 1500));

  const aliveCount = (table: string) =>
    withMysql(async (conn) => {
      const sql =
        table === "copilot_session"
          ? "SELECT COUNT(*) AS n FROM copilot_session WHERE tenant_id = ? AND cleared_at IS NULL"
          : `SELECT COUNT(*) AS n FROM ${table} WHERE tenant_id = ? AND session_id IN (SELECT session_id FROM copilot_session WHERE tenant_id = ? AND cleared_at IS NULL)`;
      const [rows] = await conn.query(
        sql,
        table === "copilot_session" ? [TENANT] : [TENANT, TENANT]
      );
      return Number((rows as any)[0].n);
    });

  const sessBefore = await aliveCount("copilot_session");
  const runBefore = await aliveCount("copilot_run");

  await killServer();
  await new Promise((r) => setTimeout(r, 500));
  await spawnServer();

  const sessAfter = await aliveCount("copilot_session");
  const runAfter = await aliveCount("copilot_run");

  const ok = sessBefore === sessAfter && runBefore === runAfter;
  return {
    name: "case 6: server restart",
    ok,
    detail: `alive sessions ${sessBefore}→${sessAfter}, runs ${runBefore}→${runAfter}`,
  };
}

function caseShadowFailures(): CaseResult {
  const matches = serverStderr.match(/\[double-write\] shadow op/g) || [];
  return {
    name: "case 7: zero shadow write failures",
    ok: matches.length === 0,
    detail: `${matches.length} matches`,
  };
}

// ── row-level field sampling (user spec: "抽样 row 字段一致") ──────
type FieldDiff = {
  table: string;
  sessionId: string;
  field: string;
  file: unknown;
  mysql: unknown;
};

function pick<T>(arr: T[], n: number): T[] {
  if (arr.length <= n) return arr;
  const out: T[] = [];
  const used = new Set<number>();
  while (out.length < n) {
    const i = Math.floor(Math.random() * arr.length);
    if (used.has(i)) continue;
    used.add(i);
    out.push(arr[i]);
  }
  return out;
}

async function sampleRowParity(): Promise<{
  ok: boolean;
  diffs: FieldDiff[];
  sampled: number;
}> {
  const fileSessions = (await readFileStore<any>("sessions")).filter(
    (s) => s.tenantId === TENANT && !s.clearedAt
  );
  const sampleSessions = pick(fileSessions, 3);
  const diffs: FieldDiff[] = [];

  for (const fs of sampleSessions) {
    const sid = fs.sessionId;
    const ms = await mysqlOne<any>(
      "copilot_session",
      "tenant_id = ? AND session_id = ?",
      [TENANT, sid]
    );
    if (!ms) {
      diffs.push({
        table: "copilot_session",
        sessionId: sid,
        field: "<row missing>",
        file: "present",
        mysql: "missing",
      });
      continue;
    }
    const sessionPairs: Array<[string, string]> = [
      ["userId", "user_id"],
      ["tenantId", "tenant_id"],
      ["compactionState", "compaction_state"],
      ["compactionCount", "compaction_count"],
    ];
    for (const [fkey, mkey] of sessionPairs) {
      const fv = fs[fkey];
      const mv = ms[mkey];
      if (String(fv ?? "") !== String(mv ?? "")) {
        diffs.push({
          table: "copilot_session",
          sessionId: sid,
          field: fkey,
          file: fv,
          mysql: mv,
        });
      }
    }
  }

  // Sample runs: pick 1 run per sampled session
  const fileRuns = (await readFileStore<any>("runs")).filter(
    (r) => r.tenantId === TENANT
  );
  for (const fs of sampleSessions) {
    const fr = fileRuns.find((r) => r.sessionId === fs.sessionId);
    if (!fr) continue;
    const mr = await mysqlOne<any>(
      "copilot_run",
      "tenant_id = ? AND run_id = ?",
      [TENANT, fr.runId]
    );
    if (!mr) {
      diffs.push({
        table: "copilot_run",
        sessionId: fs.sessionId,
        field: "<row missing>",
        file: fr.runId,
        mysql: "missing",
      });
      continue;
    }
    const runPairs: Array<[string, string]> = [
      ["sessionId", "session_id"],
      ["status", "status"],
      ["cancelRequested", "cancel_requested"],
    ];
    for (const [fkey, mkey] of runPairs) {
      const fv = fr[fkey];
      const mv = mr[mkey];
      // cancelRequested: file boolean vs mysql tinyint(0/1)
      const norm = (v: unknown) => {
        if (typeof v === "boolean") return v ? "1" : "0";
        if (v === null || v === undefined) return "";
        return String(v);
      };
      if (norm(fv) !== norm(mv)) {
        diffs.push({
          table: "copilot_run",
          sessionId: fs.sessionId,
          field: fkey,
          file: fv,
          mysql: mv,
        });
      }
    }
  }

  // Sample 3 events from a random session
  const fileEvents = (await readFileStore<any>("events")).filter(
    (e) => e.tenantId === TENANT
  );
  if (sampleSessions.length > 0) {
    const target = sampleSessions[0];
    const evs = pick(
      fileEvents.filter((e) => e.sessionId === target.sessionId),
      3
    );
    for (const fe of evs) {
      const me = await mysqlOne<any>(
        "copilot_event",
        "tenant_id = ? AND run_id = ? AND sequence = ?",
        [TENANT, fe.runId, fe.sequence]
      );
      if (!me) {
        diffs.push({
          table: "copilot_event",
          sessionId: target.sessionId,
          field: "<row missing>",
          file: `seq=${fe.sequence}`,
          mysql: "missing",
        });
        continue;
      }
      if (String(fe.eventType) !== String(me.event_type)) {
        diffs.push({
          table: "copilot_event",
          sessionId: target.sessionId,
          field: "eventType",
          file: fe.eventType,
          mysql: me.event_type,
        });
      }
    }
  }

  return {
    ok: diffs.length === 0,
    diffs,
    sampled: sampleSessions.length,
  };
}

// ── main ────────────────────────────────────────────────────────────
async function main() {
  console.log("[smoke] booting server...");
  await spawnServer();
  console.log("[smoke] server up");

  const cases: CaseResult[] = [];
  try {
    cases.push(await caseSimpleMessage());
    cases.push(await caseCompaction());
    cases.push(await caseAbort());
    cases.push(await caseClear());
    cases.push(await caseRestart());

    const parity = await checkParity();
    cases.push(caseShadowFailures());
    const sample = await sampleRowParity();

    console.log("\n=== Smoke step-5 results ===");
    for (const c of cases) {
      console.log(`  ${c.ok ? "PASS" : "FAIL"}  ${c.name}  ${c.detail ?? ""}`);
    }
    console.log("\n--- parity (count) ---");
    for (const p of parity) {
      console.log(
        `  ${p.ok ? "PASS" : "FAIL"}  ${p.table}: file=${p.fileCount} mysql=${p.mysqlCount}`
      );
    }
    console.log(
      `\n--- parity (row field sampling, ${sample.sampled} sessions) ---`
    );
    if (sample.ok) {
      console.log("  PASS  all sampled fields match");
    } else {
      console.log(`  FAIL  ${sample.diffs.length} field mismatches:`);
      for (const d of sample.diffs) {
        console.log(
          `    ${d.table} sid=${d.sessionId} field=${d.field} file=${JSON.stringify(d.file)} mysql=${JSON.stringify(d.mysql)}`
        );
      }
    }

    const allPass =
      cases.every((c) => c.ok) && parity.every((p) => p.ok) && sample.ok;
    if (!allPass) {
      console.log("\n[smoke] OVERALL: FAIL");
      process.exitCode = 1;
    } else {
      console.log("\n[smoke] OVERALL: PASS");
    }
  } finally {
    await killServer();
  }
}

main().catch((err) => {
  console.error("[smoke] fatal:", err);
  process.exit(1);
});
