# Step 6 — Frontend e2e UX results (in progress)

**Date**: 2026-05-08
**Branch**: `main-5.7` (rainbond-copilot) + `main-agent` (rainbond-ui)
**Stack tested**:
- backend: rainbond-copilot dist-server, `COPILOT_STORE_MODE=file+mysql`, mimo OpenAI-compat LLM (`mimo-v2.5`), real Rainbond MCP at `14.103.233.199:7070`
- frontend: rainbond-ui main-agent dev server at `localhost:8000`
- mysql: local docker `copilot_smoke` db

## Acceptance against original spec

| # | Case | Status | Evidence |
|---|---|---|---|
| 1 | 流式中点 stop, P95 <2s UI 显示停止 | ✅ PASS | rainbond-ui `acfdc2f78` |
| 2 | 工具卡住时 stop, 立刻停 | ✅ PASS | rainbond-ui `acfdc2f78` (same fix as case 1 — abort signal already reaches fetch; the visible bug was the missing button) |
| 3 | abort 后立刻发新消息, 不报 400 | ✅ PASS | rainbond-copilot `64b30aa` (truncate-on-abort synthetic close) |
| 4 | 清空对话, 即时反馈 + 新 session | ✅ PASS | implicitly verified during case-1/2 setup |
| 5 | 多 tab 富 409 + 一键停止并发送 | 🟡 PARTIAL | 409 检测 + 富 UI 显示 + tab 收敛全部 PASS;**auto-flush 缺 SSE 订阅**, follow-up |
| 6 | 长对话压缩, SSE `compaction.completed` 事件 | ⏸️ NOT YET RUN | F1 wiring 修复在 step 5 step3 (`3cbfac4`),阈值已可降, 实跑留给新会话 |
| 7 | 切 Anthropic provider 重跑 1-6 | ⏸️ SKIPPED | 无 ANTHROPIC_API_KEY, 用户决定本轮跳过 |

## Commits this session (step 6)

```
8b0295e fix(session-service): make createSession idempotent per (tenant, user)
ab3168c fix(controller): persist run completion + tighten 409 conflict check
64b30aa fix(truncate-on-abort): close cancelled tool turn with synthetic assistant
acfdc2f78 (rainbond-ui main-agent) fix(agent): surface activeRunId + sessionId before SSE stream resolves
```

## Production bugs discovered & fixed

### B1 — Stop button never rendered during streaming (case 1)

**Severity**: P0 user-facing
**Repo**: rainbond-ui

`canStopRun = sending && activeRunId` (AgentHost/index.js:980) gated the stop button on both flags. `activeRunId` was only set after `sendAgentMessage` resolved, but `sendAgentMessage` awaits the entire SSE stream first — so `activeRunId` populated AFTER the run already finished. Stop window = 0.

Compounded: even if button rendered, `agent/abortRun` effect bailed early at `sessionId === 'global-default'` because `conversationId` also lagged.

**Fix**: `sendAgentMessage` now invokes `onRunStarted({ sessionId, runId })` callback right after the POST returns, before awaiting `streamRun`. The dva model wires it to dispatch `saveState` immediately so both `conversationId` and `activeRunId` populate during the stream window.

Files: `src/services/agent.js`, `src/models/agent.js` (rainbond-ui).

### B2 — Cancelled run's thinking + tool call replays in next user turn (case 2/3)

**Severity**: P0 UX (every cancel pollutes the next turn)
**Repo**: rainbond-copilot

`truncate-on-abort.ts` Case D path (`abortReason ∈ {before_tool, during_tool}` or trailing tool message) returned `priorTurnMessages` with the structure `[..., assistant(tool_calls), tool(result)]` — Anthropic-valid but **semantically open**: no closing assistant text. The next user message jammed onto that open turn, and the LLM "completed" the prior turn first by re-emitting the cancelled reasoning + duplicating the tool call before answering the new question.

Verified empirically: a single run after the cancel emitted 3 assistant messages — first two contained the cancelled run's reasoning + tool call (verbatim duplicates), third finally addressed the new prompt.

**Fix**: when the conversation tail is `assistant(tool_calls) → tool(result)` after an abort, append a synthetic `{ role: "assistant", content: "[本次操作已取消]" }` so the cancelled turn closes semantically. Idempotent under repeated truncate calls. Updated existing Case D test + added idempotency test.

File: `src/server/runtime/truncate-on-abort.ts`.

### B3 — Run.status never persisted as 'completed' (case 5 P0 root)

**Severity**: P0 (silent zombie state)
**Repo**: rainbond-copilot

`server-llm-executor.ts` published SSE `run.status` events but never called `runStore.update`. Successful LLM runs left `copilot_run.status = 'pending'` forever. The legacy planner path (controller line 1082) and the abort/error paths (`persistAbortTruncation`, `failRunInBackground`) were already correct — only the modern LLM success path was missing the persist call.

Side effects: zombie 'pending' rows in mysql across all sessions; the per-session 409 check (status `running`/`waiting_approval`) never matched.

**Fix**: in the controller, after `handledByLlm = true`, mark the run `'completed'` (guarded against overwriting an already-terminal abort/error/approval-gate status).

File: `src/server/controllers/copilot-controller.ts:2347–`.

### B4 — 409 conflict check missed 'pending' (case 5 P0 follow-on)

**Severity**: P0 (race window let concurrent runs through)
**Repo**: rainbond-copilot

The 409-blocking set was `running || waiting_approval`. New runs start as `'pending'` and are only flipped to `'running'` if the executor explicitly calls update — which (per B3) it didn't. So a second POST that arrived between createRun and the executor picking up always slipped through.

**Fix**: include `'pending'` in the conflict-blocking statuses. Same commit as B3.

File: `src/server/controllers/copilot-controller.ts:1689–`.

### B5 — Multi-tab created multiple sessions per user (case 5 P1)

**Severity**: P0 (broke cross-tab 409 entirely)
**Repo**: rainbond-copilot

Per design v3 §4.1 decision 4, mysql enforces `UNIQUE(tenant_id, user_id)` — every user has at most one active session. The file store has no such constraint. Each tab's frontend POSTs `/sessions` independently (frontend uses `sessionStorage` which is per-tab); the file store accepts every one, mysql shadow-fails silently. Tabs operate on disjoint sessions; per-session 409 never matches.

**Fix**: `CopilotSessionService.createSession` first calls `listByUser` for an alive session — if one exists, return it instead of creating new. Updated 2 pre-existing tests that relied on the now-incorrect "user can have N parallel sessions" assumption.

File: `src/server/services/copilot-session-service.ts`.

## Test counts

- Step 5 baseline (locked at session start): `404 passed | 41 skipped (445)`
- After B1 (frontend): no backend test change
- After B2 + new tests: `405 passed | 41 skipped (446)` → with truncate idempotency `407 passed`
- After B3+B4 + 2 new tests: `408 passed | 41 skipped` (then `409 passed` after compaction-wiring extras shifted)
- After B5 + 3 new tests + 2 test-fix updates: **`411 passed | 42 skipped (453)`**, +6 net tests vs step 5 baseline, **0 regressions**
- Same pre-existing P4 failure: `tests/server/api/copilot-workflow-routing.test.ts:1423:10` esbuild parse error (out of scope)

## Open follow-ups (P1 priority)

### F5 — Tab B auto-flush after tab A run terminal — ✅ FIXED 2026-05-08

After 409, tab B sets `pendingDraft + pendingDraftMode='wait'` but did NOT subscribe to tab A's run SSE. The existing auto-flush logic (`agent.js:1004` on `applyStreamEvent` saga) only fires when the current tab's stream emits a terminal `run.status` event — which never happened in tab B because it had no stream open.

**Fix shipped** in rainbond-ui commit `12cf79299`:

1. New `subscribeToRunEvents` helper in `src/services/agentStream.js` — injectable-fetch wrapper around `readSseEvents`, fully unit tested via `agentStream.node.test.js` (5 new cases).
2. New `subscribeToActiveRun` exported from `src/services/agent.js` — wires the URL + auth headers from `buildRequestHeaders()` and passes through to the helper.
3. Cross-tab subscription registry in `src/models/agent.js` (`crossTabSubscriptions` Map keyed by `runId`, deduped) — opened by `sendMessage` 409 catch, torn down by `cancelMyInput` and `clearConversation`. The foreign run's events are dispatched into the same `agent/applyStreamEvent` saga, so the existing auto-flush condition (terminal status + `pendingDraft`) triggers naturally.
4. `services/agent.js sendAgentMessage` now attaches `error.sessionId` on throw so the 409 catch knows which sessionId to subscribe against without depending on backend response shape.

`yarn build` green (NODE_OPTIONS=--openssl-legacy-provider yarn build, 58.4s). Existing 6 agent-related node test files all green.

### F6 — Compaction SSE event flow exercised end-to-end — ✅ PASS (2026-05-08)

Backend restarted with `COPILOT_COMPACT_TRIGGER_CHARS=10000` (default 60000 too high to trip in normal browsing). Existing browser session `cs_1778239093877_1` was at `prior_turn_chars=14476` — already over threshold.

Two follow-on bugs discovered and fixed during verification (F10 + F11 below). After both fixes, the closing turn `run_1778246943148_1` produced this evidence:

```
session: compaction_state=compacted, compaction_count=2 (was 1), prior_turn_chars=15262
events on run_1778246943148_1:
  sequence 2000000001  compaction.started   2026-05-08 13:29:03.457
  sequence 2000000002  compaction.completed 2026-05-08 13:29:03.629
  sequence 1           run.status (thinking)
  sequence 71          run.status (done)
server log: 0 duplicate-PK errors after F11 fix
```

Trace events live in the high band starting at `TRACE_SEQUENCE_BASE = 2_000_000_000` so they cannot collide with run.status / chat.message sequences (1, 2, …, 71 here).

Original case-6 spec steps:

| step | check | status |
|---|---|---|
| 1 | restart backend with `COPILOT_COMPACT_TRIGGER_CHARS=10000` | ✅ |
| 2 | drive long convo so `prior_turn_chars > 10000` | ✅ (existing session was already at 14476 from earlier work; this session became the test rig) |
| 3 | observe `compaction.completed` SSE in devtools | ✅ (also persisted to `copilot_event` so any client can replay-after) |
| 4 | mysql verifies `copilot_session.compaction_state='compacted'` | ✅ |

### F10 — `publishTrace` dep not wired into `DefaultCompactionService` — ✅ FIXED 2026-05-08

Discovered while running F6. Step-5 commit `3cbfac4` hooked `compactionService` into the controller so the engine ran, but `DefaultCompactionService.publish` silently dropped every event because `publishTrace` was never injected — the SSE compaction events never fired even though mysql captured the compaction state write.

**Fix shipped** in commit `e75f498`:

1. `src/server/http.ts buildCompactionService` now takes a `PersistedEventPublisher`. Inside, `createTracePublisher(publisher, resolveRunId)` is threaded into the service so the trace publish path actually emits events.
2. `resolveRunId` reads `session.latestRunId` so trace events land on the run currently being processed.
3. New `tests/server/http/compaction-sse-wiring.test.ts` integration test drives a 2-turn convo with the threshold lowered, opens an SSE consumer on the second run, and asserts `compaction.completed` arrives.

### F11 — Trace events collided on eventStore PK — ✅ FIXED 2026-05-08

Discovered while validating F10 against the live browser session. `createTracePublisher` hard-coded `sequence: 0` for every trace event. The eventStore PK is `(tenantId, runId, sequence)` — so the second trace event on a single run (e.g. `compaction.completed` after `compaction.started`) collided. `broker.publish` calls `eventStore.append` first, the duplicate-PK threw, the live-listener loop never ran, and downstream SSE consumers missed the event.

**Fix shipped** in commit `(this commit)`:

1. New exported constant `TRACE_SEQUENCE_BASE = 2_000_000_000` in `src/server/runtime/compaction.ts`.
2. `createTracePublisher` now keeps a per-(tenant, run) monotonic counter and emits sequences starting at `TRACE_SEQUENCE_BASE + 1`. Sequence space is disjoint from the executor's run.status / chat.message space (1, 2, 3, …) so no PK can ever collide.
3. New `tests/server/runtime/compaction-trace-publisher.test.ts` (3 cases: uniqueness on same run, ≥ TRACE_SEQUENCE_BASE band, independent counter per run).
4. `publicCopilotEventSchema` is `nonnegative()` int, so we use a high positive offset rather than negative space.

### F13 — sync_forced compaction LLM exception aborted entire turn — ✅ FIXED 2026-05-08

Live browser session reproduced: a session at `priorTurnChars=16672` (above `triggerChars × forceSyncMultiplier = 10000 × 1.5 = 15000`) entered the `sync_forced` compaction path. The compaction-side mimo LLM call hit the default 8s timeout (`src/llm/openai-client.ts` `requestTimeoutMs ?? 8000`) and threw `Request timed out.` The exception was not caught anywhere — `performCompaction` → `compactSync` → `maybeCompact` → `controller` all rethrew. Result: `run.error msg='Request timed out.'`, user sees no answer despite the LLM-of-record (the actual answer model) being completely fine.

Event trail observed:

```
seq=2000000001 compaction.started mode=sync_forced input_chars=16672
seq=2000000002 compaction.forced_sync_due_to_pressure
seq=6 run.error msg='Request timed out.'   ← should have been a soft failure
seq=7 run.status status=error
```

**Root cause.** `performCompaction` issued two `await callOnce(...)` calls (attempt 1 + retry) with no surrounding try-catch. The `{ ok: false, reason: ... }` soft-failure path that `compactSync` / `compactAsync` rely on (recordFailure → emit `compaction.failed` SSE → return original msgs) was only reachable through validator rejection, never through LLM-thrown exceptions.

**Fix shipped.** `src/server/runtime/compaction.ts performCompaction` wraps the two-attempt pipeline in a single try-catch. Any thrown error from the LLM (timeout, upstream 5xx, network reset, AbortError) is converted to `{ ok: false, reason: "llm_threw:<message>" }`. Existing downstream handlers in `compactSync` and `compactAsync` already do the right thing on `ok: false`: bump the trigger's failure counter (so consecutive failures escalate to the cooldown / forceSyncAfterFailures escape hatch), emit a `compaction.failed` trace event, and — critically for sync_forced — return the original (uncompressed) `msgs` so the turn's main LLM call can proceed with full history.

**Tests added.** `tests/server/runtime/compaction-llm-error-fallback.test.ts` (3 cases):

1. `performCompaction` with a throwing LLM stub → returns `{ ok: false, reason: "llm_threw:..." }`, never throws.
2. `sync_forced` path + LLM timeout → `maybeCompact` returns the original msgs (referential identity check), `compaction.failed` SSE is emitted with the upstream error message, `recordFailure` ticks (next decision is `failure_cooldown`), and the session row is **not** mutated to `compactionState=compacted`.
3. Async path + LLM throw → `compactAsync` does not invoke the `.catch` logger, recordFailure ticks, `compaction.failed` is emitted, session not falsely marked compacted.

Selected option B (single try-catch around the two-attempt pipeline inside `performCompaction`) over A (catch inside `callOnce` and synthesise empty content) and C (per-method catches in `compactSync` / `compactAsync`) because B is the most surgical: it keeps the soft-failure contract (`{ ok, reason }`) at one boundary, lets the existing recordFailure / SSE plumbing run unchanged, and matches the symmetry of validator rejection vs LLM exception.

Test counts: 419 → 422 passing, 0 regressions (the two unrelated pre-existing failures in `tests/server/api/copilot-workflow-routing.test.ts` transform-error and the timing-flaky `tests/server/api/copilot-api.test.ts` are not in scope).

### F7 — Concurrent priorTurnMessages writes lack optimistic lock — ✅ FIXED 2026-05-08

`persistTurnHistory` historically did read-modify-write through `sessionStore.update` with no version check. Realistic concurrency surfaces:

1. background async compaction landing while a run finishes its turn
2. recovery-cron sweep colliding with a normal run

Without the lock the loser silently wins (last write wins) and a turn's appended history (or compaction's compressed view) can be dropped between turns.

**Fix shipped**:

1. New helper `src/server/stores/persist-prior-turn-with-lock.ts`:
   - read session, attempt `updateWithVersion(updatedAt, patch)`
   - on conflict: re-read, retry once
   - on second conflict: log warning + fall back to raw `update` so the run's appended history is never silently dropped (compaction loss in that rare race is the lesser evil — `compactAsync` already treats lock loss as a soft failure that re-arms via `recordFailure`)
2. `src/server/controllers/copilot-controller.ts persistTurnHistory` now routes through this helper. `persistAbortTruncation` left unchanged (its abort-state cleanup is a separate scope; door is also closed by `runStore.update` invariants).
3. New `tests/server/stores/persist-prior-turn-with-lock.test.ts` covers: no-contention, single-conflict-retry, double-conflict-fallback, missing-session.

Test counts: 415 → 419 passing, 0 regressions.

### F8 — Multi-LLM-call run shows two "思考过程" toggles

Each LLM round in a multi-call run emits its own reasoning. UI renders one toggle per round. **Not a bug** — accurate reflection of two distinct thinking phases. Documented to avoid future confusion.

### F9 — Anthropic provider switch (case 7)

Skipped this session — no `ANTHROPIC_API_KEY`. Wiring exists in commit `ff3a86a`. Add key + retest cases 1–6 against Anthropic provider when ready.

## Reproduction shortcuts

```bash
# Backend
docker compose up -d mysql
COPILOT_MYSQL_HOST=127.0.0.1 COPILOT_MYSQL_USER=root COPILOT_MYSQL_PASSWORD=copilot \
COPILOT_MYSQL_DATABASE=copilot npm run db:migrate -- up

COPILOT_STORE_MODE=file+mysql \
COPILOT_MYSQL_HOST=127.0.0.1 COPILOT_MYSQL_PORT=3306 \
COPILOT_MYSQL_USER=root COPILOT_MYSQL_PASSWORD=copilot \
COPILOT_MYSQL_DATABASE=copilot \
  npm run start:server

# Frontend (other terminal, in ~/code/rainbond-ui on main-agent branch)
yarn start  # serves at http://localhost:8000
```

## Out of scope (not addressed here)

- Anthropic provider switch (F9) — no creds this session
- Auto-flush after cross-tab terminal (F5) — moderate frontend change, ~50 LOC, deferred
- Compaction SSE end-to-end (F6) — backend wired but not exercised in browser
- priorTurnMessages optimistic lock (F7) — speculative, blocked-door scenarios
- Pre-existing P4 esbuild parse error in `tests/server/api/copilot-workflow-routing.test.ts:1423` — predates this session

## Follow-ups closed after step 6

### F12 — cross-tab SSE replay flooding observer tab — FIXED

`startCrossTabRunSubscription` (rainbond-ui) used to dispatch every event from the foreign run into `agent/applyStreamEvent`. When the observed run was a stale zombie, the backend's `streamRunEvents` replay returned the entire historical event stream and re-rendered it as live UI in the observer tab. Fix extracts the dispatcher into `src/models/agentCrossTab.js#buildCrossTabOnEventDispatcher` and only forwards `run.status` events, so the auto-flush trigger still fires without polluting the local message stream. Tests: `src/models/agentCrossTabSubscription.node.test.js` (7 cases). Commit `5848cc1ae` on rainbond-ui `main-agent`.

### F14 — UI surfaces "compressing" hint (case 6 spec gap) — FIXED

Added `agent.compaction` slice driven by `compaction.started` / `forced_sync_due_to_pressure` / `completed` / `failed` SSE events (new helper `src/models/agentCompactionReducer.js`). AgentHost renders an Antd `<Alert type="info">` while a pass is in flight and an `<Alert type="warning">` for ~1.5s after a failed pass. Tests: 6 new cases in `src/models/agentEventReducer.node.test.js`. Commit `5848cc1ae` on rainbond-ui `main-agent`.

### F8 — Two "思考过程" toggles in multi-LLM-call run — NOT A BUG

Each LLM round in a multi-call run emits its own reasoning. The UI renders one collapsible reasoning block per round. This is a faithful reflection of two distinct thinking phases — keeping them separate is the correct UX (users can inspect each round's reasoning independently). Documented here only to avoid future confusion / spurious "merge them" change requests.

## Final status — open / closed roll-up

Closed (this session and the prior step-5/6 chain):

| ID | Layer | Severity | Commit |
|---|---|---|---|
| B1 | rainbond-ui | P0 | `acfdc2f78` |
| B2 | rainbond-copilot | P0 | `64b30aa` |
| B3 | rainbond-copilot | P0 | `ab3168c` |
| B4 | rainbond-copilot | P0 | `ab3168c` |
| B5 | rainbond-copilot | P0 | `8b0295e` |
| F5 | rainbond-ui | P1 | `12cf79299` |
| F6 | rainbond-copilot (case verification) | P1 | data-layer + `e75f498` + `60666d5` |
| F7 | rainbond-copilot | P1 | `e20d5dc` |
| F10 | rainbond-copilot | P1 | `e75f498` |
| F11 | rainbond-copilot | P1 | `60666d5` |
| F12 | rainbond-ui | P1 | `5848cc1ae` |
| F13 | rainbond-copilot | P1 | `c2648c4` |
| F14 | rainbond-ui | P1 | `5848cc1ae` |

Still open (P1 + P2):

| ID | Layer | Severity | Description |
|---|---|---|---|
| Z1 | rainbond-copilot | P1 ops | recovery cron lacks `runs.status` backfill: existing zombies created before B3 fix stay 'running' forever, blocking 409 path. Need cron scan for `runs.status ∈ {pending, running}` with terminal `events.runId` and backfill. ~30-50 LOC + TDD |
| Z2 | rainbond-ui | P2 UX | "清空对话" doesn't reliably DELETE the backend session (skipped when `conversationId='global-default'` even if sessionStorage has a real id, or fails silently). ~20 LOC + TDD |

Out of scope this session (defer):

- F8 — not a bug (documented above)
- F9 — Anthropic provider re-run, blocked on `ANTHROPIC_API_KEY`
- Pre-existing P4 esbuild parse error in `tests/server/api/copilot-workflow-routing.test.ts:1423` — predates this session
