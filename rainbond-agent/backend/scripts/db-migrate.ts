#!/usr/bin/env tsx
/**
 * CLI entry for the migrator. Invoke via:
 *
 *   npm run db:migrate -- up
 *   npm run db:migrate -- status
 *   npm run db:migrate -- validate
 *
 * `validate` does not require a live DB. `up` and `status` read
 * COPILOT_MYSQL_* env vars (see src/server/db/mysql-client.ts).
 */

import "dotenv/config";
import { Migrator } from "../src/server/db/migrator.js";

const COMMANDS = ["up", "status", "validate"] as const;
type Command = (typeof COMMANDS)[number];

function parseCommand(argv: string[]): Command {
  const cmd = argv[2];
  if (!cmd || !COMMANDS.includes(cmd as Command)) {
    console.error(
      `usage: db-migrate <${COMMANDS.join("|")}>\n` +
        `  up       apply pending migrations\n` +
        `  status   show applied vs pending\n` +
        `  validate parse all migration files (no DB connection)\n`
    );
    process.exit(2);
  }
  return cmd as Command;
}

async function main(): Promise<void> {
  const command = parseCommand(process.argv);

  if (command === "validate") {
    // No DB connection needed — instantiate without env config to make this
    // safe to run in CI without MySQL credentials. We pass a stub config that
    // will never be used (validate doesn't open a connection).
    const migrator = new Migrator({
      config: {
        host: "unused",
        port: 0,
        user: "unused",
        password: "",
        database: "unused",
        poolSize: 1,
        queryTimeoutMs: 1000,
      },
    });
    await migrator.validate();
    return;
  }

  const migrator = new Migrator();
  if (command === "status") {
    const status = await migrator.status();
    console.log(`applied (${status.applied.length}):`);
    for (const a of status.applied) {
      console.log(`  ${a.version}  ${a.appliedAt?.toISOString() ?? ""}`);
    }
    console.log(`pending (${status.pending.length}):`);
    for (const p of status.pending) {
      console.log(`  ${p.version}  ${p.filename}`);
    }
    return;
  }

  if (command === "up") {
    const result = await migrator.up();
    console.log(
      `done. applied now: [${result.appliedNow.join(", ")}], ` +
        `already applied: [${result.alreadyApplied.join(", ")}]`
    );
  }
}

main().catch((err) => {
  console.error("migration failed:", err instanceof Error ? err.stack ?? err.message : err);
  process.exit(1);
});
