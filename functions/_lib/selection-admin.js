// Cyndi-side helpers for the project pages (S3a wiring, parts B and C): product keys of the Showcase editor, the "from the old
// shortlist" conversion and the update of the project fields. The Showcase and selection rules are in selection.js; every function
// here takes the project number only and works with the project's OWN client_id (an admin works across companies, the project decides
// which one), so a product of another company can never get onto a Showcase.
//
//   resolveItems(db, {projectNo, items})          [{sku | productId, note?}] -> [{productId, note}]   (UNKNOWN_PRODUCT / INVALID_INPUT)
//   resolveItemKey(db, {projectNo, key})          sku-or-id of an item of the Showcase list or of the catalogue -> product id
//   adminShowcaseView(db, {projectNo})            getShowcase + project facts + hasLegacyShortlist
//   showcaseFromLegacy(db, {projectNo, actor})    old shortlist_json -> products added to the Showcase list (draft or published)
//   updateProjectFields(db, {projectNo, patch, actor})   step 1 fields, validated like createProject, audited
import { auditStatement } from './audit.js';
import { guardStmt, isBatchGuardError, rdxBind } from './batch-guard.js';
import { logActivity } from './project-activity.js';
import { ensureSelectionSchema } from './selection-schema.js';
import {
  LIMITS, PROJECT_NO_RE, SelectionError, getShowcase, setShowcaseItems, validateProjectFields,
} from './selection.js';

const CHUNK = 90;
const fail = (code, message, details) => new SelectionError(code, message, { details });
const bad = (field, reason, message) => fail('INVALID_INPUT', message || `Invalid ${field}`, { field, reason });
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const marks = (n, from = 1) => Array.from({ length: n }, (_, i) => `?${i + from}`).join(', ');
const parseArray = (raw) => { try { const v = JSON.parse(raw); return Array.isArray(v) ? v : []; } catch { return []; } };

function projectNoOf(v) {
  if (typeof v !== 'string' || !PROJECT_NO_RE.test(v)) throw bad('projectNo', 'format', 'Invalid project number');
  return v;
}
/** The project row with its own client. NOT_FOUND / PROJECT_NO_CLIENT. */
async function projectOf(db, projectNo) {
  await ensureSelectionSchema(db);
  const row = await db.prepare(`SELECT project_no, client_id, title, brief, delivery_city, phase, shortlist_json, categories_json,
      qty_estimate, needed_by, budget_note FROM client_projects WHERE status <> 'test_archive' AND project_no = ?1`).bind(projectNo).first();
  if (!row) throw fail('NOT_FOUND', 'Project not found');
  if (row.client_id == null) throw fail('PROJECT_NO_CLIENT', 'The project has no client yet; assign a client first');
  return { ...row, client_id: Number(row.client_id) };
}

/**
 * Catalogue rows of ONE client by sku and/or product id (chunked; other clients' rows are never read). Every row carries
 * `hidden` (0 or 1): a hidden product is findable (so Cyndi can still remove it) but callers that ADD to a list must skip it.
 */
async function productsByKeys(db, clientId, { skus = [], ids = [] }) {
  const out = [];
  for (let i = 0; i < skus.length; i += CHUNK) {
    const part = skus.slice(i, i + CHUNK);
    const res = await db.prepare(`SELECT id, sku, COALESCE(hidden, 0) AS hidden FROM showcase_products WHERE client_id = ?1 AND sku IN (${marks(part.length, 2)})`).bind(clientId, ...part).all();
    out.push(...(res.results || []));
  }
  for (let i = 0; i < ids.length; i += CHUNK) {
    const part = ids.slice(i, i + CHUNK);
    const res = await db.prepare(`SELECT id, sku, COALESCE(hidden, 0) AS hidden FROM showcase_products WHERE client_id = ?1 AND id IN (${marks(part.length, 2)})`).bind(clientId, ...part).all();
    out.push(...(res.results || []));
  }
  return out;
}

const KEY_MAX = LIMITS.PRODUCT_ID;
const keyOf = (v, field) => {
  if (typeof v !== 'string' || !v.trim() || v.length > KEY_MAX) throw bad(field, 'type');
  return v.trim();
};

/**
 * Showcase editor items -> product ids of THE PROJECT'S CLIENT. Each item names exactly one of `sku` / `productId`.
 * A key that is not in that client's catalogue (another company's product included) is UNKNOWN_PRODUCT (400, details.ids). So is
 * a hidden product that is not already on this project's list (a hidden product is never offered; one that is already listed may
 * stay when the list is saved again, nothing is added).
 */
export async function resolveItems(db, args) {
  const projectNo = projectNoOf(args?.projectNo);
  const project = await projectOf(db, projectNo);
  const items = args?.items;
  if (!Array.isArray(items)) throw bad('items', 'type');
  if (items.length > LIMITS.MAX_SHOWCASE_ITEMS) throw fail('LIMIT_EXCEEDED', `A Showcase holds at most ${LIMITS.MAX_SHOWCASE_ITEMS} products`, { field: 'items' });
  const wanted = items.map((it, i) => {
    if (!isObj(it)) throw bad(`items[${i}]`, 'type');
    for (const k of Object.keys(it)) if (!['sku', 'productId', 'note'].includes(k)) throw bad(`items[${i}].${k.slice(0, 40)}`, 'unknown');
    if ((it.sku === undefined) === (it.productId === undefined)) throw bad(`items[${i}]`, 'key', 'Give exactly one of sku or productId');
    if (it.note !== undefined && typeof it.note !== 'string') throw bad(`items[${i}].note`, 'type');
    return it.sku !== undefined
      ? { by: 'sku', key: keyOf(it.sku, `items[${i}].sku`), note: it.note }
      : { by: 'id', key: keyOf(it.productId, `items[${i}].productId`), note: it.note };
  });
  const listed = new Set(((await db.prepare('SELECT product_id FROM project_showcase_items WHERE project_no = ?1 AND client_id = ?2')
    .bind(projectNo, project.client_id).all()).results || []).map((r) => r.product_id));
  const rows = (await productsByKeys(db, project.client_id, {
    skus: [...new Set(wanted.filter((w) => w.by === 'sku').map((w) => w.key))],
    ids: [...new Set(wanted.filter((w) => w.by === 'id').map((w) => w.key))],
  })).filter((r) => Number(r.hidden) !== 1 || listed.has(r.id));
  const missing = [];
  const out = wanted.map((w) => {
    const hits = w.by === 'sku' ? rows.filter((r) => r.sku === w.key) : rows.filter((r) => r.id === w.key);
    const distinct = [...new Set(hits.map((r) => r.id))];
    if (!distinct.length) { missing.push(w.key); return null; }
    if (distinct.length > 1) throw bad('items', 'ambiguous_sku', `More than one product has the SKU ${w.key.slice(0, 40)}; use productId`);
    return { productId: distinct[0], ...(w.note === undefined ? {} : { note: w.note }) };
  });
  if (missing.length) throw fail('UNKNOWN_PRODUCT', 'Some products are not in this client\'s catalogue', { field: 'items', ids: [...new Set(missing)].slice(0, 100) });
  return out;
}

/**
 * Path key of DELETE .../showcase/items/:key: the product id of an item that is on the project's list (it matches the id, or the
 * SKU of a catalogue product that is on the list), else of the client's catalogue by sku. A key that matches nothing is NOT_FOUND.
 * A product that already left the catalogue can still be removed by its id.
 */
export async function resolveItemKey(db, args) {
  const projectNo = projectNoOf(args?.projectNo);
  const project = await projectOf(db, projectNo);
  const key = keyOf(args?.key, 'key');
  const onList = (await db.prepare('SELECT product_id FROM project_showcase_items WHERE project_no = ?1 AND client_id = ?2').bind(projectNo, project.client_id).all()).results || [];
  if (onList.some((r) => r.product_id === key)) return key;
  const rows = await productsByKeys(db, project.client_id, { skus: [key], ids: [] });
  const hit = rows.find((r) => onList.some((l) => l.product_id === r.id));
  if (hit) return hit.id;
  throw fail('NOT_FOUND', 'That product is not on the Showcase list');
}

/** Cyndi's view of the project's Showcase list (any status, price tiers included) plus facts the editor needs. */
export async function adminShowcaseView(db, args) {
  const projectNo = projectNoOf(args?.projectNo);
  const project = await projectOf(db, projectNo);
  const view = await getShowcase(db, { projectNo, canViewPrice: true });
  const sheet = await db.prepare('SELECT status, revision FROM selection_sheets WHERE project_no = ?1').bind(projectNo).first();
  return {
    project: { projectNo, title: project.title, phase: project.phase },
    showcase: view.showcase, items: view.items,
    hasLegacyShortlist: parseArray(project.shortlist_json).length > 0 && !sheet,
    sheet: sheet ? { status: sheet.status, revision: Number(sheet.revision) } : null,
  };
}

/**
 * The old shortlist_json ([name, sku, price, image]) -> products of THE PROJECT'S CLIENT, added to the Showcase list (existing
 * items and their order stay). Skipped: a sku that matches no product of that client (UNKNOWN_PRODUCT), a hidden product
 * (HIDDEN_PRODUCT, never offered), a product already on the list (ALREADY_ON_LIST), and what does not fit under the 200 product limit (LIMIT_EXCEEDED). The old column is not changed and
 * nothing is published. Re-running adds nothing new.
 */
export async function showcaseFromLegacy(db, args) {
  const projectNo = projectNoOf(args?.projectNo);
  const project = await projectOf(db, projectNo);
  const entries = parseArray(project.shortlist_json);
  const keys = [];
  const skipped = [];
  for (const e of entries) {
    const key = Array.isArray(e) && typeof e[1] === 'string' ? e[1].trim().slice(0, KEY_MAX) : '';
    if (!key) skipped.push({ key: '', reason: 'BAD_ITEM' });
    else if (!keys.includes(key)) keys.push(key);
  }
  const rows = keys.length ? await productsByKeys(db, project.client_id, { skus: keys, ids: keys }) : [];
  const current = (await getShowcase(db, { projectNo })).items;
  const have = new Set(current.map((i) => i.productId));
  const add = [];
  for (const key of keys) {
    const matches = rows.filter((r) => r.sku === key || r.id === key);
    if (matches.some((r) => have.has(r.id))) { skipped.push({ key, reason: 'ALREADY_ON_LIST' }); continue; }
    const hits = [...new Set(matches.filter((r) => Number(r.hidden) !== 1).map((r) => r.id))];
    if (!hits.length) { skipped.push({ key, reason: matches.length ? 'HIDDEN_PRODUCT' : 'UNKNOWN_PRODUCT' }); continue; }
    const id = hits[0];
    if (have.has(id) || add.includes(id)) { skipped.push({ key, reason: 'ALREADY_ON_LIST' }); continue; }
    if (current.length + add.length >= LIMITS.MAX_SHOWCASE_ITEMS) { skipped.push({ key, reason: 'LIMIT_EXCEEDED' }); continue; }
    add.push(id);
  }
  let view = null;
  if (add.length) {
    view = await setShowcaseItems(db, {
      projectNo, actor: args.actor,
      items: [...current.map((i) => ({ productId: i.productId, note: i.note || '' })), ...add.map((productId) => ({ productId }))],
    });
  }
  return { added: add.length, skipped, ...(view ? { showcase: view.showcase, items: view.items } : {}) };
}

const PATCH_KEYS = ['title', 'brief', 'categories', 'qtyEstimate', 'neededBy', 'budgetNote', 'deliveryCity'];
/**
 * Step 1 fields of a project, edited by Cyndi. `patch` carries only the keys to change; the merged record is validated exactly like
 * createProject (limits, date, categories of THE PROJECT'S CLIENT). One atomic write with an audit row that names the changed
 * fields (never their content). Unknown keys and an empty patch are INVALID_INPUT.
 */
export async function updateProjectFields(db, args) {
  const projectNo = projectNoOf(args?.projectNo);
  const patch = args?.patch;
  if (!isObj(patch)) throw bad('body', 'type');
  for (const k of Object.keys(patch)) if (!PATCH_KEYS.includes(k)) throw bad(k.slice(0, 40), 'unknown');
  const changed = PATCH_KEYS.filter((k) => patch[k] !== undefined);
  if (!changed.length) throw bad('body', 'empty', 'Nothing to change');
  const actor = args?.actor;
  if (!isObj(actor) || actor.kind !== 'cyndi_admin' || !actor.id) throw bad('actor', 'required');
  const project = await projectOf(db, projectNo);
  const merged = validateProjectFields({
    title: project.title, brief: project.brief, categories: parseArray(project.categories_json), qtyEstimate: project.qty_estimate,
    neededBy: project.needed_by, budgetNote: project.budget_note, deliveryCity: project.delivery_city, ...patch,
  });
  if (merged.categories.length) {
    const found = new Set();
    for (let i = 0; i < merged.categories.length; i += CHUNK) {
      const part = merged.categories.slice(i, i + CHUNK);
      const res = await db.prepare(`SELECT id FROM showcase_categories WHERE client_id = ?1 AND id IN (${marks(part.length, 2)})`).bind(project.client_id, ...part).all();
      for (const r of res.results || []) found.add(r.id);
    }
    const missing = merged.categories.filter((c) => !found.has(c));
    if (missing.length) throw fail('UNKNOWN_CATEGORY', 'Unknown product category', { field: 'categories', ids: missing.slice(0, 100) });
  }
  const now = args?.now || new Date().toISOString();
  try {
    await db.batch([
      guardStmt(db, "EXISTS (SELECT 1 FROM client_projects WHERE project_no = ?1 AND client_id = ?2 AND status <> 'test_archive')", [projectNo, project.client_id]),
      rdxBind(db, `UPDATE client_projects SET title = ?3, brief = ?4, categories_json = ?5, qty_estimate = ?6, needed_by = ?7,
        budget_note = ?8, delivery_city = ?9, updated_at = ?10 WHERE status <> 'test_archive' AND project_no = ?1 AND client_id = ?2`, [
        projectNo, project.client_id, merged.title, merged.brief, JSON.stringify(merged.categories), merged.qtyEstimate,
        merged.neededBy, merged.budgetNote, merged.deliveryCity, now,
      ]),
      auditStatement(db, {
        at: now, actorKind: 'cyndi_admin', actorId: String(actor.id), clientId: project.client_id, entity: 'project', entityId: projectNo,
        action: 'project.update', after: { fields: changed.join(',') },
      }, 'EXISTS (SELECT 1 FROM client_projects WHERE project_no = ?12 AND client_id = ?13)', [projectNo, project.client_id]),
    ]);
  } catch (e) {
    if (isBatchGuardError(e)) throw fail('NOT_FOUND', 'Project not found');
    throw e;
  }
  await logActivity(db, projectNo, 'Cyndi Global', 'project_updated', 'Project details updated', 'admin');
  return { projectNo, fields: merged, changed };
}
