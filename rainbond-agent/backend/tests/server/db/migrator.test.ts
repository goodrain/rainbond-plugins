// @vitest-environment node
/**
 * Migrator integration tests against a real MySQL.
 *
 * Skipped automatically unless TEST_MYSQL_HOST is set. The test suite creates
 * and drops its own database (TEST_MYSQL_DATABASE, default copilot_test) so it
 * never touches the working `copilot` database.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createConnection } from "mysql2/promise";
import { Migrator, loadMigrationFiles } from "../../../src/server/db/migrator";
import type { MysqlConnectionConfig } from "../../../src/server/db/mysql-client";

const HOST = process.env.TEST_MYSQL_HOST;
const PORT = process.env.TEST_MYSQL_PORT
  ? Number.parseInt(process.env.TEST_MYSQL_PORT, 10)
  : 3306;
const USER = process.env.TEST_MYSQL_USER ?? "root";
const PASSWORD = process.env.TEST_MYSQL_PASSWORD ?? "";
const DATABASE = process.env.TEST_MYSQL_DATABASE ?? "copilot_test";

function buildTestConfig(): MysqlConnectionConfig {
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

describe("operation record migrations", () => {
  it("allows multiple operation logs under one run", async () => {
    const createLogSql = await readFile(
      path.resolve(process.cwd(), "migrations/003_operation_records.sql"),
      "utf8"
    );
    const fixRunIndexSql = await readFile(
      path.resolve(process.cwd(), "migrations/004_operation_log_run_index.sql"),
      "utf8"
    );

    expect(createLogSql).not.toMatch(
      /UNIQUE\s+KEY\s+uk_run\s*\(\s*tenant_id\s*,\s*run_id\s*\)/i
    );
    expect(createLogSql).toMatch(
      /KEY\s+idx_run_created\s*\(\s*tenant_id\s*,\s*run_id\s*,\s*created_at\s*\)/i
    );
    expect(fixRunIndexSql).toMatch(/DROP\s+INDEX\s+uk_run/i);
    expect(fixRunIndexSql).toMatch(
      /CREATE\s+INDEX\s+idx_run_created\s+ON\s+copilot_operation_log\s*\(\s*tenant_id\s*,\s*run_id\s*,\s*created_at\s*\)/i
    );
  });

  it("adds RainSkills source, Skill audit fields, and enterprise cursor", async () => {
    const sql = await readFile(
      path.resolve(process.cwd(), "migrations/025_rainskills_operation_audit.sql"), "utf8"
    );
    expect(sql).toMatch(/rainskills_cli/);
    expect(sql).toMatch(/ADD COLUMN root_skill_id VARCHAR\(128\)/i);
    expect(sql).toMatch(/ADD COLUMN external_event_id VARCHAR\(128\)/i);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS copilot_external_audit_cursor/i);
    expect(sql).toMatch(/PRIMARY KEY \(tenant_id, enterprise_id, source\)/i);
  });

  it("corrects only legacy RainSkills CLI timestamps from Asia/Shanghai to UTC", async () => {
    const sql = await readFile(
      path.resolve(process.cwd(), "migrations/026_normalize_rainskills_audit_time.sql"),
      "utf8"
    );

    expect(sql).toMatch(/source\s*=\s*'rainskills_cli'/i);
    expect(sql).toMatch(/DATE_SUB\([^;]+INTERVAL\s+8\s+HOUR\)/is);
    expect(sql).toMatch(/copilot_operation_trace/is);
    expect(sql).toMatch(/INNER\s+JOIN\s+copilot_operation_log/is);
    expect(sql).not.toMatch(/source\s*<>\s*'rainskills_cli'/i);
  });
});

describe("channel scoped session migration", () => {
  it("adds ASCII scope columns and replaces the user singleton key", async () => {
    const sql = await readFile(
      path.resolve(process.cwd(), "migrations/012_channel_scoped_sessions.sql"),
      "utf8"
    );

    expect(sql).toMatch(
      /ADD\s+COLUMN\s+channel\s+VARCHAR\(32\)\s+CHARACTER\s+SET\s+ascii\s+NOT\s+NULL\s+DEFAULT\s+'web'/i
    );
    expect(sql).toMatch(
      /ADD\s+COLUMN\s+conversation_key\s+VARCHAR\(191\)\s+CHARACTER\s+SET\s+ascii\s+NOT\s+NULL\s+DEFAULT\s+'default'/i
    );
    expect(sql).toMatch(/DROP\s+INDEX\s+uk_tenant_user/i);
    expect(sql).toMatch(
      /UNIQUE\s+KEY\s+uk_tenant_user_channel_conversation\s*\(\s*tenant_id\s*,\s*user_id\s*,\s*channel\s*,\s*conversation_key\s*\)/i
    );
  });
});

describe.skipIf(!process.env.TEST_MYSQL_HOST)("Migrator (real MySQL)", () => {
  const tempDirs: string[] = [];

  beforeAll(async () => {
    // Create the test database from scratch.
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

  afterAll(async () => {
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
    await Promise.all(
      tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true }))
    );
  });

  beforeEach(async () => {
    // Wipe everything between tests so each one starts clean.
    const conn = await createConnection({
      host: HOST,
      port: PORT,
      user: USER,
      password: PASSWORD,
      database: DATABASE,
      multipleStatements: true,
    });
    try {
      const [rows] = await conn.query<{ TABLE_NAME: string }[] & object[]>(
        `SELECT TABLE_NAME FROM information_schema.tables WHERE TABLE_SCHEMA = ?`,
        [DATABASE]
      );
      const list = rows as { TABLE_NAME: string }[];
      if (list.length > 0) {
        await conn.query("SET FOREIGN_KEY_CHECKS=0");
        for (const r of list) {
          await conn.query(`DROP TABLE IF EXISTS \`${r.TABLE_NAME}\``);
        }
        await conn.query("SET FOREIGN_KEY_CHECKS=1");
      }
    } finally {
      await conn.end();
    }
  });

  async function makeTempMigrations(
    files: { name: string; sql: string }[]
  ): Promise<string> {
    const dir = await mkdtemp(path.join(tmpdir(), "copilot-migrations-"));
    tempDirs.push(dir);
    for (const f of files) {
      await writeFile(path.join(dir, f.name), f.sql, "utf8");
    }
    return dir;
  }

  it("loadMigrationFiles parses a single file and computes a checksum", async () => {
    const dir = await makeTempMigrations([
      { name: "001_only.sql", sql: "CREATE TABLE t1 (id INT PRIMARY KEY);" },
    ]);
    const files = await loadMigrationFiles(dir);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ version: "001", filename: "001_only.sql" });
    expect(files[0].checksum).toMatch(/^[0-9a-f]{64}$/);
  });

  it("rejects malformed migration filenames", async () => {
    const dir = await makeTempMigrations([
      { name: "init.sql", sql: "CREATE TABLE t (id INT PRIMARY KEY);" },
    ]);
    await expect(loadMigrationFiles(dir)).rejects.toThrow(/NNN_<name>\.sql/);
  });

  it("up applies all pending migrations and is a no-op when re-run", async () => {
    const dir = await makeTempMigrations([
      {
        name: "001_first.sql",
        sql: "CREATE TABLE alpha (id INT PRIMARY KEY);",
      },
      {
        name: "002_second.sql",
        sql:
          "CREATE TABLE beta (id INT PRIMARY KEY);\n" +
          "INSERT INTO beta (id) VALUES (1);",
      },
    ]);

    const migrator = new Migrator({
      migrationsDir: dir,
      config: buildTestConfig(),
      log: () => {},
    });

    const first = await migrator.up();
    expect(first.appliedNow).toEqual(["001", "002"]);
    expect(first.alreadyApplied).toEqual([]);

    const second = await migrator.up();
    expect(second.appliedNow).toEqual([]);
    expect(second.alreadyApplied).toEqual(["001", "002"]);

    // Sanity: tables exist and the multi-statement migration ran fully.
    const conn = await createConnection({
      host: HOST,
      port: PORT,
      user: USER,
      password: PASSWORD,
      database: DATABASE,
    });
    try {
      const [rows] = await conn.query<{ id: number }[] & object[]>(
        "SELECT id FROM beta"
      );
      expect((rows as { id: number }[]).map((r) => r.id)).toEqual([1]);
    } finally {
      await conn.end();
    }
  });

  it("status reports applied vs pending correctly", async () => {
    const dir = await makeTempMigrations([
      {
        name: "001_a.sql",
        sql: "CREATE TABLE a (id INT PRIMARY KEY);",
      },
      {
        name: "002_b.sql",
        sql: "CREATE TABLE b (id INT PRIMARY KEY);",
      },
    ]);
    const migrator = new Migrator({
      migrationsDir: dir,
      config: buildTestConfig(),
      log: () => {},
    });

    // Apply only 001 by trimming the dir to a single file via a separate dir.
    const dirOnlyFirst = await makeTempMigrations([
      { name: "001_a.sql", sql: "CREATE TABLE a (id INT PRIMARY KEY);" },
    ]);
    await new Migrator({
      migrationsDir: dirOnlyFirst,
      config: buildTestConfig(),
      log: () => {},
    }).up();

    const status = await migrator.status();
    expect(status.applied.map((a) => a.version)).toEqual(["001"]);
    expect(status.pending.map((p) => p.version)).toEqual(["002"]);
  });

  it("validate is a static parse and never opens a DB connection", async () => {
    const dir = await makeTempMigrations([
      { name: "001_x.sql", sql: "CREATE TABLE x (id INT PRIMARY KEY);" },
    ]);
    // Use a deliberately broken config to prove validate() doesn't connect.
    const migrator = new Migrator({
      migrationsDir: dir,
      config: {
        host: "127.0.0.1",
        port: 1, // unreachable
        user: "nobody",
        password: "nope",
        database: "nope",
        poolSize: 1,
        queryTimeoutMs: 1000,
      },
      log: () => {},
    });
    const files = await migrator.validate();
    expect(files.map((f) => f.version)).toEqual(["001"]);
  });

  it("rejects duplicate version prefixes", async () => {
    const dir = await makeTempMigrations([
      { name: "001_a.sql", sql: "CREATE TABLE a (id INT PRIMARY KEY);" },
      { name: "001_b.sql", sql: "CREATE TABLE b (id INT PRIMARY KEY);" },
    ]);
    await expect(loadMigrationFiles(dir)).rejects.toThrow(/Duplicate migration version/);
  });
});
