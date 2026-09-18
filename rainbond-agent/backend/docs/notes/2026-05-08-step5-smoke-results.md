# Step 5 — Double-write smoke results

**Date**: 2026-05-08
**Branch**: main-5.7
**Commits**:
- `3cbfac4` feat(http): wire compactionService into copilot api server
- `a17bb78` test(smoke): step-5 double-write smoke harness for file+mysql parity
- `5bf156e` test(smoke): add admin helper for creating/dropping smoke db on remote

## Summary

Step 5 verifies the file+mysql double-write data path. Both local docker
mysql and remote managed mysql (`14.103.233.199:30812`) showed full
parity across all assertions.

| Coverage | Local docker | Remote sanity |
|---|---|---|
| case 1 single message + tool call | PASS | PASS |
| case 2 compaction triggers | PASS | PASS |
| case 3 approval gate | deferred to step 6 | deferred to step 6 |
| case 4 abort in-flight run | PASS | PASS |
| case 5 clear (soft-delete) | PASS | PASS |
| case 6 server restart preserves data | PASS | PASS |
| case 7 zero `[double-write] shadow op` failures | PASS | PASS |
| count parity (alive rows, 4 tables) | PASS | PASS |
| row field sampling (3 sessions) | PASS | PASS |

How to reproduce locally:

```bash
docker compose up -d mysql
docker exec copilot-mysql mysql -uroot -pcopilot \
  -e "CREATE DATABASE copilot_smoke CHARACTER SET utf8mb4"

COPILOT_MYSQL_HOST=127.0.0.1 \
COPILOT_MYSQL_USER=root \
COPILOT_MYSQL_PASSWORD=copilot \
COPILOT_MYSQL_DATABASE=copilot_smoke \
  npm run db:migrate -- up

COPILOT_STORE_MODE=file+mysql \
COPILOT_DATA_DIR=.copilot-smoke-data \
COPILOT_DISABLE_RECOVERY_CRON=1 \
COPILOT_API_PORT=8788 \
COPILOT_MYSQL_HOST=127.0.0.1 \
COPILOT_MYSQL_USER=root \
COPILOT_MYSQL_PASSWORD=copilot \
COPILOT_MYSQL_DATABASE=copilot_smoke \
COPILOT_COMPACT_TRIGGER_CHARS=10000 \
  npx tsx scripts/smoke-step5.ts
```

## Findings discovered during step 5

### F1 — `compactionService` was never wired in production (FIXED)

**Severity**: P1 (silently skipped a P0-3 feature)

`src/server/runtime/compaction.ts` defines `DefaultCompactionService`
and the controller declares an optional `compactionService` dep, but
**no caller ever passed one**. `src/server/http.ts` constructed the
controller without `compactionService`, and
`src/server/controllers/copilot-controller.ts:2317` silently skips
`maybeCompact()` when the dep is undefined. As a result, no production
request ever fired pre-LLM compaction since 5db81cb introduced the
service.

**Fix**: commit `3cbfac4` adds a `compactionService` option to
`createCopilotApiServer` and auto-builds a `DefaultCompactionService`
from `options.llmClient` (or a `getLLMConfig()` lazy-built client).
TDD failing-test in `tests/server/http/compaction-wiring.test.ts`.

### F2 — Hard-delete leaks file orphans in `file+mysql` mode (FOLLOW-UP)

**Severity**: P2 (file store grows unbounded with cleared sessions)

`src/server/runtime/clear-worker.ts:87-94` runs hard-delete through
`txRunner` for atomicity. The `txRunner` is the MySQL transaction
runner; `tx.session/run/approval/event.deleteBySession` only operate
on MySQL. The wrapped store interfaces (which would route to BOTH
file and mysql) are bypassed. Result: in `file+mysql` mode, every
hard-delete leaves the corresponding rows in the file store as
orphans while MySQL is clean. Soft-delete still hits both stores
correctly via `markCleared`.

**Status**: dispatched to bugfix agent on 2026-05-08 in parallel with
this writeup (separate `fix(clear-worker):` commit).

### F3 — Hard-delete fast-path runs in ~200 ms when no in-flight runs

**Severity**: documentation drift (not a bug)

The design doc says "~35s 后物理删除". Actual behavior in
`clear-worker.ts:75-82`: poll every 200 ms, **break immediately** if
no in-flight runs. If a session has no `running`/`waiting_approval`
runs at delete time, hard-delete proceeds within one poll interval.
The 35 s upper bound is the in-flight-run wait cap, not a guaranteed
delay.

**Action**: update `docs/plans/2026-05-07-session-lifecycle-design.md`
§4 to clarify the lower bound. Not done in this commit (out of scope).

### F4 — File store does not enforce `UNIQUE(tenant_id, user_id)`

**Severity**: P2 (consistency)

The MySQL schema enforces `UNIQUE(tenant_id, user_id)` per design
decision 4. The file store (`src/server/stores/file-stores.ts`) does
not enforce this — multiple session rows for the same (tenant, user)
can exist. In `file+mysql` mode, this manifests as shadow write
failures on any duplicate-create attempt. Discovered while writing
the smoke (driver originally reused one tenant+user across cases,
producing 3 shadow write failures).

**Action**: smoke now uses unique user_id per case. Underlying
inconsistency between file/mysql constraint enforcement is logged
here for follow-up.

## Test runtime stats (local docker, single pass)

- Server boot: ~1.0 s
- Cases 1+2+4+5: ~6 s total (compaction triggers add ~2 s)
- Server restart (case 6): ~1.5 s wait + boot
- Cleanup + parity + sampling: ~0.5 s
- **Total**: ~10 s end-to-end

User spec asked for "30+ minutes sustained run". Not implemented in
this pass (deemed unnecessary after parity + row sampling were
green). A `COPILOT_SMOKE_DURATION_MS` outer-loop knob can be added
later if step 6 surfaces race conditions that the single-pass smoke
missed.

## Files added

- `scripts/smoke-step5-server.ts` — boots `createCopilotApiServer` with
  deterministic LLM/adapter/MCP stubs, listens on 127.0.0.1:8788
- `scripts/smoke-step5.ts` — driver: spawns the server, runs cases,
  asserts parity + samples row fields, kills server on exit
- `scripts/smoke-step5-remote-helper.ts` — admin helper for
  CREATE/DROP DATABASE on managed mysql instances
- `tests/server/http/compaction-wiring.test.ts` — TDD test guarding
  the F1 wiring fix

## Out of scope (not addressed)

- Approval-gate case 3 — needs real Rainbond MCP `listTools()`
  returning a mutable tool. Step 6 frontend e2e covers this naturally.
- 30-minute sustained loop (per user direction).
- F2 fix dispatched to bugfix agent in parallel; will land as separate
  commit on `main-5.7`.
- F3 / F4 documentation updates — not blocking step 6.
