export interface GlobalErrorHandlerHooks {
  /**
   * Logger sink. Defaults to the global `console`. Injected in tests so the
   * handler can be exercised without spamming stderr.
   */
  logger?: { error: (...args: unknown[]) => void };
  /**
   * Test seam for the uncaught-exception path. In production this is left
   * undefined and the handler calls `process.exit(1)`. Tests pass a spy so
   * they can assert routing without actually exiting the runner.
   */
  onUncaught?: (err: unknown) => void;
}

function describe(value: unknown): string {
  return value instanceof Error ? value.stack || value.message : String(value);
}

/**
 * Install last-resort handlers for the two ways an async failure can escape
 * every local `try`/`catch` and kill the Node process.
 *
 * Why this exists: a background promise that rejects with no `.catch()`
 * (e.g. a best-effort DB write issued after MySQL blipped) triggers Node's
 * default `unhandledRejection` behavior, which is to crash. That took down a
 * healthy multi-tenant server over a single orphaned write, leaving the
 * in-flight run stuck `running` and blocking the session with a 409. See
 * the run-level fail-safe in copilot-controller and the startup reaper in
 * recovery-cron for the other two layers of this defense.
 *
 * Policy:
 *  - `unhandledRejection`: log and KEEP serving. A stray background
 *    rejection must not evict every other tenant's live session. The
 *    orphaned run is reaped by the recovery cron / startup sweep.
 *  - `uncaughtException`: log and EXIT(1). A synchronous throw that reached
 *    the top of the stack may have left module state inconsistent, so a
 *    clean K8s restart is safer than limping on. Startup recovery reaps any
 *    run orphaned by the exit.
 *
 * Returns a disposer that removes the listeners (used by tests).
 */
export function registerGlobalErrorHandlers(
  hooks: GlobalErrorHandlerHooks = {}
): () => void {
  const log = hooks.logger ?? console;

  const onUnhandledRejection = (reason: unknown): void => {
    log.error("[global] unhandledRejection (kept process alive)", {
      reason: describe(reason),
    });
  };

  const onUncaughtException = (err: unknown): void => {
    log.error("[global] uncaughtException (exiting for clean restart)", {
      error: describe(err),
    });
    if (hooks.onUncaught) {
      hooks.onUncaught(err);
    } else {
      process.exit(1);
    }
  };

  process.on("unhandledRejection", onUnhandledRejection);
  process.on("uncaughtException", onUncaughtException);

  return () => {
    process.off("unhandledRejection", onUnhandledRejection);
    process.off("uncaughtException", onUncaughtException);
  };
}
