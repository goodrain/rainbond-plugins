// @vitest-environment node
/**
 * Shared MySQL test helpers. Tests should call `setupMysqlTestDb()` in
 * beforeAll and `teardownMysqlTestDb()` in afterAll. Per-test isolation
 * uses `cleanTestRows()` which deletes everything keyed by tenant_id
 * starting with `test_` (matching the store tests' tenant prefix).
 *
 * Skipped automatically by callers when TEST_MYSQL_HOST is not set.
 */

import { createConnection } from "mysql2/promise";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Migrator } from "../../../src/server/db/migrator";
import {
  createMysqlClient,
  type MysqlClient,
  type MysqlConnectionConfig,
} from "../../../src/server/db/mysql-client";

export const HOST = process.env.TEST_MYSQL_HOST;
export const PORT = process.env.TEST_MYSQL_PORT
  ? Number.parseInt(process.env.TEST_MYSQL_PORT, 10)
  : 3306;
export const USER = process.env.TEST_MYSQL_USER ?? "root";
export const PASSWORD = process.env.TEST_MYSQL_PASSWORD ?? "";
export const DATABASE = process.env.TEST_MYSQL_DATABASE ?? "copilot_test";

export const HAS_MYSQL = Boolean(HOST);

export function buildTestConfig(): MysqlConnectionConfig {
  if (!HOST) throw new Error("TEST_MYSQL_HOST not set");
  return {
    host: HOST,
    port: PORT,
    user: USER,
    password: PASSWORD,
    database: DATABASE,
    poolSize: 4,
    queryTimeoutMs: 5_000,
  };
}

function migrationsDir(): string {
  // tests/server/db/.. → repo root → migrations/
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, "..", "..", "..", "migrations");
}

// Retry wrapper: cloud MySQL endpoints occasionally reset the first handshake
// per fresh worker (connection-pool / NAT churn), surfacing as
// PROTOCOL_CONNECTION_LOST. Subsequent attempts within ~seconds succeed. Per-
// file beforeAll runs once, so a 1-3% per-attempt failure compounded across 7
// test files becomes near-certain failure without retry. Does NOT mask
// real connection refusals — only retries the specific transient error.
async function withConnectRetry<T>(
  what: string,
  attempts: number,
  fn: () => Promise<T>
): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err: any) {
      lastErr = err;
      const transient =
        err?.code === "PROTOCOL_CONNECTION_LOST" ||
        err?.code === "ECONNRESET" ||
        err?.fatal === true;
      if (!transient || i === attempts - 1) throw err;
      await new Promise((r) => setTimeout(r, 500 * (i + 1)));
    }
  }
  throw lastErr;
}

export async function setupMysqlTestDb(): Promise<void> {
  if (!HOST) return;
  await withConnectRetry("setupMysqlTestDb DROP/CREATE", 3, async () => {
    const conn = await createConnection({
      host: HOST,
      port: PORT,
      user: USER,
      password: PASSWORD,
      multipleStatements: true,
    });
    try {
      await conn.query(`DROP DATABASE IF EXISTS \`${DATABASE}\``);
      await conn.query(
        `CREATE DATABASE \`${DATABASE}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
      );
    } finally {
      await conn.end();
    }
  });
  await withConnectRetry("setupMysqlTestDb migrator.up", 3, async () => {
    const migrator = new Migrator({
      migrationsDir: migrationsDir(),
      config: buildTestConfig(),
      log: () => {},
    });
    await migrator.up();
  });
}

export async function teardownMysqlTestDb(): Promise<void> {
  if (!HOST) return;
  await withConnectRetry("teardownMysqlTestDb DROP", 3, async () => {
    const conn = await createConnection({
      host: HOST,
      port: PORT,
      user: USER,
      password: PASSWORD,
    });
    try {
      await conn.query(`DROP DATABASE IF EXISTS \`${DATABASE}\``);
    } finally {
      await conn.end();
    }
  });
}

export async function cleanTestRows(client: MysqlClient): Promise<void> {
  // Wipe all tables in the test database between tests. Faster and simpler
  // than per-tenant filtering since the DB is dedicated to this run.
  const tables = [
    "copilot_feishu_outbox",
    "copilot_feishu_conversation",
    "copilot_feishu_inbound_event",
    "copilot_feishu_user_binding",
    "copilot_feishu_binding_code",
    "copilot_scheduled_task_run_event",
    "copilot_scheduled_task_run",
    "copilot_scheduled_task",
    "copilot_event",
    "copilot_run_event_seq",
    "copilot_approval",
    "copilot_run",
    "copilot_session",
  ];
  for (const t of tables) {
    await client.db.deleteFrom(t as never).execute();
  }
}

export function createTestMysqlClient(): MysqlClient {
  return createMysqlClient(buildTestConfig());
}
