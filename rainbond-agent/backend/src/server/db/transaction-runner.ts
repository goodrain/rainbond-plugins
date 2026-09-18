/**
 * Cross-store transaction abstraction (design §5.3).
 *
 * Two implementations:
 *  - MysqlTransactionRunner: wraps Kysely's db.transaction(); the four stores
 *    inside the callback share the same transaction connection. On callback
 *    throw, MySQL rolls back; on success it commits.
 *  - NoopTransactionRunner: passes the existing (non-tx) stores through. Used
 *    by the in-memory and file backends so controllers can call
 *    `tx.run(async (s) => ...)` regardless of mode.
 *
 * Why not just expose Kysely's `transaction()` directly to controllers? Two
 * reasons:
 *   1. The controller layer must remain implementation-agnostic; the file
 *      and memory stores have no transaction primitive and we don't want
 *      every call site to branch on store type.
 *   2. The interface lets us wrap the four design-§3-decision-5 boundaries
 *      with a single ergonomic call.
 *
 * Scope (per brief): wrap multi-store writes in clear/abort/run-completion/
 * approval-decision. Per-tool-call writes that touch only the session row
 * stay outside any transaction (decision 5: "non-tx path").
 */

import type { Kysely } from "kysely";
import type { Database } from "./schema.js";
import type { SessionStore } from "../stores/session-store.js";
import type { RunStore } from "../stores/run-store.js";
import type { ApprovalStore } from "../stores/approval-store.js";
import type { EventStore } from "../stores/event-store.js";
import type { ApprovalPolicyStore } from "../stores/approval-policy-store.js";
import { MysqlSessionStore } from "./stores/mysql-session-store.js";
import { MysqlRunStore } from "./stores/mysql-run-store.js";
import { MysqlApprovalStore } from "./stores/mysql-approval-store.js";
import { MysqlEventStore } from "./stores/mysql-event-store.js";
import { MysqlApprovalPolicyStore } from "./stores/mysql-approval-policy-store.js";

export interface TransactionStores {
  session: SessionStore;
  run: RunStore;
  approval: ApprovalStore;
  approvalPolicy: ApprovalPolicyStore;
  event: EventStore;
}

export interface TransactionRunner {
  run<T>(fn: (tx: TransactionStores) => Promise<T>): Promise<T>;
}

/**
 * Mysql-backed runner. Each call opens a Kysely transaction and constructs
 * fresh per-tx store instances bound to the transactional handle.
 *
 * Cancellation note: if `fn` throws or the underlying connection drops
 * mid-statement, Kysely surfaces the error and MySQL rolls back the
 * transaction.
 */
export class MysqlTransactionRunner implements TransactionRunner {
  constructor(private readonly db: Kysely<Database>) {}

  async run<T>(fn: (tx: TransactionStores) => Promise<T>): Promise<T> {
    return this.db.transaction().execute(async (trx) => {
      // The trx object IS a Kysely<Database>; we can hand it straight to
      // the same store constructors used outside transactions. Every read
      // and write inside `fn` will run on the transaction connection.
      const txStores: TransactionStores = {
        session: new MysqlSessionStore(trx),
        run: new MysqlRunStore(trx),
        approval: new MysqlApprovalStore(trx),
        approvalPolicy: new MysqlApprovalPolicyStore(trx),
        event: new MysqlEventStore(trx),
      };
      return fn(txStores);
    });
  }
}

/**
 * Pass-through runner for memory/file modes. Calls into `fn` immediately
 * with the existing store instances. NOT atomic — partial failures leave
 * the same orphan-row state we accept today on the file backend (design
 * §3 decision 5: zombie tolerance for non-tx paths). Intended for dev/test
 * only; production should use the mysql backend.
 */
export class NoopTransactionRunner implements TransactionRunner {
  constructor(private readonly stores: TransactionStores) {}

  async run<T>(fn: (tx: TransactionStores) => Promise<T>): Promise<T> {
    return fn(this.stores);
  }
}
