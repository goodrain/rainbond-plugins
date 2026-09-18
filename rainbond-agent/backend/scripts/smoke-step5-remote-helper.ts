#!/usr/bin/env tsx
/**
 * One-shot helper: create or drop the `copilot_smoke` database on a
 * MySQL instance pointed at by COPILOT_MYSQL_* env. Used by the step-5
 * remote sanity flow (it's an admin-style operation that the migrator
 * itself does not handle).
 *
 * Usage:
 *   COPILOT_MYSQL_HOST=... COPILOT_MYSQL_USER=... ... \
 *     tsx scripts/smoke-step5-remote-helper.ts create copilot_smoke
 *   ... drop copilot_smoke
 */
import "dotenv/config";
import mysql from "mysql2/promise";

async function main() {
  const cmd = process.argv[2];
  const dbName = process.argv[3];
  if (!["create", "drop"].includes(cmd) || !dbName) {
    console.error("usage: smoke-step5-remote-helper <create|drop> <dbName>");
    process.exit(2);
  }
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(dbName)) {
    console.error("dbName must be safe identifier");
    process.exit(2);
  }

  // Connect to an existing db (the production "copilot" db is always there)
  // because some managed mysql instances reject connections without a default
  // schema. The CREATE/DROP DATABASE statements still run regardless of the
  // active database.
  const conn = await mysql.createConnection({
    host: process.env.COPILOT_MYSQL_HOST,
    port: parseInt(process.env.COPILOT_MYSQL_PORT || "3306", 10),
    user: process.env.COPILOT_MYSQL_USER,
    password: process.env.COPILOT_MYSQL_PASSWORD,
    database: "mysql",
    charset: "utf8mb4",
    connectTimeout: 10_000,
  });
  try {
    if (cmd === "create") {
      await conn.query(
        `CREATE DATABASE IF NOT EXISTS \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
      );
      console.log(`created/exists: ${dbName}`);
    } else {
      await conn.query(`DROP DATABASE IF EXISTS \`${dbName}\``);
      console.log(`dropped: ${dbName}`);
    }
  } finally {
    await conn.end();
  }
}

main().catch((err) => {
  console.error("helper failed:", err.message ?? err);
  process.exit(1);
});
