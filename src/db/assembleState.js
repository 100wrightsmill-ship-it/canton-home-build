/** Assemble monolithic app state from normalized cc_staging rows. */

import { fromDbDate, fromDbText } from "./dates.js";

function mapProjectRow(p, changeOrders) {
  return {
    id: p.id,
    version: p.version,
    name: p.name,
    address: p.address || "",
    status: p.status || "active",
    color: p.color || "#4f46e5",
    type: p.type || "",
    projectCategory: p.project_category || "",
    totalBudget: p.total_budget != null ? Number(p.total_budget) : 0,
    sqft: p.sqft || 0,
    startDate: fromDbDate(p.start_date),
    finishedDate: fromDbDate(p.finished_date),
    closedDate: fromDbDate(p.closed_date),
    originalContract: p.original_contract != null ? Number(p.original_contract) : undefined,
    contractDate: fromDbDate(p.contract_date),
    contractScopeNotes: fromDbText(p.contract_scope_notes),
    contractDocs: [],
    changeOrders: changeOrders.map((co) => ({
      id: co.id,
      version: co.version,
      title: co.title,
      amt: co.amount != null ? Number(co.amount) : 0,
      status: co.status || "",
      date: fromDbDate(co.change_date),
      scopeNotes: co.scope_notes || "",
      notes: co.notes || "",
      attachments: [],
    })),
  };
}

function mapContactRow(c, scopes, pmts, docs, projectIds) {
  return {
    id: c.id,
    version: c.version,
    name: c.name,
    co: c.company || "",
    phone: c.phone || "",
    email: c.email || "",
    type: c.type || "contractor",
    trade: c.trade || "",
    rating: c.rating || 3,
    license: c.license || "",
    insurance: fromDbDate(c.insurance_expiry),
    pids: projectIds,
    docs: docs.map((d) => mapDocRow(d, { scopeContactId: c.id })),
    pmts: pmts.map(mapPmtRow),
    scopes,
  };
}

function mapChecklistRow(cl, items) {
  return {
    id: cl.id,
    version: cl.version,
    name: cl.name,
    items: (items || []).map((ci) => ({
      id: ci.id,
      version: ci.version,
      t: ci.item_text || "",
      d: Boolean(ci.is_done),
      doneDate: fromDbDate(ci.done_date),
    })),
  };
}

function mapScopeRow(sc, stages, checklists, paymentPlans) {
  return {
    id: sc.id,
    version: sc.version,
    pid: sc.project_id,
    phId: sc.phase_id || "",
    title: sc.title,
    desc: sc.description || "",
    status: sc.status || "active",
    price: sc.price != null ? Number(sc.price) : 0,
    notes: sc.notes || "",
    paymentTerms: sc.payment_terms || "",
    stages: stages.map((sg) => ({
      id: sg.id,
      version: sg.version,
      name: sg.name,
      desc: sg.description || "",
      start: fromDbDate(sg.start_date),
      end: fromDbDate(sg.end_date),
      status: sg.status || "",
    })),
    costs: [],
    checklists: checklists.map((cl) => mapChecklistRow(cl.row, cl.items)),
    paymentPlan: paymentPlans.map((plan) => ({
      id: plan.id,
      version: plan.version,
      amt: plan.amount != null ? Number(plan.amount) : 0,
      due: fromDbDate(plan.due_date),
      milestone: plan.milestone || "",
      notes: plan.notes || "",
    })),
  };
}

function mapPmtRow(p) {
  return {
    id: p.id,
    version: p.version,
    num: p.payment_num || 0,
    amt: p.amount != null ? Number(p.amount) : 0,
    due: fromDbDate(p.due_date),
    milestone: p.milestone || "",
    linkedStage: p.linked_stage || "",
    status: p.status || "",
    paidDate: fromDbDate(p.paid_date),
    method: p.method || "",
    conf: p.confirmation || "",
    scopeId: p.scope_id || "",
    notes: p.notes || "",
    receiptDocId: p.receipt_doc_id || "",
  };
}

function mapPayRow(p) {
  return {
    id: p.id,
    version: p.version,
    pid: p.project_id,
    date: fromDbDate(p.pay_date),
    amt: p.amount != null ? Number(p.amount) : 0,
    to: p.payee || "",
    vendor: p.vendor || "",
    description: p.description || "",
    method: p.method || "",
    cat: p.category || "",
    costCat: p.cost_category || "",
    notes: p.notes || "",
    conf: p.confirmation || "",
    source: p.source || "",
    status: p.status || "",
    paidDate: fromDbDate(p.paid_date),
    contractorId: p.contractor_id || "",
    scopeId: p.scope_id || "",
    stageId: p.stage_id || "",
    phId: p.phase_id || "",
    pmtId: p.payment_schedule_id || "",
    receiptDocId: p.receipt_doc_id || "",
  };
}

function mapDocRow(d, { scopeContactId = null } = {}) {
  return {
    id: d.id,
    version: d.version,
    pid: d.project_id,
    name: d.name,
    folder: d.folder_key || "",
    type: d.mime_type || "",
    size: d.size_bytes != null ? Number(d.size_bytes) : undefined,
    notes: d.notes || "",
    expiry: fromDbDate(d.expiry_date),
    storagePath: d.storage_path || "",
    contactId: d.contact_id || scopeContactId || "",
    scopeId: d.scope_id || "",
    pmtId: d.payment_schedule_id || "",
    kind: d.kind || "general",
    data: null,
    _legacyInline: Boolean(d.inline_data_present),
    _dataStripped: Boolean(d.inline_data_present),
  };
}

function mapDocRowFromTables(d, tables) {
  let scopeContactId = null;
  if (d.scope_id) {
    scopeContactId =
      (tables.scopes || []).find((s) => s.id === d.scope_id)?.contact_id ?? null;
  }
  return mapDocRow(d, { scopeContactId });
}

function mapPhaseRow(ph, checklists, materials) {
  return {
    id: ph.id,
    version: ph.version,
    pid: ph.project_id,
    name: ph.name,
    he: ph.name_he || "",
    ord: ph.sort_order || 0,
    status: ph.status || "",
    progress: ph.progress || 0,
    who: ph.who || "",
    group: ph.phase_group || "",
    checklists: checklists.map((cl) => mapChecklistRow(cl.row, cl.items)),
    materials: materials.map((m) => ({
      id: m.id,
      version: m.version,
      name: m.name || "",
      brand: m.brand || "",
      desc: m.description || "",
      color: m.color || "",
      qty: m.qty != null ? Number(m.qty) : 0,
      unit: m.unit || "",
      unitPrice: m.unit_price != null ? Number(m.unit_price) : 0,
      modelNum: m.model_num || "",
      store: m.store || "",
      dimensions: m.dimensions || "",
      buyer: m.buyer || "",
      status: m.status || "",
      imageUrl: m.image_url || "",
      productUrl: m.product_url || "",
    })),
  };
}

function groupBy(rows, key) {
  const map = new Map();
  for (const row of rows || []) {
    const k = row[key];
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(row);
  }
  return map;
}

export function assembleStateFromTables(tables, meta = {}) {
  const cosByProject = groupBy(tables.project_change_orders, "project_id");
  const stagesByScope = groupBy(tables.scope_stages, "scope_id");
  const scopesByContact = groupBy(tables.scopes, "contact_id");
  const pmtsByContact = groupBy(tables.payment_schedules, "contact_id");
  const phaseChecklists = groupBy(tables.phase_checklists, "phase_id");
  const phaseMaterials = groupBy(tables.phase_materials, "phase_id");
  const scopeChecklists = groupBy(tables.scope_checklists, "scope_id");
  const scopePlans = groupBy(tables.scope_payment_plans, "scope_id");
  const phaseChecklistItems = groupBy(tables.phase_checklist_items, "checklist_id");
  const scopeChecklistItems = groupBy(tables.scope_checklist_items, "checklist_id");
  const orderItems = groupBy(tables.material_order_items, "order_id");

  const contactProjects = new Map();
  for (const cp of tables.contact_projects || []) {
    if (!contactProjects.has(cp.contact_id)) contactProjects.set(cp.contact_id, []);
    contactProjects.get(cp.contact_id).push(cp.project_id);
  }

  const docsByContact = new Map();
  const projectDocs = [];
  for (const d of tables.documents || []) {
    if (d.contact_id) {
      if (!docsByContact.has(d.contact_id)) docsByContact.set(d.contact_id, []);
      docsByContact.get(d.contact_id).push(d);
    } else if (!d.scope_id && !d.payment_schedule_id && !d.change_order_id) {
      projectDocs.push(d);
    } else if (d.scope_id || d.payment_schedule_id || d.change_order_id) {
      let cid = null;
      if (d.scope_id) {
        cid = (tables.scopes || []).find((s) => s.id === d.scope_id)?.contact_id ?? null;
      }
      if (!cid && d.payment_schedule_id) {
        cid =
          (tables.payment_schedules || []).find((p) => p.id === d.payment_schedule_id)?.contact_id ??
          null;
      }
      if (cid) {
        if (!docsByContact.has(cid)) docsByContact.set(cid, []);
        docsByContact.get(cid).push(d);
      } else {
        projectDocs.push(d);
      }
    }
  }

  const projs = (tables.projects || []).map((p) =>
    mapProjectRow(p, cosByProject.get(p.id) || [])
  );

  const contacts = (tables.contacts || []).map((c) => {
    const scopes = (scopesByContact.get(c.id) || []).map((sc) =>
      mapScopeRow(
        sc,
        stagesByScope.get(sc.id) || [],
        (scopeChecklists.get(sc.id) || []).map((cl) => ({
          row: cl,
          items: scopeChecklistItems.get(cl.id) || [],
        })),
        scopePlans.get(sc.id) || [],
      )
    );
    return mapContactRow(
      c,
      scopes,
      pmtsByContact.get(c.id) || [],
      docsByContact.get(c.id) || [],
      contactProjects.get(c.id) || []
    );
  });

  return {
    schemaVersion: 1,
    cp: meta.activeProjectId || projs[0]?.id || "p1",
    projs,
    phases: (tables.phases || []).map((ph) =>
      mapPhaseRow(
        ph,
        (phaseChecklists.get(ph.id) || []).map((cl) => ({
          row: cl,
          items: phaseChecklistItems.get(cl.id) || [],
        })),
        phaseMaterials.get(ph.id) || [],
      )
    ),
    tasks: (tables.tasks || []).map((t) => ({
      id: t.id,
      version: t.version,
      pid: t.project_id,
      phId: t.phase_id || "",
      title: t.title,
      who: t.assignee || "",
      pri: t.priority || "",
      status: t.status || "",
      due: fromDbDate(t.due_date),
    })),
    pays: (tables.pays || []).map(mapPayRow),
    contacts,
    msgs: (tables.messages || []).map((m) => ({
      id: m.id,
      version: m.version,
      pid: m.project_id,
      from: m.sender || "",
      text: m.body || "",
      ts: m.sent_at || "",
    })),
    notifs: (tables.notifications || []).map((n) => ({
      id: n.id,
      version: n.version,
      pid: n.project_id,
      type: n.type || "",
      msg: n.message || "",
      read: n.is_read || false,
      ts: n.notified_at || "",
    })),
    docs: projectDocs.map((d) => mapDocRowFromTables(d, tables)),
    folders: (tables.document_folders || []).map((f) => ({
      id: f.id,
      version: f.version,
      name: f.name,
      key: f.folder_key,
      parent: f.parent_id,
    })),
    orders: (tables.material_orders || []).map((o) => ({
      id: o.id,
      version: o.version,
      pid: o.project_id,
      num: o.order_num,
      date: fromDbDate(o.order_date),
      supplier: o.supplier,
      total: o.total != null ? Number(o.total) : 0,
      status: o.status || "",
      items: (orderItems.get(o.id) || []).map((item) => ({
        id: item.id,
        version: item.version,
        name: item.name || "",
        qty: item.qty != null ? Number(item.qty) : 0,
        unitPrice: item.unit_price != null ? Number(item.unit_price) : 0,
      })),
    })),
    savedAt: Date.now(),
    stagingDb: true,
  };
}
