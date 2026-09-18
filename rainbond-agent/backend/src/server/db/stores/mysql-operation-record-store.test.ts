import { describe, expect, it } from "vitest";
import { mysqlOperationRecordStoreInternals } from "./mysql-operation-record-store.js";

describe("MysqlOperationRecordStore filters", () => {
  it("maps conversation approval records to the RainSkills CLI source", () => {
    const whereCalls: unknown[][] = [];
    const query = {
      where: (...args: unknown[]) => {
        whereCalls.push(args);
        return query;
      },
    };

    mysqlOperationRecordStoreInternals.applyLogFilters(query, {
      approvalMode: "conversation",
    });

    expect(whereCalls).toContainEqual(["source", "=", "rainskills_cli"]);
  });
});
