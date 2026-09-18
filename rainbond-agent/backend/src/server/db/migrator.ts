/**
 * Self-built numbered SQL migrator (design §7 step 2).
 *
 * Why not Kysely's migration framework? Two reasons from the design doc:
 *  1. Numbered raw SQL files (`001_init.sql`, `002_*.sql`, ...) are easier for
 *     ops to review and replay against any MySQL client; they don't need a
 *     Node toolchain to read or run them in an emergency.
 *  2. We want a `GET_LOCK('copilot_migration', 30)` advisory lock so two
 *     pods/containers can't race the same migration. Wiring that into Kysely's
 *     migrator is more code than rolling our own.
 *
 * Three commands:
 *   up       — apply every pending migration in filename-sorted order
 *   status   — print "applied" / "pending" lists
 *   validate — read every .sql file (does NOT connect); fails if a file is
 *              empty or has a malformed prefix
 *
 * Multi-statement strategy:
 *   Each migration file is treated as one opaque SQL blob. We open a dedicated
 *   mysql2 connection with `multipleStatements: true` and execute the entire
 *   file in a single `connection.query()` call. We deliberately do NOT split
 *   on `;` ourselves — that would mangle ENUM lists, JSON_ARRAY literals,
 *   stored procedures, comments, etc. mysql2's parser handles all of that.
 *
 * Filename convention:
 *   Files in `migrations/` matching `^\d{3,}_.+\.sql$`. Version key is the
 *   numeric prefix (e.g. "001"). The history table stores the version string
 *   verbatim so future filename style tweaks (e.g. "0010_*") still sort right
 *   as long as they keep equal-width prefixes.
 */

import { readFile, readdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import {
  createConnection,
  type Connection,
  type ConnectionOptions,
  type RowDataPacket,
} from "mysql2/promise";
import type { MysqlConnectionConfig } from "./mysql-client.js";
import { readMysqlConfigFromEnv } from "./mysql-client.js";

export interface MigrationFile {
  version: string;
  filename: string;
  sql: string;
  checksum: string;
}

export interface MigrationStatus {
  applied: { version: string; appliedAt: Date | null }[];
  pending: { version: string; filename: string }[];
}

export interface MigratorOptions {
  /** Directory holding `NNN_*.sql` files. Default: `<repo>/migrations`. */
  migrationsDir?: string;
  /** Override env-derived config. Mostly for tests. */
  config?: MysqlConnectionConfig;
  /** Advisory lock wait seconds for `GET_LOCK`. Default 30 (per design). */
  lockTimeoutSeconds?: number;
  /** Optional logger; defaults to console. */
  log?: (msg: string) => void;
}

const FILE_PATTERN = /^(\d{3,})_[\w.-]+\.sql$/;
const LOCK_NAME = "copilot_migration";

const HISTORY_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS copilot_migration_history (
  version    VARCHAR(64) CHARACTER SET ascii NOT NULL,
  applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  checksum   VARCHAR(64) CHARACTER SET ascii NULL,
  PRIMARY KEY (version)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
`.trim();

function defaultMigrationsDir(): string {
  // Resolve relative to cwd so the CLI works no matter where the user runs it
  // from in the repo. The package.json script always sets cwd to repo root.
  return path.resolve(process.cwd(), "migrations");
}

function checksum(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

/**
 * Read and parse all migration files. Pure I/O on the filesystem — never opens
 * a DB connection. Used by `validate` and as the input to `up` / `status`.
 */
export async function loadMigrationFiles(
  dir: string
): Promise<MigrationFile[]> {
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(`Migrations directory does not exist: ${dir}`);
    }
    throw err;
  }

  const files: MigrationFile[] = [];
  for (const entry of entries) {
    if (!entry.endsWith(".sql")) continue;
    const match = FILE_PATTERN.exec(entry);
    if (!match) {
      throw new Error(
        `Migration file name does not match NNN_<name>.sql convention: ${entry}`
      );
    }
    const version = match[1];
    const fullPath = path.join(dir, entry);
    const sql = await readFile(fullPath, "utf8");
    if (!sql.trim()) {
      throw new Error(`Migration file is empty: ${entry}`);
    }
    files.push({
      version,
      filename: entry,
      sql,
      checksum: checksum(sql),
    });
  }

  files.sort((a, b) => a.filename.localeCompare(b.filename));

  // Reject duplicate version prefixes — easy mistake when copy-pasting names.
  const seen = new Set<string>();
  for (const f of files) {
    if (seen.has(f.version)) {
      throw new Error(
        `Duplicate migration version "${f.version}" — files must have unique numeric prefixes`
      );
    }
    seen.add(f.version);
  }

  return files;
}

function buildConnectionOptions(
  config: MysqlConnectionConfig
): ConnectionOptions {
  return {
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    database: config.database,
    multipleStatements: true,
    charset: "utf8mb4",
    timezone: "Z",
    dateStrings: false,
  };
}

async function ensureHistoryTable(connection: Connection): Promise<void> {
  await connection.query(HISTORY_TABLE_DDL);
}

async function fetchAppliedVersions(
  connection: Connection
): Promise<Map<string, Date | null>> {
  const [rows] = await connection.query<RowDataPacket[]>(
    "SELECT version, applied_at FROM copilot_migration_history ORDER BY version"
  );
  const out = new Map<string, Date | null>();
  for (const row of rows) {
    const v = row.version as string;
    const at = row.applied_at as Date | null;
    out.set(v, at);
  }
  return out;
}

async function acquireMigrationLock(
  connection: Connection,
  timeoutSeconds: number
): Promise<void> {
  const [rows] = await connection.query<RowDataPacket[]>(
    "SELECT GET_LOCK(?, ?) AS got",
    [LOCK_NAME, timeoutSeconds]
  );
  const got = rows[0]?.got;
  if (got !== 1) {
    throw new Error(
      `Could not acquire migration advisory lock '${LOCK_NAME}' within ${timeoutSeconds}s ` +
        `(GET_LOCK returned ${JSON.stringify(got)}). Another migrator instance may be running.`
    );
  }
}

async function releaseMigrationLock(connection: Connection): Promise<void> {
  try {
    await connection.query("SELECT RELEASE_LOCK(?)", [LOCK_NAME]);
  } catch {
    // Ignore — connection close releases the lock anyway.
  }
}

export class Migrator {
  private readonly dir: string;
  private readonly config: MysqlConnectionConfig;
  private readonly lockTimeoutSeconds: number;
  private readonly log: (msg: string) => void;

  constructor(options: MigratorOptions = {}) {
    this.dir = options.migrationsDir ?? defaultMigrationsDir();
    this.config = options.config ?? readMysqlConfigFromEnv();
    this.lockTimeoutSeconds = options.lockTimeoutSeconds ?? 30;
    this.log = options.log ?? ((m) => console.log(m));
  }

  /** Static parse of every file. Does NOT touch the database. */
  async validate(): Promise<MigrationFile[]> {
    const files = await loadMigrationFiles(this.dir);
    this.log(`validated ${files.length} migration file(s) in ${this.dir}`);
    for (const f of files) {
      this.log(`  ${f.filename}  (sha256=${f.checksum.slice(0, 12)}...)`);
    }
    return files;
  }

  async status(): Promise<MigrationStatus> {
    const files = await loadMigrationFiles(this.dir);
    const connection = await createConnection(buildConnectionOptions(this.config));
    try {
      await ensureHistoryTable(connection);
      const applied = await fetchAppliedVersions(connection);

      const result: MigrationStatus = { applied: [], pending: [] };
      for (const [version, appliedAt] of applied) {
        result.applied.push({ version, appliedAt });
      }
      for (const f of files) {
        if (!applied.has(f.version)) {
          result.pending.push({ version: f.version, filename: f.filename });
        }
      }
      return result;
    } finally {
      await connection.end();
    }
  }

  async up(): Promise<{ appliedNow: string[]; alreadyApplied: string[] }> {
    const files = await loadMigrationFiles(this.dir);
    const connection = await createConnection(buildConnectionOptions(this.config));
    const appliedNow: string[] = [];
    const alreadyApplied: string[] = [];
    try {
      await acquireMigrationLock(connection, this.lockTimeoutSeconds);
      try {
        await ensureHistoryTable(connection);
        const applied = await fetchAppliedVersions(connection);

        for (const file of files) {
          if (applied.has(file.version)) {
            alreadyApplied.push(file.version);
            continue;
          }
          this.log(`applying ${file.filename} ...`);
          // Whole-file multi-statement execution. mysql2 with
          // multipleStatements:true parses ; boundaries safely.
          await connection.query(file.sql);
          await connection.query(
            "INSERT INTO copilot_migration_history (version, checksum) VALUES (?, ?)",
            [file.version, file.checksum]
          );
          appliedNow.push(file.version);
          this.log(`  applied ${file.version}`);
        }
      } finally {
        await releaseMigrationLock(connection);
      }
    } finally {
      await connection.end();
    }
    return { appliedNow, alreadyApplied };
  }
}
