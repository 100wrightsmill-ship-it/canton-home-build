/**
 * Client-side row version helpers.
 * Versions are DB metadata: load them, send them, and patch only the numbers after save.
 */

import { VERSIONED_TABLES } from "./versionTables.js";

export function parseVersion(v) {
  const n = Number(v);
  if (Number.isFinite(n) && n >= 1) return Math.floor(n);
  return null;
}

function putVersion(map, table, id, version) {
  if (!id) return;
  map.set(`${table}:${id}`, parseVersion(version));
}

/** Walk a client snapshot and record each versioned row's version (or null if missing). */
export function collectVersionsFromState(state) {
  const map = new Map();
  if (!state) return map;

  for (const p of state.projs ?? []) {
    putVersion(map, "projects", p.id, p.version);
    for (const co of p.changeOrders ?? []) {
      putVersion(map, "project_change_orders", co.id, co.version);
    }
  }

  for (const ph of state.phases ?? []) {
    putVersion(map, "phases", ph.id, ph.version);
    for (const cl of ph.checklists ?? []) {
      putVersion(map, "phase_checklists", cl.id, cl.version);
      for (const ci of cl.items ?? []) {
        putVersion(map, "phase_checklist_items", ci.id, ci.version);
      }
    }
    for (const m of ph.materials ?? []) {
      putVersion(map, "phase_materials", m.id, m.version);
    }
  }

  for (const t of state.tasks ?? []) putVersion(map, "tasks", t.id, t.version);

  for (const c of state.contacts ?? []) {
    putVersion(map, "contacts", c.id, c.version);
    for (const sc of c.scopes ?? []) {
      putVersion(map, "scopes", sc.id, sc.version);
      for (const sg of sc.stages ?? []) putVersion(map, "scope_stages", sg.id, sg.version);
      for (const cl of sc.checklists ?? []) {
        putVersion(map, "scope_checklists", cl.id, cl.version);
        for (const ci of cl.items ?? []) {
          putVersion(map, "scope_checklist_items", ci.id, ci.version);
        }
      }
      for (let i = 0; i < (sc.paymentPlan ?? sc.pmtPlan ?? []).length; i++) {
        const plan = sc.paymentPlan?.[i] ?? sc.pmtPlan?.[i];
        const planId = plan.id ?? `${sc.id}_plan_${i}`;
        putVersion(map, "scope_payment_plans", planId, plan.version);
      }
    }
    for (const pmt of c.pmts ?? []) putVersion(map, "payment_schedules", pmt.id, pmt.version);
    for (const d of c.docs ?? []) putVersion(map, "documents", d.id, d.version);
  }

  for (const py of state.pays ?? []) putVersion(map, "pays", py.id, py.version);
  for (const f of state.folders ?? []) putVersion(map, "document_folders", f.id, f.version);
  for (const d of state.docs ?? []) putVersion(map, "documents", d.id, d.version);
  for (const m of state.msgs ?? []) putVersion(map, "messages", m.id, m.version);
  for (const n of state.notifs ?? []) putVersion(map, "notifications", n.id, n.version);
  for (const o of state.orders ?? []) {
    putVersion(map, "material_orders", o.id, o.version);
    (o.items ?? []).forEach((item, i) => {
      putVersion(map, "material_order_items", item.id ?? `${o.id}_item_${i}`, item.version);
    });
  }

  return map;
}

export function lookupVersion(versionMap, table, id) {
  if (!VERSIONED_TABLES.includes(table)) return null;
  if (!versionMap?.has(`${table}:${id}`)) return null;
  return versionMap.get(`${table}:${id}`);
}

export function stateHasMissingVersions(state) {
  const map = collectVersionsFromState(state);
  for (const version of map.values()) {
    if (version == null) return true;
  }
  return false;
}

function appliedIndex(applied) {
  const map = new Map();
  for (const item of applied || []) {
    if (!item?.table || item.id == null || item.version == null) continue;
    map.set(`${item.table}:${item.id}`, item.version);
  }
  return map;
}

function withVersion(obj, version) {
  if (version == null || !obj) return obj;
  if (obj.version === version) return obj;
  return { ...obj, version };
}

function patchList(list, table, index) {
  if (!Array.isArray(list)) return list;
  let changed = false;
  const next = list.map((row) => {
    const version = index.get(`${table}:${row.id}`);
    const patched = withVersion(row, version);
    if (patched !== row) changed = true;
    return patched;
  });
  return changed ? next : list;
}

/** Copy new version numbers onto matching rows. Other fields stay as they are. */
export function applyVersionsToClientState(state, applied) {
  if (!state) return state;
  const index = appliedIndex(applied);
  if (index.size === 0) return state;

  const next = { ...state };

  if (Array.isArray(state.projs)) {
    next.projs = state.projs.map((p) => {
      let row = withVersion(p, index.get(`projects:${p.id}`));
      if (Array.isArray(p.changeOrders)) {
        const cos = p.changeOrders.map((co) =>
          withVersion(co, index.get(`project_change_orders:${co.id}`)),
        );
        if (cos.some((co, i) => co !== p.changeOrders[i])) {
          row = { ...row, changeOrders: cos };
        }
      }
      return row;
    });
  }

  if (Array.isArray(state.phases)) {
    next.phases = state.phases.map((ph) => {
      let row = withVersion(ph, index.get(`phases:${ph.id}`));
      if (Array.isArray(ph.checklists)) {
        const checklists = ph.checklists.map((cl) => {
          let clRow = withVersion(cl, index.get(`phase_checklists:${cl.id}`));
          if (Array.isArray(cl.items)) {
            const items = cl.items.map((ci) =>
              withVersion(ci, index.get(`phase_checklist_items:${ci.id}`)),
            );
            if (items.some((ci, i) => ci !== cl.items[i])) clRow = { ...clRow, items };
          }
          return clRow;
        });
        if (checklists.some((cl, i) => cl !== ph.checklists[i])) {
          row = { ...row, checklists };
        }
      }
      if (Array.isArray(ph.materials)) {
        const materials = ph.materials.map((m) =>
          withVersion(m, index.get(`phase_materials:${m.id}`)),
        );
        if (materials.some((m, i) => m !== ph.materials[i])) row = { ...row, materials };
      }
      return row;
    });
  }

  next.tasks = patchList(state.tasks, "tasks", index);
  next.pays = patchList(state.pays, "pays", index);
  next.docs = patchList(state.docs, "documents", index);
  next.folders = patchList(state.folders, "document_folders", index);
  next.msgs = patchList(state.msgs, "messages", index);
  next.notifs = patchList(state.notifs, "notifications", index);

  if (Array.isArray(state.orders)) {
    next.orders = state.orders.map((o) => {
      let row = withVersion(o, index.get(`material_orders:${o.id}`));
      if (Array.isArray(o.items)) {
        const items = o.items.map((item, i) =>
          withVersion(item, index.get(`material_order_items:${item.id ?? `${o.id}_item_${i}`}`)),
        );
        if (items.some((item, i) => item !== o.items[i])) row = { ...row, items };
      }
      return row;
    });
  }

  if (Array.isArray(state.contacts)) {
    next.contacts = state.contacts.map((c) => {
      let row = withVersion(c, index.get(`contacts:${c.id}`));
      if (Array.isArray(c.pmts)) {
        const pmts = c.pmts.map((pmt) =>
          withVersion(pmt, index.get(`payment_schedules:${pmt.id}`)),
        );
        if (pmts.some((pmt, i) => pmt !== c.pmts[i])) row = { ...row, pmts };
      }
      if (Array.isArray(c.docs)) {
        const docs = c.docs.map((d) => withVersion(d, index.get(`documents:${d.id}`)));
        if (docs.some((d, i) => d !== c.docs[i])) row = { ...row, docs };
      }
      if (Array.isArray(c.scopes)) {
        const scopes = c.scopes.map((sc) => {
          let scRow = withVersion(sc, index.get(`scopes:${sc.id}`));
          if (Array.isArray(sc.stages)) {
            const stages = sc.stages.map((sg) =>
              withVersion(sg, index.get(`scope_stages:${sg.id}`)),
            );
            if (stages.some((sg, i) => sg !== sc.stages[i])) scRow = { ...scRow, stages };
          }
          if (Array.isArray(sc.checklists)) {
            const checklists = sc.checklists.map((cl) => {
              let clRow = withVersion(cl, index.get(`scope_checklists:${cl.id}`));
              if (Array.isArray(cl.items)) {
                const items = cl.items.map((ci) =>
                  withVersion(ci, index.get(`scope_checklist_items:${ci.id}`)),
                );
                if (items.some((ci, i) => ci !== cl.items[i])) clRow = { ...clRow, items };
              }
              return clRow;
            });
            if (checklists.some((cl, i) => cl !== sc.checklists[i])) {
              scRow = { ...scRow, checklists };
            }
          }
          const plans = sc.paymentPlan ?? sc.pmtPlan;
          if (Array.isArray(plans)) {
            const nextPlans = plans.map((plan, i) =>
              withVersion(plan, index.get(`scope_payment_plans:${plan.id ?? `${sc.id}_plan_${i}`}`)),
            );
            if (nextPlans.some((plan, i) => plan !== plans[i])) {
              scRow = { ...scRow, paymentPlan: nextPlans };
            }
          }
          return scRow;
        });
        if (scopes.some((sc, i) => sc !== c.scopes[i])) row = { ...row, scopes };
      }
      return row;
    });
  }

  return next;
}

function findPayment(state, pmtId) {
  for (const c of state?.contacts ?? []) {
    const pmt = (c.pmts || []).find((p) => p.id === pmtId);
    if (pmt) return { contact: c, pmt };
  }
  return null;
}

function paymentGroupIds(state, pmtId) {
  const ids = {
    payment_schedules: new Set([pmtId]),
    pays: new Set(),
    documents: new Set(),
  };
  const found = findPayment(state, pmtId);
  if (found?.pmt?.receiptDocId) ids.documents.add(found.pmt.receiptDocId);
  for (const c of state?.contacts ?? []) {
    for (const d of c.docs ?? []) {
      if (d.pmtId === pmtId) ids.documents.add(d.id);
    }
  }
  for (const d of state?.docs ?? []) {
    if (d.pmtId === pmtId) ids.documents.add(d.id);
  }
  for (const py of state?.pays ?? []) {
    if (py.pmtId === pmtId) {
      ids.pays.add(py.id);
      if (py.receiptDocId) ids.documents.add(py.receiptDocId);
    }
  }
  return ids;
}

export function paymentGroupKey(pmtId) {
  return `payment:${pmtId}`;
}

export function groupKeyForOp(op, before, after) {
  const table = op.table;
  const id = op.id || op.row?.id;
  const row = op.row || {};

  const pmtFrom = (state) => {
    if (!state) return null;
    if (table === "payment_schedules") return id;
    if (table === "pays") {
      const pay = (state.pays || []).find((p) => p.id === id);
      return pay?.pmtId || row.payment_schedule_id || null;
    }
    if (table === "documents") {
      if (row.payment_schedule_id) return row.payment_schedule_id;
      for (const c of state.contacts ?? []) {
        const doc = (c.docs || []).find((d) => d.id === id);
        if (doc?.pmtId) return doc.pmtId;
        const pmt = (c.pmts || []).find((p) => p.receiptDocId === id);
        if (pmt) return pmt.id;
      }
      const top = (state.docs || []).find((d) => d.id === id);
      if (top?.pmtId) return top.pmtId;
      for (const py of state.pays ?? []) {
        if (py.receiptDocId === id && py.pmtId) return py.pmtId;
      }
    }
    return null;
  };

  const pmtId = pmtFrom(after) || pmtFrom(before);
  if (pmtId) return paymentGroupKey(pmtId);
  return `${table}:${id || `${op.contact_id}:${op.project_id}`}`;
}

export function groupDeltaOps(ops, before, after) {
  const groups = new Map();
  for (const op of ops || []) {
    const key = groupKeyForOp(op, before, after);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(op);
  }
  return [...groups.entries()].map(([key, groupOps]) => ({ key, ops: groupOps }));
}

function clone(v) {
  return JSON.parse(JSON.stringify(v));
}

/** Keep blocked payment/other groups from the last saved snapshot so they are not retried. */
export function maskBlockedGroups(savedSnap, currentSnap, blockedKeys) {
  if (!blockedKeys?.size) return currentSnap;
  const next = clone(currentSnap);

  for (const key of blockedKeys) {
    if (key.startsWith("payment:")) {
      const pmtId = key.slice("payment:".length);
      const savedIds = paymentGroupIds(savedSnap, pmtId);
      const currentIds = paymentGroupIds(currentSnap, pmtId);
      const docIds = new Set([...savedIds.documents, ...currentIds.documents]);
      const payIds = new Set([...savedIds.pays, ...currentIds.pays]);

      next.contacts = (next.contacts || []).map((c) => {
        const savedContact = (savedSnap.contacts || []).find((x) => x.id === c.id);
        const savedPmt = (savedContact?.pmts || []).find((p) => p.id === pmtId);
        let pmts = c.pmts || [];
        if (savedPmt) {
          pmts = pmts.some((p) => p.id === pmtId)
            ? pmts.map((p) => (p.id === pmtId ? clone(savedPmt) : p))
            : [...pmts, clone(savedPmt)];
        } else {
          pmts = pmts.filter((p) => p.id !== pmtId);
        }
        const docs = [
          ...(c.docs || []).filter((d) => !docIds.has(d.id) && d.pmtId !== pmtId),
          ...((savedContact?.docs || []).filter((d) => docIds.has(d.id) || d.pmtId === pmtId).map(clone)),
        ];
        return { ...c, pmts, docs };
      });

      next.pays = [
        ...(next.pays || []).filter((p) => !payIds.has(p.id) && p.pmtId !== pmtId),
        ...((savedSnap.pays || []).filter((p) => payIds.has(p.id) || p.pmtId === pmtId).map(clone)),
      ];
      next.docs = [
        ...(next.docs || []).filter((d) => !docIds.has(d.id) && d.pmtId !== pmtId),
        ...((savedSnap.docs || []).filter((d) => docIds.has(d.id) || d.pmtId === pmtId).map(clone)),
      ];
      continue;
    }

    const [table, id] = key.split(":");
    replaceRowInSnapshot(next, savedSnap, table, id);
  }

  return next;
}

function upsertById(list, row) {
  const arr = list || [];
  if (!row) return arr.filter((item) => item.id !== row?.id);
  return arr.some((item) => item.id === row.id)
    ? arr.map((item) => (item.id === row.id ? clone(row) : item))
    : [...arr, clone(row)];
}

function findNested(state, table, id) {
  if (table === "projects") return (state.projs || []).find((r) => r.id === id) || null;
  if (table === "project_change_orders") {
    for (const p of state.projs || []) {
      const row = (p.changeOrders || []).find((r) => r.id === id);
      if (row) return { parentId: p.id, row };
    }
  }
  if (table === "phases") return (state.phases || []).find((r) => r.id === id) || null;
  if (table === "phase_materials" || table === "phase_checklists" || table === "phase_checklist_items") {
    for (const ph of state.phases || []) {
      if (table === "phase_materials") {
        const row = (ph.materials || []).find((r) => r.id === id);
        if (row) return { parentId: ph.id, row };
      }
      for (const cl of ph.checklists || []) {
        if (table === "phase_checklists" && cl.id === id) return { parentId: ph.id, row: cl };
        if (table === "phase_checklist_items") {
          const row = (cl.items || []).find((r) => r.id === id);
          if (row) return { parentId: cl.id, phaseId: ph.id, row };
        }
      }
    }
  }
  if (table === "tasks") return (state.tasks || []).find((r) => r.id === id) || null;
  if (table === "contacts") return (state.contacts || []).find((r) => r.id === id) || null;
  if (table === "pays") return (state.pays || []).find((r) => r.id === id) || null;
  if (table === "document_folders") return (state.folders || []).find((r) => r.id === id) || null;
  if (table === "messages") return (state.msgs || []).find((r) => r.id === id) || null;
  if (table === "notifications") return (state.notifs || []).find((r) => r.id === id) || null;
  if (table === "material_orders") return (state.orders || []).find((r) => r.id === id) || null;
  if (table === "material_order_items") {
    for (const o of state.orders || []) {
      const row = (o.items || []).find((r) => r.id === id);
      if (row) return { parentId: o.id, row };
    }
  }
  if (table === "documents") {
    const top = (state.docs || []).find((r) => r.id === id);
    if (top) return top;
    for (const c of state.contacts || []) {
      const row = (c.docs || []).find((r) => r.id === id);
      if (row) return { contactId: c.id, row };
    }
  }
  if (table === "payment_schedules") {
    for (const c of state.contacts || []) {
      const row = (c.pmts || []).find((r) => r.id === id);
      if (row) return { contactId: c.id, row };
    }
  }
  for (const c of state.contacts || []) {
    for (const sc of c.scopes || []) {
      if (table === "scopes" && sc.id === id) return { contactId: c.id, row: sc };
      if (table === "scope_stages") {
        const row = (sc.stages || []).find((r) => r.id === id);
        if (row) return { contactId: c.id, scopeId: sc.id, row };
      }
      if (table === "scope_payment_plans") {
        const plans = sc.paymentPlan ?? sc.pmtPlan ?? [];
        const row = plans.find((r) => r.id === id);
        if (row) return { contactId: c.id, scopeId: sc.id, row };
      }
      for (const cl of sc.checklists || []) {
        if (table === "scope_checklists" && cl.id === id) {
          return { contactId: c.id, scopeId: sc.id, row: cl };
        }
        if (table === "scope_checklist_items") {
          const row = (cl.items || []).find((r) => r.id === id);
          if (row) return { contactId: c.id, scopeId: sc.id, checklistId: cl.id, row };
        }
      }
    }
  }
  return null;
}

function replaceRowInSnapshot(target, saved, table, id) {
  const found = findNested(saved, table, id);
  const savedRow = found?.row || (found && !found.row ? found : null);

  const drop = () => {
    if (table === "projects") target.projs = (target.projs || []).filter((r) => r.id !== id);
    if (table === "phases") target.phases = (target.phases || []).filter((r) => r.id !== id);
    if (table === "tasks") target.tasks = (target.tasks || []).filter((r) => r.id !== id);
    if (table === "contacts") target.contacts = (target.contacts || []).filter((r) => r.id !== id);
    if (table === "pays") target.pays = (target.pays || []).filter((r) => r.id !== id);
    if (table === "document_folders") target.folders = (target.folders || []).filter((r) => r.id !== id);
    if (table === "messages") target.msgs = (target.msgs || []).filter((r) => r.id !== id);
    if (table === "notifications") target.notifs = (target.notifs || []).filter((r) => r.id !== id);
    if (table === "material_orders") target.orders = (target.orders || []).filter((r) => r.id !== id);
    if (table === "documents") {
      target.docs = (target.docs || []).filter((r) => r.id !== id);
      target.contacts = (target.contacts || []).map((c) => ({
        ...c,
        docs: (c.docs || []).filter((d) => d.id !== id),
      }));
    }
    if (table === "payment_schedules") {
      target.contacts = (target.contacts || []).map((c) => ({
        ...c,
        pmts: (c.pmts || []).filter((p) => p.id !== id),
      }));
    }
  };

  if (!savedRow) {
    drop();
    return;
  }

  if (table === "projects") target.projs = upsertById(target.projs, savedRow);
  else if (table === "phases") target.phases = upsertById(target.phases, savedRow);
  else if (table === "tasks") target.tasks = upsertById(target.tasks, savedRow);
  else if (table === "contacts") target.contacts = upsertById(target.contacts, savedRow);
  else if (table === "pays") target.pays = upsertById(target.pays, savedRow);
  else if (table === "document_folders") target.folders = upsertById(target.folders, savedRow);
  else if (table === "messages") target.msgs = upsertById(target.msgs, savedRow);
  else if (table === "notifications") target.notifs = upsertById(target.notifs, savedRow);
  else if (table === "material_orders") target.orders = upsertById(target.orders, savedRow);
  else if (table === "documents") {
    if (found.contactId) {
      target.contacts = (target.contacts || []).map((c) =>
        c.id === found.contactId ? { ...c, docs: upsertById(c.docs, savedRow) } : c,
      );
    } else {
      target.docs = upsertById(target.docs, savedRow);
    }
  } else if (table === "payment_schedules") {
    target.contacts = (target.contacts || []).map((c) =>
      c.id === found.contactId ? { ...c, pmts: upsertById(c.pmts, savedRow) } : c,
    );
  } else if (table === "project_change_orders") {
    target.projs = (target.projs || []).map((p) =>
      p.id === found.parentId ? { ...p, changeOrders: upsertById(p.changeOrders, savedRow) } : p,
    );
  } else if (table === "phase_materials") {
    target.phases = (target.phases || []).map((ph) =>
      ph.id === found.parentId ? { ...ph, materials: upsertById(ph.materials, savedRow) } : ph,
    );
  } else if (table === "phase_checklists") {
    target.phases = (target.phases || []).map((ph) =>
      ph.id === found.parentId ? { ...ph, checklists: upsertById(ph.checklists, savedRow) } : ph,
    );
  } else if (table === "phase_checklist_items") {
    target.phases = (target.phases || []).map((ph) =>
      ph.id === found.phaseId
        ? {
            ...ph,
            checklists: (ph.checklists || []).map((cl) =>
              cl.id === found.parentId ? { ...cl, items: upsertById(cl.items, savedRow) } : cl,
            ),
          }
        : ph,
    );
  } else if (table === "material_order_items") {
    target.orders = (target.orders || []).map((o) =>
      o.id === found.parentId ? { ...o, items: upsertById(o.items, savedRow) } : o,
    );
  } else if (
    table === "scopes" ||
    table === "scope_stages" ||
    table === "scope_checklists" ||
    table === "scope_checklist_items" ||
    table === "scope_payment_plans"
  ) {
    target.contacts = (target.contacts || []).map((c) => {
      if (c.id !== found.contactId) return c;
      return {
        ...c,
        scopes: (c.scopes || []).map((sc) => {
          if (table === "scopes") return sc.id === id ? clone(savedRow) : sc;
          if (sc.id !== found.scopeId) return sc;
          if (table === "scope_stages") return { ...sc, stages: upsertById(sc.stages, savedRow) };
          if (table === "scope_payment_plans") {
            return { ...sc, paymentPlan: upsertById(sc.paymentPlan ?? sc.pmtPlan, savedRow) };
          }
          if (table === "scope_checklists") {
            return { ...sc, checklists: upsertById(sc.checklists, savedRow) };
          }
          return {
            ...sc,
            checklists: (sc.checklists || []).map((cl) =>
              cl.id === found.checklistId ? { ...cl, items: upsertById(cl.items, savedRow) } : cl,
            ),
          };
        }),
      };
    });
  }
}

export function describeUnsavedGroup(currentSnap, savedSnap, groupKey) {
  const lines = [];
  if (groupKey.startsWith("payment:")) {
    const pmtId = groupKey.slice("payment:".length);
    const current = findPayment(currentSnap, pmtId);
    const saved = findPayment(savedSnap, pmtId);
    if (current?.pmt) {
      lines.push(
        `Payment #${current.pmt.num || ""} (${pmtId}): status ${current.pmt.status || "—"}, receipt ${current.pmt.receiptDocId || "none"}`,
      );
      if (saved?.pmt && saved.pmt.receiptDocId !== current.pmt.receiptDocId) {
        lines.push(
          `Receipt link was not saved (kept local receipt ${current.pmt.receiptDocId || "none"}).`,
        );
      }
    } else if (saved?.pmt) {
      lines.push(`Payment ${pmtId} was deleted locally and that delete was not saved.`);
    }
    const currentIds = paymentGroupIds(currentSnap, pmtId);
    for (const docId of currentIds.documents) {
      lines.push(`Receipt document ${docId} was not saved.`);
    }
    for (const payId of currentIds.pays) {
      lines.push(`Linked expense ${payId} was not saved.`);
    }
    return lines;
  }

  const [table, id] = groupKey.split(":");
  lines.push(`${table} ${id} was not saved.`);
  return lines;
}

export function reloadGroupIntoState(currentState, freshState, groupKey) {
  const next = clone(currentState);
  if (groupKey.startsWith("payment:")) {
    const pmtId = groupKey.slice("payment:".length);
    const fresh = findPayment(freshState, pmtId);
    const ids = paymentGroupIds(freshState, pmtId);
    const currentIds = paymentGroupIds(currentState, pmtId);
    const docIds = new Set([...ids.documents, ...currentIds.documents]);
    const payIds = new Set([...ids.pays, ...currentIds.pays]);

    next.contacts = (next.contacts || []).map((c) => {
      const freshContact = (freshState.contacts || []).find((x) => x.id === c.id);
      let pmts = c.pmts || [];
      if (fresh?.pmt && fresh.contact.id === c.id) {
        pmts = pmts.some((p) => p.id === pmtId)
          ? pmts.map((p) => (p.id === pmtId ? clone(fresh.pmt) : p))
          : [...pmts, clone(fresh.pmt)];
      } else {
        pmts = pmts.filter((p) => p.id !== pmtId);
      }
      const docs = [
        ...(c.docs || []).filter((d) => !docIds.has(d.id) && d.pmtId !== pmtId),
        ...((freshContact?.docs || []).filter((d) => docIds.has(d.id) || d.pmtId === pmtId).map(clone)),
      ];
      return { ...c, pmts, docs };
    });

    next.pays = [
      ...(next.pays || []).filter((p) => !payIds.has(p.id) && p.pmtId !== pmtId),
      ...((freshState.pays || []).filter((p) => payIds.has(p.id) || p.pmtId === pmtId).map(clone)),
    ];
    next.docs = [
      ...(next.docs || []).filter((d) => !docIds.has(d.id) && d.pmtId !== pmtId),
      ...((freshState.docs || []).filter((d) => docIds.has(d.id) || d.pmtId === pmtId).map(clone)),
    ];
    return next;
  }

  const [table, id] = groupKey.split(":");
  replaceRowInSnapshot(next, freshState, table, id);
  return next;
}
