# Dev Setup — local MySQL & migrations

This document covers setting up the MySQL persistence layer locally for the
copilot server. The MySQL store is dormant until step 3 of the migration
plan; until then the in-memory and file stores still work without MySQL.

Reference: `docs/plans/2026-05-07-mysql-persistence-design.md`.

## 1. Start MySQL

A bundled `docker-compose.yml` runs `mysql:8.0` on port 3306 with the
`copilot` database pre-created and root password `copilot`.

```bash
docker compose up -d mysql
docker compose ps     # wait for "healthy"
```

To wipe and restart:

```bash
docker compose down -v && docker compose up -d mysql
```

## 2. Configure env vars

Add the following to your `.env` (or shell):

```
COPILOT_MYSQL_HOST=127.0.0.1
COPILOT_MYSQL_PORT=3306
COPILOT_MYSQL_USER=root
COPILOT_MYSQL_PASSWORD=copilot
COPILOT_MYSQL_DATABASE=copilot
# Optional overrides — defaults are sane.
# COPILOT_MYSQL_POOL_SIZE=20
# COPILOT_MYSQL_QUERY_TIMEOUT_MS=10000
```

## 3. Run migrations

```bash
npm run db:migrate -- validate   # parses SQL files, no DB needed
npm run db:migrate -- status     # show applied vs pending
npm run db:migrate -- up         # apply all pending migrations
```

`up` acquires a `GET_LOCK('copilot_migration', 30)` advisory lock so two
processes cannot race the same migration. Each `migrations/NNN_*.sql` file
is executed as a single multi-statement query; ordering is by filename.

## 4. Tests

The migrator unit test at `tests/server/db/migrator.test.ts` is opt-in: it
runs only when `TEST_MYSQL_HOST` (and friends) are set. Without those vars
the test suite is skipped, so CI without a DB still passes.

To run it locally against the docker-compose MySQL:

```bash
TEST_MYSQL_HOST=127.0.0.1 \
TEST_MYSQL_PORT=3306 \
TEST_MYSQL_USER=root \
TEST_MYSQL_PASSWORD=copilot \
TEST_MYSQL_DATABASE=copilot_test \
  npx vitest run tests/server/db/
```

The test creates and drops `copilot_test` itself; do **not** point it at the
production database.
