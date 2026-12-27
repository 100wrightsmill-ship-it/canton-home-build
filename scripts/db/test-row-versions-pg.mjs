#!/usr/bin/env node
/**
 * Real Postgres-engine tests for row versions.
 * Uses throwaway in-process PGlite. Never reads .env files or remote DB URLs.
 */
import { readFileSync } from "fs";
import { PGlite } from "@electric-sql/pglite";
import { createDbHandler } from "../shared/dbHandler.mjs";
import { setActiveSchema } from "../../src/db/schemaContext.js";
import { PRODUCTION_SCHEMA } from "../../src/db/schemaConfig.js";
import { createDbPersistQueue } from "../../src/db/dbPersistQueue.js";
import { applyVersionsToClientState } from "../../src/db/rowVersions.js";
import { VERSIONED_TABLES } from "../../src/db/versionTables.js";
function productionSnapshot(state) {
  return {
    projs: state.projs,
    phases: state.phases,
    tasks: state.tasks,
    pays: state.pays,
    contacts: state.contacts,
    docs: state.docs,
    folders: state.folders,
    orders: state.orders,
    msgs: state.msgs,
    notifs: state.notifs,
    cp: state.cp,
  };
}

const FORBIDDEN_ENV = [
  "PRODUCTION_DATABASE_URL",
  "PRODUCTION_DATABASE_POOLER_URL",
  "STAGING_DATABASE_URL",
];

let passed = 0;
let failed = 0;

function assert(cond, msg) {
  if (cond) {
    passed += 1;
    console.log("  ✓", msg);
  } else {
    failed += 1;
    console.error("  ✗", msg);
  }
}

function clone(o) {
  return JSON.parse(JSON.stringify(o));
}

function assertSafeTestTarget() {
  for (const key of FORBIDDEN_ENV) {
    if (process.env[key]) {
      throw new Error(`Refusing to run: ${key} is set in the environment`);
    }
  }
  console.log("TEST DATABASE: throwaway in-process PGlite (local Postgres engine)");
  console.log("CONNECTION: memory://pglite/cc_production-row-version-test");
  console.log("REMOTE URLS: none. .env files are not loaded.");
}

function createPglitePool(db) {
  return {
    async connect() {
      return {
        async query(sql, params = []) {
          const result = await db.query(sql, params);
          return {
            rows: result.rows || [],
            rowCount: result.affectedRows ?? result.rows?.length ?? 0,
          };
        },
        release() {},
      };
    },
  };
}

function invoke(handler, method, path, body) {
  return new Promise((resolve, reject) => {
    const req = {
      method,
      url: path,
      async *[Symbol.asyncIterator]() {
        if (body != null) yield Buffer.from(JSON.stringify(body));
      },
    };
    const res = {
      statusCode: 200,
      writeHead(status) {
        this.statusCode = status;
      },
      end(data) {
        try {
          resolve({ status: this.statusCode, body: JSON.parse(data || "{}") });
        } catch (e) {
          reject(e);
        }
      },
    };
    Promise.resolve(handler(req, res, { urlPath: path })).catch(reject);
  });
}

async function applyDeltaViaHandler(handler, before, after) {
  const { status, body } = await invoke(handler, "POST", "/api/delta", { before, after });
  if (status !== 200 || !body.ok) {
    const err = new Error(body.error || `delta failed (${status})`);
    err.code = body.code;
    err.status = status;
    err.body = body;
    throw err;
  }
  return body;
}

async function fetchState(handler) {
  const { status, body } = await invoke(handler, "GET", "/api/state");
  if (status !== 200 || !body.ok) throw new Error(body.error || "state load failed");
  return productionSnapshot(body.state);
}

async function seed(db) {
  await db.exec(`
    INSERT INTO cc_production.projects (id, name, version) VALUES ('p1', 'Test House', 1);
    INSERT INTO cc_production.project_change_orders (id, project_id, title, version)
      VALUES ('co1', 'p1', 'CO', 1);
    INSERT INTO cc_production.phases (id, project_id, name, version)
      VALUES ('ph1', 'p1', 'Phase', 1);
    INSERT INTO cc_production.phase_materials (id, phase_id, name, version)
      VALUES ('pm1', 'ph1', 'Tile', 1);
    INSERT INTO cc_production.phase_checklists (id, phase_id, name, version)
      VALUES ('pcl1', 'ph1', 'Phase list', 1);
    INSERT INTO cc_production.phase_checklist_items (id, checklist_id, item_text, version)
      VALUES ('pci1', 'pcl1', 'Check tile', 1);
    INSERT INTO cc_production.tasks (id, project_id, phase_id, title, version)
      VALUES ('t1', 'p1', 'ph1', 'Task', 1);
    INSERT INTO cc_production.contacts (id, name, version) VALUES ('c1', 'Contractor', 1);
    INSERT INTO cc_production.contact_projects (contact_id, project_id) VALUES ('c1', 'p1');
    INSERT INTO cc_production.scopes (id, contact_id, project_id, phase_id, title, version)
      VALUES ('sc1', 'c1', 'p1', 'ph1', 'Scope', 1);
    INSERT INTO cc_production.scope_stages (id, scope_id, name, version)
      VALUES ('sg1', 'sc1', 'Stage', 1);
    INSERT INTO cc_production.scope_checklists (id, scope_id, name, version)
      VALUES ('scl1', 'sc1', 'Scope list', 1);
    INSERT INTO cc_production.scope_checklist_items (id, checklist_id, item_text, version)
      VALUES ('sci1', 'scl1', 'Check scope', 1);
    INSERT INTO cc_production.scope_payment_plans (id, scope_id, plan_index, amount, notes, version)
      VALUES ('plan1', 'sc1', 0, 100, 'plan', 1);
    INSERT INTO cc_production.payment_schedules
      (id, contact_id, project_id, scope_id, payment_num, amount, status, version)
      VALUES ('pmt1', 'c1', 'p1', 'sc1', 1, 1000, 'pending', 2);
    INSERT INTO cc_production.pays
      (id, project_id, amount, payment_schedule_id, notes, version)
      VALUES ('pay1', 'p1', 50, 'pmt1', 'linked', 1);
    INSERT INTO cc_production.document_folders (id, name, folder_key, version)
      VALUES ('f1', 'Folder', 'folder', 1);
    INSERT INTO cc_production.documents
      (id, project_id, name, storage_path, notes, version)
      VALUES ('d-existing', 'p1', 'Existing', 'p1/d-existing/file.txt', 'keep', 1);
    INSERT INTO cc_production.messages (id, project_id, sender, body, version)
      VALUES ('m1', 'p1', 'dani', 'hello', 1);
    INSERT INTO cc_production.notifications (id, project_id, type, message, version)
      VALUES ('n1', 'p1', 'info', 'note', 1);
    INSERT INTO cc_production.material_orders (id, project_id, order_num, status, version)
      VALUES ('o1', 'p1', 'MO-1', 'open', 1);
    INSERT INTO cc_production.material_order_items (id, order_id, item_index, name, version)
      VALUES ('oi1', 'o1', 0, 'Item', 1);
  `);
}

async function queryOne(db, sql, params = []) {
  const { rows } = await db.query(sql, params);
  return rows[0] || null;
}

function mutateEveryVersionedTable(state) {
  const next = clone(state);
  next.projs[0].name = "Test House Edited";
  next.projs[0].changeOrders[0].title = "CO Edited";
  next.phases[0].name = "Phase Edited";
  next.phases[0].materials[0].name = "Tile Edited";
  next.phases[0].checklists[0].name = "Phase list Edited";
  next.phases[0].checklists[0].items[0].t = "Check tile edited";
  next.tasks[0].title = "Task Edited";
  next.contacts[0].name = "Contractor Edited";
  next.contacts[0].scopes[0].title = "Scope Edited";
  next.contacts[0].scopes[0].stages[0].name = "Stage Edited";
  next.contacts[0].scopes[0].checklists[0].name = "Scope list Edited";
  next.contacts[0].scopes[0].checklists[0].items[0].t = "Check scope edited";
  next.contacts[0].scopes[0].paymentPlan[0].notes = "plan edited";
  next.contacts[0].pmts[0].notes = "payment edited";
  next.pays[0].notes = "linked edited";
  next.folders[0].name = "Folder Edited";
  next.docs[0].notes = "keep edited";
  next.msgs[0].text = "hello edited";
  next.notifs[0].msg = "note edited";
  next.orders[0].status = "ordered";
  next.orders[0].items[0].name = "Item Edited";
  return next;
}

async function main() {
  assertSafeTestTarget();
  setActiveSchema(PRODUCTION_SCHEMA);

  const db = new PGlite();
  const schemaSql = readFileSync(
    new URL("../../supabase/migrations/production/001_cc_production_schema.sql", import.meta.url),
    "utf8",
  );
  await db.exec(schemaSql);
  const trigger = await queryOne(
    db,
    `SELECT tgname FROM pg_trigger WHERE tgname = 'trg_payment_schedules_version'`,
  );
  assert(Boolean(trigger), "real set_row_version trigger exists on payment_schedules");

  await seed(db);

  const storage = {
    uploadObject: async () => {},
    fetchObject: async () => ({ buffer: Buffer.from(""), contentType: "text/plain" }),
    deleteObject: async () => {},
  };
  const handler = createDbHandler(createPglitePool(db), {
    mode: "production-db",
    storage,
  });

  console.log("\nload payment_schedules at version 2, attach receipt, save to version 3");
  {
    const before = await fetchState(handler);
    assert(before.contacts[0].pmts[0].version === 2, "loaded payment version is 2");
    const after = clone(before);
    after.contacts[0].docs.push({
      id: "d-receipt",
      version: 1,
      pid: "p1",
      name: "Receipt",
      type: "image/jpeg",
      storagePath: "p1/d-receipt/receipt.jpg",
      pmtId: "pmt1",
      kind: "receipt",
    });
    after.contacts[0].pmts[0].receiptDocId = "d-receipt";
    after.pays[0].receiptDocId = "d-receipt";

    const q = createDbPersistQueue({
      applyDelta: (b, a) => applyDeltaViaHandler(handler, b, a),
    });
    q.setBaseline(clone(before));
    let saved = null;
    q.schedule(after);
    await q.flush();
    saved = q.getLastSavedSnap();
    const pmt = await queryOne(
      db,
      `SELECT version, receipt_doc_id FROM cc_production.payment_schedules WHERE id = 'pmt1'`,
    );
    const doc = await queryOne(
      db,
      `SELECT id, payment_schedule_id FROM cc_production.documents WHERE id = 'd-receipt'`,
    );
    assert(pmt?.version === 3, "receipt attach saved payment as version 3");
    assert(pmt?.receipt_doc_id === "d-receipt", "receipt link saved");
    assert(doc?.payment_schedule_id === "pmt1", "receipt document row saved");
    assert(saved.contacts[0].pmts[0].version === 3, "queue baseline took version 3");
  }

  console.log("\nedit the same payment twice in a row");
  {
    const before = await fetchState(handler);
    const first = clone(before);
    first.contacts[0].pmts[0].status = "paid";
    const r1 = await applyDeltaViaHandler(handler, before, first);
    const mid = applyVersionsToClientState(first, r1.applied);
    const second = clone(mid);
    second.contacts[0].pmts[0].notes = "second edit";
    const r2 = await applyDeltaViaHandler(handler, mid, second);
    const pmt = await queryOne(
      db,
      `SELECT version, status, notes FROM cc_production.payment_schedules WHERE id = 'pmt1'`,
    );
    assert(r1.applied.some((a) => a.table === "payment_schedules" && a.version === 4), "first edit returned version 4");
    assert(pmt?.version === 5, "second edit saved and became version 5");
    assert(pmt?.notes === "second edit", "second edit persisted");
  }

  console.log("\nreal payment-group conflict saves nothing from the group; unrelated document saves");
  {
    const before = await fetchState(handler);
    await db.query(
      `UPDATE cc_production.payment_schedules SET notes = 'cloud newer' WHERE id = 'pmt1'`,
    );
    const after = clone(before);
    after.contacts[0].pmts[0].notes = "local conflict edit";
    after.contacts[0].docs = after.contacts[0].docs.map((d) =>
      d.id === "d-receipt" ? { ...d, notes: "receipt changed" } : d,
    );
    after.pays[0].notes = "pay changed in group";
    after.docs.push({
      id: "d-unrelated",
      version: 1,
      pid: "p1",
      name: "Unrelated",
      type: "text/plain",
      storagePath: "p1/d-unrelated/note.txt",
      notes: "solo",
      kind: "general",
    });

    let conflictBody = null;
    const q = createDbPersistQueue({
      applyDelta: (b, a) => applyDeltaViaHandler(handler, b, a),
      onError: (err) => {
        conflictBody = err.body;
      },
    });
    q.setBaseline(clone(before));
    q.schedule(after);
    await q.flush();

    const pmt = await queryOne(
      db,
      `SELECT notes, receipt_doc_id FROM cc_production.payment_schedules WHERE id = 'pmt1'`,
    );
    const receipt = await queryOne(
      db,
      `SELECT notes FROM cc_production.documents WHERE id = 'd-receipt'`,
    );
    const pay = await queryOne(db, `SELECT notes FROM cc_production.pays WHERE id = 'pay1'`);
    const unrelated = await queryOne(
      db,
      `SELECT id FROM cc_production.documents WHERE id = 'd-unrelated'`,
    );
    assert(conflictBody?.code === "VERSION_CONFLICT", "handler returned a real conflict");
    assert(pmt?.notes === "cloud newer", "conflicted payment kept the cloud value");
    assert(receipt?.notes !== "receipt changed", "receipt doc in the group was not saved");
    assert(pay?.notes !== "pay changed in group", "linked pay in the group was not saved");
    assert(unrelated?.id === "d-unrelated", "unrelated new document was saved");
  }

  console.log("\nsoft delete and restore of a row at version 3");
  {
    await db.query(`UPDATE cc_production.tasks SET title = 'Task v2' WHERE id = 't1'`);
    await db.query(`UPDATE cc_production.tasks SET title = 'Task v3' WHERE id = 't1'`);
    const loaded = await fetchState(handler);
    assert(loaded.tasks[0].version === 3, "task loaded at version 3");

    const deleted = clone(loaded);
    deleted.tasks = [];
    const del = await applyDeltaViaHandler(handler, loaded, deleted);
    const gone = await queryOne(
      db,
      `SELECT version, deleted_at FROM cc_production.tasks WHERE id = 't1'`,
    );
    assert(Boolean(gone?.deleted_at), "task soft-deleted");
    assert(gone?.version === 4, "soft delete incremented version 3 → 4");

    const restored = clone(deleted);
    restored.tasks = [{ ...loaded.tasks[0], version: gone.version, title: "Task restored" }];
    const rest = await applyDeltaViaHandler(handler, deleted, restored);
    const back = await queryOne(
      db,
      `SELECT version, deleted_at, title FROM cc_production.tasks WHERE id = 't1'`,
    );
    assert(!back?.deleted_at, "task restored");
    assert(back?.version === 5, "restore incremented version 4 → 5");
    assert(back?.title === "Task restored", "restore wrote the restored fields");
    assert(del.applied.some((a) => a.table === "tasks"), "delete returned applied task");
    assert(rest.applied.some((a) => a.table === "tasks" && a.version === 5), "restore returned version 5");
  }

  console.log("\nload and save a row from every VERSIONED_TABLES table");
  {
    const before = await fetchState(handler);
    const loadedTables = {
      projects: before.projs[0]?.version,
      project_change_orders: before.projs[0]?.changeOrders[0]?.version,
      phases: before.phases[0]?.version,
      phase_materials: before.phases[0]?.materials[0]?.version,
      phase_checklists: before.phases[0]?.checklists[0]?.version,
      phase_checklist_items: before.phases[0]?.checklists[0]?.items[0]?.version,
      tasks: before.tasks[0]?.version,
      contacts: before.contacts[0]?.version,
      scopes: before.contacts[0]?.scopes[0]?.version,
      scope_stages: before.contacts[0]?.scopes[0]?.stages[0]?.version,
      scope_checklists: before.contacts[0]?.scopes[0]?.checklists[0]?.version,
      scope_checklist_items: before.contacts[0]?.scopes[0]?.checklists[0]?.items[0]?.version,
      scope_payment_plans: before.contacts[0]?.scopes[0]?.paymentPlan[0]?.version,
      payment_schedules: before.contacts[0]?.pmts[0]?.version,
      pays: before.pays[0]?.version,
      document_folders: before.folders[0]?.version,
      documents: before.docs[0]?.version,
      messages: before.msgs[0]?.version,
      notifications: before.notifs[0]?.version,
      material_orders: before.orders[0]?.version,
      material_order_items: before.orders[0]?.items[0]?.version,
    };
    for (const table of VERSIONED_TABLES) {
      assert(loadedTables[table] != null, `loaded version for ${table}`);
    }

    const after = mutateEveryVersionedTable(before);
    const result = await applyDeltaViaHandler(handler, before, after);
    const savedTables = new Set((result.applied || []).map((a) => a.table));
    for (const table of VERSIONED_TABLES) {
      assert(savedTables.has(table), `saved ${table} through /api/delta`);
    }

    const reloaded = await fetchState(handler);
    assert(reloaded.projs[0].name === "Test House Edited", "project edit reloaded");
    assert(reloaded.phases[0].materials[0].name === "Tile Edited", "phase material edit reloaded");
    assert(reloaded.contacts[0].scopes[0].paymentPlan[0].notes === "plan edited", "payment plan edit reloaded");
    assert(reloaded.orders[0].items[0].name === "Item Edited", "order item edit reloaded");
    assert(reloaded.tasks[0].version === 6, "task version continued after restore");
  }

  await db.close();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
