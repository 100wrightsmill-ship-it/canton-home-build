#!/usr/bin/env node
/**
 * Local-only row version tests. Uses an in-memory store.
 * Does not open Postgres, read .env files, or call production/staging APIs.
 */
import { assembleStateFromTables } from "../../src/db/assembleState.js";
import { computeDeltaOps } from "../../src/db/deltaApply.js";
import { createDbPersistQueue } from "../../src/db/dbPersistQueue.js";
import {
  applyVersionsToClientState,
  groupDeltaOps,
} from "../../src/db/rowVersions.js";
import { VERSIONED_TABLES } from "../../src/db/versionTables.js";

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

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function baseState(overrides = {}) {
  return {
    cp: "p1",
    projs: [{ id: "p1", name: "House", version: 1, changeOrders: [] }],
    phases: [{ id: "ph1", pid: "p1", name: "Phase", version: 1, status: "pending", progress: 0 }],
    tasks: [{ id: "t1", pid: "p1", title: "Task", version: 1, status: "open" }],
    pays: [],
    contacts: [
      {
        id: "c1",
        name: "Contractor",
        version: 1,
        pids: ["p1"],
        scopes: [],
        docs: [],
        pmts: [
          {
            id: "pmt1",
            version: 1,
            num: 1,
            amt: 1000,
            due: "2026-01-01",
            milestone: "Deposit",
            status: "pending",
            receiptDocId: "",
            scopeId: "",
          },
        ],
      },
    ],
    docs: [],
    folders: [{ id: "f1", name: "Folder", key: "folder", version: 1 }],
    orders: [],
    msgs: [],
    notifs: [],
    ...overrides,
  };
}

class MemoryDb {
  constructor() {
    this.rows = new Map();
  }

  key(table, id) {
    return `${table}:${id}`;
  }

  seedFromState(state) {
    const put = (table, id, version, data = {}) => {
      this.rows.set(this.key(table, id), {
        table,
        id,
        version,
        deleted_at: null,
        data: clone(data),
      });
    };
    put("projects", "p1", state.projs[0].version, state.projs[0]);
    put("phases", "ph1", state.phases[0].version, state.phases[0]);
    put("tasks", "t1", state.tasks[0].version, state.tasks[0]);
    put("contacts", "c1", state.contacts[0].version, state.contacts[0]);
    put("payment_schedules", "pmt1", state.contacts[0].pmts[0].version, state.contacts[0].pmts[0]);
    put("document_folders", "f1", state.folders[0].version, state.folders[0]);
    for (const py of state.pays || []) put("pays", py.id, py.version, py);
    for (const d of state.contacts[0].docs || []) put("documents", d.id, d.version, d);
  }

  get(table, id) {
    return this.rows.get(this.key(table, id));
  }

  applyOp(op) {
    if (op.op === "insert") {
      const id = op.row.id;
      const existing = this.get(op.table, id);
      if (existing?.deleted_at) {
        if (op.expectedVersion == null) {
          const err = new Error("Please refresh this page before saving again. This tab is missing record versions.");
          err.code = "REFRESH_REQUIRED";
          throw err;
        }
        if (existing.version !== op.expectedVersion) {
          const err = new Error(`Version conflict: ${op.table}.${id}`);
          err.code = "VERSION_CONFLICT";
          err.table = op.table;
          err.id = id;
          throw err;
        }
        existing.deleted_at = null;
        existing.version += 1;
        existing.data = clone(op.row);
        return { table: op.table, id, version: existing.version };
      }
      const version = 1;
      this.rows.set(this.key(op.table, id), {
        table: op.table,
        id,
        version,
        deleted_at: null,
        data: clone(op.row),
      });
      return { table: op.table, id, version };
    }

    if (op.op === "update" || op.op === "soft_delete") {
      if (VERSIONED_TABLES.includes(op.table) && op.expectedVersion == null) {
        const err = new Error("Please refresh this page before saving again. This tab is missing record versions.");
        err.code = "REFRESH_REQUIRED";
        throw err;
      }
      const existing = this.get(op.table, op.id);
      if (!existing || existing.deleted_at) {
        const err = new Error(`Version conflict: ${op.table}.${op.id}`);
        err.code = "VERSION_CONFLICT";
        err.table = op.table;
        err.id = op.id;
        throw err;
      }
      if (VERSIONED_TABLES.includes(op.table) && existing.version !== op.expectedVersion) {
        const err = new Error(`Version conflict: ${op.table}.${op.id}`);
        err.code = "VERSION_CONFLICT";
        err.table = op.table;
        err.id = op.id;
        throw err;
      }
      existing.version += 1;
      if (op.op === "soft_delete") existing.deleted_at = "now";
      else existing.data = clone(op.row);
      return { table: op.table, id: op.id, version: existing.version };
    }

    throw new Error(`Unknown op ${op.op}`);
  }

  applyDelta(before, after) {
    const ops = computeDeltaOps(before, after);
    if (
      ops.some(
        (op) =>
          VERSIONED_TABLES.includes(op.table) &&
          op.op !== "insert" &&
          op.expectedVersion == null,
      )
    ) {
      const err = new Error("Please refresh this page before saving again. This tab is missing record versions.");
      err.code = "REFRESH_REQUIRED";
      err.body = { code: "REFRESH_REQUIRED" };
      throw err;
    }

    const groups = groupDeltaOps(ops, before, after);
    const applied = [];
    const conflicts = [];
    for (const group of groups) {
      const snapshot = new Map([...this.rows.entries()].map(([k, v]) => [k, clone(v)]));
      try {
        for (const op of group.ops) applied.push(this.applyOp(op));
      } catch (e) {
        this.rows = snapshot;
        if (e.code === "REFRESH_REQUIRED") {
          e.body = { code: "REFRESH_REQUIRED" };
          throw e;
        }
        if (e.code === "VERSION_CONFLICT") {
          conflicts.push({
            groupKey: group.key,
            table: e.table,
            id: e.id,
            error: e.message,
            ops: group.ops,
          });
          continue;
        }
        throw e;
      }
    }

    if (conflicts.length) {
      const err = new Error(`Version conflict: ${conflicts[0].table}.${conflicts[0].id}`);
      err.code = "VERSION_CONFLICT";
      err.body = { code: "VERSION_CONFLICT", applied, conflicts };
      throw err;
    }
    return { ok: true, ops, applied, conflicts: [] };
  }
}

async function main() {
  console.log("TEST DATABASE: in-memory MemoryDb (no Postgres, no .env, no production/staging URL)");

  console.log("\nassembleState loads payment and document versions");
  {
    const state = assembleStateFromTables({
      projects: [{ id: "p1", name: "House", version: 4 }],
      contacts: [{ id: "c1", name: "C", version: 2 }],
      contact_projects: [{ contact_id: "c1", project_id: "p1" }],
      payment_schedules: [
        {
          id: "pmt1",
          contact_id: "c1",
          project_id: "p1",
          version: 3,
          payment_num: 1,
          amount: 10,
        },
      ],
      documents: [
        {
          id: "d1",
          project_id: "p1",
          contact_id: "c1",
          name: "Receipt",
          version: 5,
        },
      ],
      phases: [{ id: "ph1", project_id: "p1", name: "P", version: 6 }],
      tasks: [{ id: "t1", project_id: "p1", title: "T", version: 7 }],
      pays: [],
      document_folders: [{ id: "f1", name: "F", folder_key: "f", version: 8 }],
      messages: [],
      notifications: [],
      material_orders: [],
    });
    assert(state.contacts[0].pmts[0].version === 3, "payment schedule version loaded");
    assert(state.contacts[0].docs[0].version === 5, "document version loaded");
    assert(state.phases[0].version === 6, "phase version loaded");
    assert(state.tasks[0].version === 7, "task version loaded");
    assert(state.folders[0].version === 8, "folder version loaded");
  }

  console.log("\ncomputeDeltaOps sends the real expected version");
  {
    const before = baseState();
    before.contacts[0].pmts[0].version = 3;
    const after = clone(before);
    after.contacts[0].pmts[0].status = "paid";
    const ops = computeDeltaOps(before, after);
    const op = ops.find((o) => o.table === "payment_schedules");
    assert(op?.expectedVersion === 3, "payment update sends version 3");
  }

  console.log("\nmissing versions are not defaulted to 1");
  {
    const before = baseState();
    delete before.contacts[0].pmts[0].version;
    const after = clone(before);
    after.contacts[0].pmts[0].status = "paid";
    const ops = computeDeltaOps(before, after);
    const op = ops.find((o) => o.table === "payment_schedules");
    assert(op?.expectedVersion == null, "missing payment version stays missing");
  }

  console.log("\nedit the same payment twice in a row");
  {
    const db = new MemoryDb();
    let state = baseState();
    db.seedFromState(state);
    const first = clone(state);
    first.contacts[0].pmts[0].status = "paid";
    const r1 = db.applyDelta(state, first);
    state = applyVersionsToClientState(first, r1.applied);
    assert(state.contacts[0].pmts[0].version === 2, "first save returns version 2");
    const second = clone(state);
    second.contacts[0].pmts[0].notes = "paid by check";
    const r2 = db.applyDelta(state, second);
    state = applyVersionsToClientState(second, r2.applied);
    assert(state.contacts[0].pmts[0].version === 3, "second save of same row succeeds");
    assert(db.get("payment_schedules", "pmt1").version === 3, "db version is 3");
  }

  console.log("\nedit a row that starts at version 3");
  {
    const db = new MemoryDb();
    const state = baseState();
    state.contacts[0].pmts[0].version = 3;
    db.seedFromState(state);
    const after = clone(state);
    after.contacts[0].pmts[0].status = "paid";
    const result = db.applyDelta(state, after);
    assert(result.applied[0].version === 4, "save from version 3 succeeds and returns 4");
  }

  console.log("\nreal conflict is still rejected");
  {
    const db = new MemoryDb();
    const state = baseState();
    db.seedFromState(state);
    const other = clone(state);
    other.contacts[0].pmts[0].status = "paid";
    db.applyDelta(state, other);
    let conflict = false;
    try {
      const stale = clone(state);
      stale.contacts[0].pmts[0].notes = "stale";
      db.applyDelta(state, stale);
    } catch (e) {
      conflict = e.code === "VERSION_CONFLICT";
    }
    assert(conflict, "stale version is a real conflict");
    assert(db.get("payment_schedules", "pmt1").data.status === "paid", "winning save kept");
  }

  console.log("\nquick second edit while first save is still running");
  {
    const db = new MemoryDb();
    const s0 = baseState();
    db.seedFromState(s0);
    let releaseFirst;
    const firstGate = new Promise((r) => {
      releaseFirst = r;
    });
    let calls = 0;
    const seenVersions = [];
    const q = createDbPersistQueue({
      applyDelta: async (before, after) => {
        calls += 1;
        const ops = computeDeltaOps(before, after);
        const pmtOp = ops.find((o) => o.table === "payment_schedules");
        if (pmtOp) seenVersions.push(pmtOp.expectedVersion);
        if (calls === 1) await firstGate;
        return db.applyDelta(before, after);
      },
    });
    q.setBaseline(clone(s0));
    const s1 = clone(s0);
    s1.contacts[0].pmts[0].status = "paid";
    q.schedule(s1);
    await sleep(10);
    const s2 = clone(s1);
    s2.contacts[0].pmts[0].notes = "second edit while saving";
    q.schedule(s2);
    releaseFirst();
    await q.flush();
    await sleep(20);
    assert(calls === 2, "second edit saved after first save finished");
    assert(seenVersions[0] === 1, "first save sent version 1");
    assert(seenVersions[1] === 2, "queued save used version 2 from the first save");
    assert(db.get("payment_schedules", "pmt1").data.notes === "second edit while saving", "second edit reached the store");
    assert(db.get("payment_schedules", "pmt1").version === 3, "two successful saves end at version 3");
  }

  console.log("\napplyVersions updates only version numbers");
  {
    const current = baseState();
    current.contacts[0].pmts[0].notes = "typed while saving";
    current.contacts[0].pmts[0].version = 1;
    const patched = applyVersionsToClientState(current, [
      { table: "payment_schedules", id: "pmt1", version: 2 },
    ]);
    assert(patched.contacts[0].pmts[0].version === 2, "version patched");
    assert(patched.contacts[0].pmts[0].notes === "typed while saving", "in-flight edit kept");
  }

  console.log("\npayment group conflict saves nothing from that group");
  {
    const db = new MemoryDb();
    const state = baseState();
    state.pays = [
      {
        id: "pay1",
        version: 1,
        pid: "p1",
        amt: 50,
        pmtId: "pmt1",
        receiptDocId: "",
        status: "pending",
      },
    ];
    db.seedFromState(state);
    db.rows.set("pays:pay1", {
      table: "pays",
      id: "pay1",
      version: 1,
      deleted_at: null,
      data: clone(state.pays[0]),
    });

    const winner = clone(state);
    winner.contacts[0].pmts[0].status = "paid";
    db.applyDelta(state, winner);

    const local = clone(state);
    local.contacts[0].pmts[0].receiptDocId = "d-receipt";
    local.contacts[0].docs = [
      {
        id: "d-receipt",
        version: 1,
        pid: "p1",
        name: "Receipt",
        pmtId: "pmt1",
        kind: "receipt",
      },
    ];
    local.pays[0].receiptDocId = "d-receipt";
    local.tasks[0].status = "done";

    let body = null;
    try {
      db.applyDelta(state, local);
    } catch (e) {
      body = e.body;
    }
    assert(body?.code === "VERSION_CONFLICT", "payment group conflict reported");
    assert(db.get("payment_schedules", "pmt1").data.status === "paid", "conflicted payment kept cloud value");
    assert(!db.get("documents", "d-receipt"), "receipt document from conflicted group was not inserted");
    assert(db.get("pays", "pay1").version === 1, "linked pay from conflicted group was not updated");
    assert(db.get("tasks", "t1").data.status === "done", "unrelated task still saved");
  }

  console.log("\nqueue isolates a conflicted payment group and still saves other rows");
  {
    const db = new MemoryDb();
    const s0 = baseState();
    db.seedFromState(s0);
    const winner = clone(s0);
    winner.contacts[0].pmts[0].status = "paid";
    db.applyDelta(s0, winner);

    const errors = [];
    const q = createDbPersistQueue({
      applyDelta: async (before, after) => db.applyDelta(before, after),
      onError: (err) => errors.push(err),
    });
    q.setBaseline(clone(s0));
    const conflicted = clone(s0);
    conflicted.contacts[0].pmts[0].receiptDocId = "d-receipt";
    q.schedule(conflicted);
    await q.flush();
    await sleep(20);
    assert(errors[0]?.code === "VERSION_CONFLICT", "queue reports conflict");

    const later = clone(conflicted);
    later.tasks[0].status = "done";
    q.schedule(later);
    await q.flush();
    await sleep(20);
    assert(db.get("tasks", "t1").data.status === "done", "later unrelated save succeeds");
    assert(db.get("payment_schedules", "pmt1").data.receiptDocId !== "d-receipt", "conflicted receipt link still not saved");
  }

  console.log("\nsoft delete of a row at version 3");
  {
    const db = new MemoryDb();
    const state = baseState();
    state.contacts[0].pmts[0].version = 3;
    db.seedFromState(state);
    const after = clone(state);
    after.contacts[0].pmts = [];
    const ops = computeDeltaOps(state, after);
    const del = ops.find((o) => o.op === "soft_delete" && o.table === "payment_schedules");
    assert(del?.expectedVersion === 3, "soft delete sends version 3");
    const result = db.applyDelta(state, after);
    assert(result.ok, "soft delete at version 3 succeeds");
    assert(db.get("payment_schedules", "pmt1").deleted_at, "row is soft-deleted");
    assert(db.get("payment_schedules", "pmt1").version === 4, "soft delete increments version");
  }

  console.log("\nrestore uses version check");
  {
    const db = new MemoryDb();
    const state = baseState();
    state.contacts[0].pmts[0].version = 3;
    db.seedFromState(state);
    const deleted = clone(state);
    deleted.contacts[0].pmts = [];
    db.applyDelta(state, deleted);
    const restored = clone(state);
    restored.contacts[0].pmts[0].version = 4;
    restored.contacts[0].pmts[0].status = "pending";
    const result = db.applyDelta(deleted, restored);
    assert(result.applied.some((a) => a.table === "payment_schedules"), "restore applied");
    assert(!db.get("payment_schedules", "pmt1").deleted_at, "row restored");
    assert(db.get("payment_schedules", "pmt1").version === 5, "restore increments version");
  }

  console.log("\nold tab missing versions requires refresh");
  {
    const db = new MemoryDb();
    const state = baseState();
    db.seedFromState(state);
    const before = clone(state);
    delete before.contacts[0].pmts[0].version;
    const after = clone(before);
    after.contacts[0].pmts[0].status = "paid";
    let refresh = false;
    try {
      db.applyDelta(before, after);
    } catch (e) {
      refresh = e.code === "REFRESH_REQUIRED";
    }
    assert(refresh, "missing versions return REFRESH_REQUIRED");
    assert(db.get("payment_schedules", "pmt1").version === 1, "refresh-required save wrote nothing");
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
