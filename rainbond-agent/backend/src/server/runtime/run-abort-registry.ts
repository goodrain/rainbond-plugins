import { setMaxListeners } from "node:events";

import type { RunStore } from "../stores/run-store.js";

/**
 * Process-local registry of in-flight runs and their AbortControllers.
 *
 * Two-layer abort signal per design §5.2:
 *  - **Local fast path**: same-process abort triggers the local
 *    AbortController instantly. signal is forwarded into LLM/MCP fetch
 *    so HTTP is interrupted at TCP level (~ms latency).
 *  - **DB-backed durable signal**: HTTP abort endpoint persists
 *    `cancel_requested = 1` so any process (after restart, on another
 *    pod during rolling update) can detect intent at next checkpoint.
 *
 * The registry is a singleton — instantiated once per process at server
 * boot and shared by HTTP handler and executor.
 */
export class RunAbortRegistry {
  private localControllers = new Map<string, AbortController>();
  private readonly runStore: RunStore;

  constructor(runStore: RunStore) {
    this.runStore = runStore;
  }

  /**
   * Called by the executor at run start. Returns the controller whose
   * `.signal` should be forwarded into all LLM/MCP fetch calls for this run.
   */
  register(runId: string, tenantId: string): AbortController {
    const key = this.key(runId, tenantId);
    // Defensive: if a previous controller leaked, replace it.
    this.localControllers.delete(key);
    const ac = new AbortController();
    // One run-level signal fans out to every parallel LLM/MCP fetch in a
    // turn; a single assistant message can carry 10+ parallel tool calls,
    // each bridging one "abort" listener for the duration of its fetch.
    // That legitimately exceeds Node's default max of 10 and spams
    // MaxListenersExceededWarning. Listeners are paired with removal in
    // finally blocks (mcp client / llm client), so raising the cap does
    // not mask a real leak.
    setMaxListeners(64, ac.signal);
    this.localControllers.set(key, ac);
    return ac;
  }

  /**
   * Called by the executor at run end (success/fail/cancel) to release
   * the controller from the local Map. Does NOT abort.
   */
  unregister(runId: string, tenantId: string): void {
    this.localControllers.delete(this.key(runId, tenantId));
  }

  /**
   * Called by the HTTP abort endpoint.
   *  1. Persists cancel_requested = 1 (durable; survives restart).
   *  2. Triggers local AbortController (same-process fast path).
   *
   * Returns whether the run was found in the run store. If the local
   * controller is missing (e.g. abort arrived for a run on another pod
   * during rolling update) the persisted flag still wins at the next
   * checkpoint when checkAborted() runs in that pod.
   */
  async requestAbort(runId: string, tenantId: string): Promise<boolean> {
    const persisted = await this.runStore.setCancelRequested(
      runId,
      tenantId,
      true
    );
    const ac = this.localControllers.get(this.key(runId, tenantId));
    if (ac && !ac.signal.aborted) {
      ac.abort();
    }
    return persisted;
  }

  /**
   * Called by run-loop checkpoints A/B/C and any other code that wants
   * to bail out cleanly. Reads local first (zero RTT) then falls back
   * to db. If db says cancelled but local controller is alive (cross-
   * process signal), abort()s the local controller transparently so
   * downstream signal-aware code (LLM/MCP fetch) breaks immediately.
   */
  async checkAborted(runId: string, tenantId: string): Promise<boolean> {
    const key = this.key(runId, tenantId);
    const ac = this.localControllers.get(key);
    if (ac?.signal.aborted) return true;
    const persisted = await this.runStore.getCancelRequested(runId, tenantId);
    if (persisted && ac && !ac.signal.aborted) {
      // Bridge the durable signal into the local controller so any
      // active fetch with our signal forwarded in gets interrupted.
      ac.abort();
    }
    return persisted;
  }

  /**
   * Inspect the local controller without touching the db. Used by
   * code paths that already know an abort just happened (e.g. after
   * a checkpoint threw AbortError) and need the AbortSignal.
   */
  getLocalController(
    runId: string,
    tenantId: string
  ): AbortController | undefined {
    return this.localControllers.get(this.key(runId, tenantId));
  }

  private key(runId: string, tenantId: string): string {
    return `${tenantId}:${runId}`;
  }
}

let singleton: RunAbortRegistry | null = null;

/**
 * Initialize the process-singleton registry. Called once at server boot
 * after the run store has been constructed. Subsequent calls replace
 * the existing singleton — useful in tests, no-op in production.
 */
export function initRunAbortRegistry(runStore: RunStore): RunAbortRegistry {
  singleton = new RunAbortRegistry(runStore);
  return singleton;
}

/**
 * Returns the process singleton. Throws if not initialized — callers
 * (executor, HTTP handler) must depend on server boot ordering.
 */
export function getRunAbortRegistry(): RunAbortRegistry {
  if (!singleton) {
    throw new Error(
      "RunAbortRegistry has not been initialized. Call initRunAbortRegistry() at server boot."
    );
  }
  return singleton;
}

/**
 * Test-only: clear the singleton between tests.
 */
export function __resetRunAbortRegistryForTests(): void {
  singleton = null;
}
