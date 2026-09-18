// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { buildAssertionFieldCatalogSnapshot } from "../../../../src/server/scheduled-tasks/inspection-assertion-field-catalog.js";
import {
  MysqlScheduledTaskStore,
} from "../../../../src/server/db/stores/mysql-scheduled-task-store.js";
import * as scheduledTaskStoreModule from "../../../../src/server/db/stores/mysql-scheduled-task-store.js";
import type { MysqlClient } from "../../../../src/server/db/mysql-client.js";
import {
  HAS_MYSQL,
  cleanTestRows,
  createTestMysqlClient,
  setupMysqlTestDb,
  teardownMysqlTestDb,
} from "../mysql-test-helpers.js";

describe("MySQL scheduled task persistence contract", () => {
  it("keeps row mapping helpers private", () => {
    expect(scheduledTaskStoreModule).not.toHaveProperty(
      "scheduledTaskRecordToRowValues"
    );
    expect(scheduledTaskStoreModule).not.toHaveProperty(
      "scheduledTaskRunRecordToRowValues"
    );
    expect(scheduledTaskStoreModule).not.toHaveProperty(
      "scheduledTaskRowToRecord"
    );
    expect(scheduledTaskStoreModule).not.toHaveProperty(
      "scheduledTaskRunRowToRecord"
    );
  });

  it("adds nullable inspection contract columns to task and run tables", () => {
    const sql = readFileSync(
      path.resolve(
        process.cwd(),
        "migrations/009_scheduled_task_inspection_contract_snapshots.sql"
      ),
      "utf8"
    );

    expect(sql.match(/ADD COLUMN field_catalog_snapshot JSON NULL/g)).toHaveLength(
      2
    );
    expect(sql.match(/ADD COLUMN assertion_extraction JSON NULL/g)).toHaveLength(
      2
    );
    expect(
      sql.match(/ADD COLUMN inspection_engine_version VARCHAR\(64\) NULL/g)
    ).toHaveLength(2);
  });
});

describe.skipIf(!HAS_MYSQL)("MysqlScheduledTaskStore (real MySQL)", () => {
  let client: MysqlClient;
  let store: MysqlScheduledTaskStore;

  beforeAll(async () => {
    await setupMysqlTestDb();
    client = createTestMysqlClient();
    await client.ready;
    store = new MysqlScheduledTaskStore(client.db);
  });

  afterAll(async () => {
    await client.destroy();
    await teardownMysqlTestDb();
  });

  beforeEach(async () => {
    await cleanTestRows(client);
  });

  it("creates, reads, and updates task inspection contract snapshots", async () => {
    const componentCatalog = buildAssertionFieldCatalogSnapshot([
      "component.status",
    ]);
    const task = await store.createTask({
      tenantId: "test_tenant",
      enterpriseId: "eid-1",
      name: "component status",
      cronExpr: "0 9 * * *",
      taskType: "rainbond_mcp",
      prompt: "组件是否运行正常",
      targetContext: { region_name: "region-a" },
      fieldCatalogSnapshot: componentCatalog,
      assertionExtraction: {
        status: "resolved",
        compiler_version: "2.0.0",
        catalog_snapshot_id: componentCatalog.snapshot_id,
        warnings: [],
      },
      inspectionEngineVersion: "2.0.0",
      createdBy: "admin",
    });

    expect(await store.getTask(task.tenantId, task.taskId)).toMatchObject({
      fieldCatalogSnapshot: componentCatalog,
      assertionExtraction: task.assertionExtraction,
      inspectionEngineVersion: "2.0.0",
    });

    const diskCatalog = buildAssertionFieldCatalogSnapshot([
      "node.disk.usage_percent",
    ]);
    await store.updateTask({
      ...task,
      fieldCatalogSnapshot: diskCatalog,
      assertionExtraction: {
        status: "manual_confirmation_required",
        compiler_version: "2.1.0",
        catalog_snapshot_id: diskCatalog.snapshot_id,
        warnings: ["review threshold"],
      },
      inspectionEngineVersion: "2.1.0",
      updatedAt: new Date().toISOString(),
    });

    expect(await store.getTask(task.tenantId, task.taskId)).toMatchObject({
      fieldCatalogSnapshot: diskCatalog,
      assertionExtraction: {
        status: "manual_confirmation_required",
        warnings: ["review threshold"],
      },
      inspectionEngineVersion: "2.1.0",
    });
  });

  it("conditionally completes the latest assertion compilation", async () => {
    const task = await store.createTask({
      tenantId: "test_tenant",
      enterpriseId: "eid-1",
      name: "async assertion",
      cronExpr: "0 9 * * *",
      taskType: "kubernetes",
      prompt: "检查组件状态",
      enabled: false,
      assertionExtraction: {
        status: "compiling",
        compile_request_id: "compile-current",
        requested_enabled: true,
      },
      createdBy: "admin",
    });
    const completed = {
      ...task,
      assertionExtraction: { status: "unresolved" as const },
      updatedAt: new Date().toISOString(),
    };

    await expect(
      store.completeAssertionCompilation(completed, "compile-stale")
    ).resolves.toBe(false);
    await expect(
      store.completeAssertionCompilation(completed, "compile-current")
    ).resolves.toBe(true);
    await expect(store.getTask(task.tenantId, task.taskId)).resolves.toMatchObject({
      enabled: false,
      assertionExtraction: { status: "unresolved" },
    });
  });

  it("creates, reads, and updates run inspection contract snapshots", async () => {
    const componentCatalog = buildAssertionFieldCatalogSnapshot([
      "component.status",
    ]);
    const run = await store.createRun({
      tenantId: "test_tenant",
      taskId: "task-1",
      triggerType: "manual_test",
      actorSnapshot: { user_id: "admin" },
      targetContext: { region_name: "region-a" },
      inputPrompt: "组件是否运行正常",
      fieldCatalogSnapshot: componentCatalog,
      assertionExtraction: {
        status: "resolved",
        compiler_version: "2.0.0",
        catalog_snapshot_id: componentCatalog.snapshot_id,
      },
      inspectionEngineVersion: "2.0.0",
    });

    expect(await store.getRun(run.tenantId, run.taskRunId)).toMatchObject({
      fieldCatalogSnapshot: componentCatalog,
      assertionExtraction: run.assertionExtraction,
      inspectionEngineVersion: "2.0.0",
    });

    const diskCatalog = buildAssertionFieldCatalogSnapshot([
      "node.disk.usage_percent",
    ]);
    await store.updateRun({
      ...run,
      status: "completed",
      fieldCatalogSnapshot: diskCatalog,
      assertionExtraction: {
        status: "resolved",
        compiler_version: "2.1.0",
        catalog_snapshot_id: diskCatalog.snapshot_id,
      },
      inspectionEngineVersion: "2.1.0",
      updatedAt: new Date().toISOString(),
    });

    expect(await store.getRun(run.tenantId, run.taskRunId)).toMatchObject({
      status: "completed",
      fieldCatalogSnapshot: diskCatalog,
      assertionExtraction: {
        status: "resolved",
        compiler_version: "2.1.0",
      },
      inspectionEngineVersion: "2.1.0",
    });
  });
});
