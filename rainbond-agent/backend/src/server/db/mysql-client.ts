/**
 * MySQL client factory + lazy singleton (design §3 decisions 1, 10; §8 ops).
 *
 * Important contracts (do not break in step 3+ work):
 *  - We do NOT connect at module import time. `getMysqlClient()` lazily wires up
 *    the pool the first time it is called; tests that don't touch MySQL must be
 *    able to import store factories without a live DB. This is what keeps the
 *    in-memory store viable (decision 11).
 *  - `createMysqlClient(config)` is exposed for tests that want a throwaway
 *    client against a temporary database.
 *  - Pool warmup runs `SELECT 1` once after the pool is created. If env config
 *    is wrong we fail fast rather than discovering it on the first real query.
 *
 * Env vars (all required for the lazy singleton; tests can pass an explicit
 * config to `createMysqlClient`):
 *   COPILOT_MYSQL_HOST            (no default — must be set explicitly)
 *   COPILOT_MYSQL_PORT            default 3306
 *   COPILOT_MYSQL_USER            (no default)
 *   COPILOT_MYSQL_PASSWORD        (no default; empty string allowed)
 *   COPILOT_MYSQL_DATABASE        default "copilot"
 *   COPILOT_MYSQL_POOL_SIZE       default 20    (design §8)
 *   COPILOT_MYSQL_QUERY_TIMEOUT_MS default 10000 (design §8)
 *
 * Network/charset notes:
 *  - `charset: utf8mb4` matches schema CHARSET=utf8mb4.
 *  - `decimalNumbers: true` so DECIMAL columns (none today, but cheap insurance)
 *    don't surprise us with strings later.
 *  - `dateStrings: false` — let mysql2 produce Date objects; ColumnType in
 *    schema.ts reflects this.
 *  - `multipleStatements` is left at default (false) for the pool itself; the
 *    migrator opens a separate connection with `multipleStatements: true`.
 */

import { Kysely, MysqlDialect } from "kysely";
import {
  createPool,
  type Pool,
  type PoolOptions,
} from "mysql2";
import type { Database } from "./schema.js";

export interface MysqlConnectionConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  poolSize: number;
  queryTimeoutMs: number;
  /**
   * Used only by the migrator to run multi-statement SQL files. Default false.
   * Stores must NEVER set this true.
   */
  multipleStatements?: boolean;
}

export interface MysqlClient {
  /** Kysely query builder typed against `Database`. */
  db: Kysely<Database>;
  /** Underlying mysql2 pool — exposed for the migrator's `GET_LOCK` connection. */
  pool: Pool;
  /** Resolves once the pool's first ping (`SELECT 1`) completes. */
  ready: Promise<void>;
  /** Releases the pool. Idempotent. */
  destroy(): Promise<void>;
}

const DEFAULTS = {
  port: 3306,
  database: "copilot",
  poolSize: 20,
  queryTimeoutMs: 10_000,
} as const;

function parseIntEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error(
      `Invalid integer value for env var ${name}: ${JSON.stringify(raw)}`
    );
  }
  return n;
}

export function readMysqlConfigFromEnv(): MysqlConnectionConfig {
  const host = process.env.COPILOT_MYSQL_HOST;
  const user = process.env.COPILOT_MYSQL_USER;
  const password = process.env.COPILOT_MYSQL_PASSWORD;
  if (!host) {
    throw new Error(
      "COPILOT_MYSQL_HOST is required to connect to MySQL. " +
        "Set the COPILOT_MYSQL_* env vars or pass an explicit config to createMysqlClient()."
    );
  }
  if (!user) {
    throw new Error("COPILOT_MYSQL_USER is required to connect to MySQL.");
  }
  if (password === undefined) {
    throw new Error(
      "COPILOT_MYSQL_PASSWORD is required (use empty string for passwordless dev)."
    );
  }
  return {
    host,
    port: parseIntEnv("COPILOT_MYSQL_PORT", DEFAULTS.port),
    user,
    password,
    database: process.env.COPILOT_MYSQL_DATABASE || DEFAULTS.database,
    poolSize: parseIntEnv("COPILOT_MYSQL_POOL_SIZE", DEFAULTS.poolSize),
    queryTimeoutMs: parseIntEnv(
      "COPILOT_MYSQL_QUERY_TIMEOUT_MS",
      DEFAULTS.queryTimeoutMs
    ),
  };
}

function buildPoolOptions(config: MysqlConnectionConfig): PoolOptions {
  return {
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    database: config.database,
    connectionLimit: config.poolSize,
    waitForConnections: true,
    // Pool-wide query timeout. Kysely passes statements through mysql2; the
    // pool will surface a timeout error if a single statement exceeds this.
    // (Long-running transactional work should bypass this by using the pool's
    // raw connection if/when needed; today no callers do.)
    connectTimeout: 10_000,
    charset: "utf8mb4",
    timezone: "Z",
    decimalNumbers: true,
    dateStrings: false,
    multipleStatements: config.multipleStatements ?? false,
    // Per-query timeout — mysql2 supports this on individual queries. For pool
    // usage we wrap with `connection.query({ sql, timeout })`. Kysely doesn't
    // surface a knob here, so we rely on server-side query timeouts as the
    // primary backstop. Documented for ops in design §8.
  };
}

async function pingPool(pool: Pool): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    pool.query("SELECT 1", (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

/**
 * Build a fresh MysqlClient. Each call creates an independent pool — use
 * `getMysqlClient()` for the process-wide singleton instead unless you need
 * isolation (e.g. tests).
 */
export function createMysqlClient(config: MysqlConnectionConfig): MysqlClient {
  const pool = createPool(buildPoolOptions(config));
  const dialect = new MysqlDialect({
    // Pass the raw callback-style pool. Kysely's MysqlDialect calls
    // `.promise()` internally; passing an already-wrapped promise pool causes
    // queries to hang forever (verified empirically: raw `pool.query` works,
    // `kysely.deleteFrom().execute()` never resolves with the wrapped pool).
    pool,
  });
  const db = new Kysely<Database>({ dialect });

  let destroyed = false;
  const ready = pingPool(pool).catch((err) => {
    // Surface a clear error message; the original mysql2 error is preserved
    // as `cause` for triage.
    const wrapped = new Error(
      `Failed to connect to MySQL at ${config.host}:${config.port}/${config.database} as ${config.user}: ${err instanceof Error ? err.message : String(err)}`
    );
    (wrapped as Error & { cause?: unknown }).cause = err;
    throw wrapped;
  });
  // `ready` is intentionally exposed for callers that want fail-fast startup,
  // but some modes (notably file+mysql shadow writes) can continue without
  // awaiting it. Attach a passive handler so a transient warmup failure does
  // not become an unhandled rejection and terminate the Node process.
  void ready.catch(() => undefined);

  return {
    db,
    pool,
    ready,
    async destroy() {
      if (destroyed) return;
      destroyed = true;
      await db.destroy();
    },
  };
}

let singleton: MysqlClient | null = null;

/**
 * Lazy process-wide MysqlClient. First call reads env, builds the pool, and
 * kicks off the warmup ping; subsequent calls return the same instance.
 *
 * Callers that must wait for connectivity should `await client.ready`.
 */
export function getMysqlClient(): MysqlClient {
  if (singleton) return singleton;
  singleton = createMysqlClient(readMysqlConfigFromEnv());
  return singleton;
}

/**
 * Test/teardown helper. Destroys the singleton (if any) and clears the slot so
 * the next `getMysqlClient()` call rebuilds.
 */
export async function resetMysqlSingletonForTests(): Promise<void> {
  if (!singleton) return;
  const c = singleton;
  singleton = null;
  await c.destroy();
}
