// Domain logic for steps 1-3 of the six-step workflow (S3a, data layer): projects, the Showcase list,
// selection sheets, Gate 1 (workflow-redesign.md §3, §4, §5, §6, §14.3.4, §16).
//
// PURE DOMAIN LAYER. No HTTP, no cookies, no capability checks (the endpoint does those first, with
// requireClientCapability / requireCyndiAdmin) and nothing here is wired into an endpoint yet.
// Every function takes `db` (a D1 binding) and ONE plain-arguments object, and returns plain data or
// throws SelectionError with a stable `code` (and a suggested HTTP `status`, plus optional `details`).
//
// Tenant rule: every client-tier function takes `clientId` (from requireClientCapability, never from the
// request) and scopes EVERY query by it. A project, sheet, line or product of another client looks exactly
// like one that does not exist: NOT_FOUND (404) / NOT_IN_SHOWCASE (409). Admin functions (Cyndi) take no
// clientId; they read the project's own client_id.
//
// Atomicity rule (§3): every write is one db.batch() that starts with guardStmt() (the precondition as SQL,
// a false condition fails the batch and rolls everything back) and ends with a result check. Nothing relies
// on checking meta.changes after the commit. The read before the batch only chooses the error code.
// The 0021b triggers are a second line of defence; this code works without them.
//
// Price and stock: lists include them ONLY when the caller passes { canViewPrice: true } /
// { canViewStock: true }. Otherwise the KEYS ARE ABSENT (not null). `incoming` is never returned (D18).
// No personal data goes into audit_log: ids, revisions, hashes, counts and states only.
//
// ===== EXPORTED API (arguments are properties of the one `args` object) ================================
// Common: `actor` = { kind: 'client_user'|'cyndi_admin', id }; `now` (optional ISO string, for tests).
//
// Errors / constants
//   SelectionError(code, message, { status, details })   .code .status .details
//   SELECTION_ERROR_CODES                                every code this module can throw or return
//   LIMITS, PROJECT_PHASES, LEGACY_STAGE_BY_PHASE, PROJECT_NO_RE
//
// Step 1 projects
//   validateProjectFields(input) -> { title, brief, categories, qtyEstimate, neededBy, budgetNote, deliveryCity }
//        throws INVALID_INPUT {details:{field,reason}}. Accepts camelCase and snake_case keys.
//   createProject({clientId, userId, createdBy, createdFor?, fields, actor?, now?}) -> { projectNo, phase:'BRIEF', fields }
//        errors: INVALID_INPUT, UNKNOWN_CATEGORY (a category id of another client / unknown), CONFLICT (number race lost 5x)
//   legacyStageForPhase(phase) -> 1|2|3|null      single mapping table (transitional table of §16)
//   syncLegacyStage(db, projectNo) -> { projectNo, phase, stage }   writes client_projects.stage from phase. NOT_FOUND
//
// Step 2 Showcase (ADMIN; the caller verified the Cyndi admin cookie). ONE list per project, NO versions (D26):
//   status 'draft' (hidden from the client) | 'published' (visible). Edits are live at once, also while published.
//   Admin functions take an optional clientId (the project must belong to it, else NOT_FOUND). actor.kind = 'cyndi_admin'.
//   getShowcase({projectNo, clientId?, canViewPrice?})        -> { showcase:{projectNo,status,publishedAt,updatedAt,updatedBy}, items:[...] }  any status
//   setShowcaseItems({projectNo, clientId?, actor, items})    -> same as getShowcase   items = [{productId, note?}], replaces the list (order = position)
//   addShowcaseItem({projectNo, clientId?, actor, productId, note?})  -> { added:boolean, showcase, items }   already on the list = no-op
//   removeShowcaseItem({projectNo, clientId?, actor, productId})      -> { removed:boolean, showcase, items } not on the list = no-op
//   publishShowcase({projectNo, clientId?, actor, now?})      -> same as getShowcase   draft -> published; BRIEF -> SHOWCASE; published already = no-op
//   unpublishShowcase({projectNo, clientId?, actor, now?})    -> same as getShowcase   published -> draft; sheets are NOT touched
//        errors: NOT_FOUND, PROJECT_NO_CLIENT, PROJECT_CLOSED, INVALID_INPUT, UNKNOWN_PRODUCT (not in this client's catalogue),
//                LIMIT_EXCEEDED (200 products), EMPTY_SHOWCASE (publish), CONFLICT
//   getPublishedShowcase({clientId, projectNo, canViewPrice?}) -> { showcase|null, items:[...] }   CLIENT view: only a published list
//   Every write is one batch with a guard first and a result check last; audit_log: showcase.items_set / item_add / item_remove /
//   publish / unpublish (ids, counts, states only).
//
// Step 3 selection sheet (CLIENT tier; capability selection.edit / selection.confirm checked by the endpoint)
//   ONE sheet per project, NO history of earlier versions (D27, 2026-11-27). Row = selection_sheets (primary key project_no).
//   status 'draft' | 'confirmed'. `revision` starts at 1 and goes up by one on every confirm and on every reopen, so a document
//   built on the selection (mockup version, quote) stores (project, revision, contentHash) and can see that the selection
//   changed. contentHash is stored at confirm and cleared at reopen. Reopen = the same row goes confirmed -> draft in place
//   (lines stay, no copy, nothing superseded). Who confirmed / reopened which revision and hash: audit_log only.
//   Sheet object (every function): { projectNo, revision, status, contentHash, confirmedAt, lineCount, unitCount }
//   createDraftSheet({clientId, projectNo, actor})            -> sheet   errors: NOT_FOUND, NO_PUBLISHED_SHOWCASE, ALREADY_CONFIRMED,
//                                                                         DRAFT_EXISTS, WRONG_PHASE
//   ensureDraftSheet(same)                                    -> sheet   like createDraftSheet, returns the existing draft instead of DRAFT_EXISTS
//   addLine({clientId, projectNo, actor, productId, colorId?, size?, qty, note?, expectedRevision?, now?})  -> { sheet, line }
//        the product must be on the project's Showcase AND the Showcase must be published.
//        errors: INVALID_INPUT, NOT_FOUND, NOT_DRAFT, STALE_VERSION, NOT_IN_SHOWCASE, NO_PUBLISHED_SHOWCASE, INVALID_COLOUR, INVALID_SIZE,
//                DUPLICATE_LINE, LINE_LIMIT
//   updateLine({clientId, projectNo, actor, lineNo, qty?, note?, colorId?, size?, expectedRevision?, now?}) -> { sheet, line }
//        errors: INVALID_INPUT, NOT_FOUND, NOT_DRAFT, STALE_VERSION, INVALID_COLOUR, INVALID_SIZE, DUPLICATE_LINE
//   removeLine({clientId, projectNo, actor, lineNo, expectedRevision?, now?}) -> { sheet }  errors: INVALID_INPUT, NOT_FOUND, NOT_DRAFT, STALE_VERSION
//        expectedRevision (optional on line edits): the revision of the draft the tab was showing. A tab that stayed open across
//        a confirm and a reopen has an older revision and gets STALE_VERSION (details.currentRevision).
//   computeContentHash(lines)                                 -> 64 hex chars; lines = [{productId,colorId,size,qty,note}] (snake_case accepted)
//   confirmSheet({clientId, projectNo, actor, expectedRevision, expectedHash, ipHash?, now?}) -> { sheet, project, mockups }
//        draft -> confirmed on the same row; the draft's revision N becomes N + 1. expectedRevision / expectedHash = what the tab showed:
//        a stale tab cannot confirm a changed sheet (STALE_VERSION, kept as the stable code string).
//        SAME batch, after the sheet row is 'confirmed' (D33, D35, mockup-sql.js): one `todo` mockup per distinct product (never a
//        duplicate), mockups of products that left the selection -> void, kept ones keep their status and move to the new
//        (revision, hash), a void one whose product is back -> todo on the same row, then Gate 2 (D34) is recomputed: project.phase
//        is SELECTION_CONFIRMED, or MOCKUP_APPROVED when every live mockup is approved. `mockups` = { created, revived, voided, kept }.
//        No e-mail (D31).
//        actor.id = customers.id (integer). errors: INVALID_INPUT, NOT_FOUND, NOT_DRAFT, STALE_VERSION, EMPTY_SHEET, WRONG_PHASE,
//        LINE_NOT_OFFERED (details.lineNos / productIds: a draft line whose product Cyndi removed from the Showcase or that was hidden since).
//        Two concurrent confirms: exactly one succeeds, the other gets NOT_DRAFT. A confirmed sheet is never re-validated.
//   reopenSheet({clientId, projectNo, actor, expectedRevision?, now?}) -> sheet (the same row, now a draft; revision + 1; lines unchanged)
//        errors: NOT_FOUND, NOT_CONFIRMED, DRAFT_EXISTS, ORDER_EXISTS, WRONG_PHASE, STALE_VERSION (only when expectedRevision is given)
//        Cascade in the same batch: quotes draft/sent -> superseded (only when that table exists); the project goes back to
//        SHOWCASE. Mockups are NOT touched (D35): the next confirmSheet settles them per product.
//
// Gate 1
//   assertGate1(db, projectNo, { revision?, contentHash?, clientId? }) -> { ok:true, revision, contentHash } | { ok:false, code:'GATE1_NOT_CONFIRMED', status:409 }
//        revision / contentHash are the current confirmation: store them with the mockup version / quote; passing them back later
//        checks that the document still matches the selection.
//   gate1ConditionSql(projectNoParam, revisionParam, hashParam) -> SQL fragment for "INSERT ... WHERE" of the mockup code (same predicate as trg_gate1_mockup)
//   gate2ConditionSql(projectNoParam, revisionParam, hashParam) -> Gate 2 (D34) predicate, re-exported from mockup-sql.js; assertGate2 is in mockups.js
//   phaseStmt / phaseAuditStmt: exported for mockups.js (the approve batch moves the phase the same way)
//
// Lists (tab contract §14.3.4)
//   listShortlist({clientId, projectNo?, status?, canViewPrice?, canViewStock?}) -> { groups:[...], truncated }
//        group = { project, showcase, sheet|null, legacyShortlist? }; sheet = { projectNo, revision, status, contentHash, confirmedAt,
//        confirmedByName, updatedAt, lineCount, unitCount, lines, notOfferedCount (draft only), priceSubtotal (with canViewPrice) }.
//        draft sheet: each line has notOffered (computed: its product is no longer on the project's Showcase list, or is hidden); a confirmed
//        sheet carries no such key. status filter: 'draft' | 'confirmed'.
//        GET /api/client/shortlist and (with the project's client) GET /api/admin/shortlists. errors: INVALID_INPUT, NOT_FOUND
//   getProjectSelection({clientId, projectNo, canViewPrice?, canViewStock?}) -> one group. errors: INVALID_INPUT, NOT_FOUND
//   adminProjectClientId(db, projectNo) -> clientId | null     (for /api/admin/projects/:no/selection)
//
// Legacy compatibility (old shortlist_json, §16 S3a row and transitional table)
//   legacyShortlistToDraft(db, projectNo, { clientId?, actor, now? }) -> { ok, code, draft:boolean, added:[], skipped:[{key,reason}] }
//        reasons: NOT_IN_SHOWCASE, UNKNOWN_PRODUCT, NO_COLOUR_ID, DUPLICATE, LINE_LIMIT, BAD_ITEM. Never writes a placeholder row.
//   legacyAddToDraft({clientId, projectNo, productId, actor}) -> { added:boolean, reason?, sheet }   (old addShortlist)
// =========================================================================================================
import { guardStmt, isBatchGuardError, rdxBind } from './batch-guard.js';
import { auditStatement } from './audit.js';
import { logActivity } from './project-activity.js';
import { loadClientProductsById } from './client-scope.js';
import { ensureSelectionSchema } from './selection-schema.js';
import { gate2ConditionSql, mockupSyncAuditStatement, mockupSyncStatements, mockupsConsistentSql, planMockupSync } from './mockup-sql.js';

// Gate 2 (D34) predicate for "UPDATE ... WHERE" / guardStmt of the mockup code; same text as mockup-sql.js (no import cycle).
export { gate2ConditionSql };

// ---- constants ------------------------------------------------------------------------------------------
export const PROJECT_NO_RE = /^PRJ-\d{2}-\d{3,}$/;
export const PROJECT_PHASES = Object.freeze([
  'BRIEF', 'SHOWCASE', 'SELECTION_CONFIRMED', 'MOCKUP_APPROVED', 'ORDER_CONFIRMED', 'COMPLETED', 'CANCELLED',
]);
// Transitional table of §16: the old 3-stage column is derived from the phase by ONE function.
// CANCELLED has no old stage: the column is left alone.
export const LEGACY_STAGE_BY_PHASE = Object.freeze({
  BRIEF: 1, SHOWCASE: 1, SELECTION_CONFIRMED: 2, MOCKUP_APPROVED: 3, ORDER_CONFIRMED: 3, COMPLETED: 3,
});
export const LIMITS = Object.freeze({
  TITLE: 160, BRIEF: 2000, BUDGET_NOTE: 200, DELIVERY_CITY: 120, CATEGORIES: 10, QTY_ESTIMATE: 1000000,
  NOTE: 300, SHOWCASE_NOTE: 600, QTY: 100000, MAX_LINES: 100, MAX_SHOWCASE_ITEMS: 200,
  PRODUCT_ID: 80, COLOUR_ID: 24, SIZE: 40, MAX_GROUPS: 100,
});
const CLOSED_PHASES = ['ORDER_CONFIRMED', 'COMPLETED', 'CANCELLED'];
const SHEET_STATUSES = ['draft', 'confirmed'];
const CHUNK = 90; // D1 allows 100 bound values per statement
const COLOUR_ID_RE = /^[a-z0-9_]{1,24}$/;
const HASH_RE = /^[a-f0-9]{64}$/;
const CATEGORY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

const STATUS = {
  INVALID_INPUT: 400, NOT_FOUND: 404, NOT_IN_SHOWCASE: 409, NO_PUBLISHED_SHOWCASE: 409, INVALID_COLOUR: 400, INVALID_SIZE: 400,
  UNKNOWN_PRODUCT: 400, UNKNOWN_CATEGORY: 400, NOT_DRAFT: 409, NOT_CONFIRMED: 409, EMPTY_SHEET: 409, EMPTY_SHOWCASE: 409,
  STALE_VERSION: 409, DRAFT_EXISTS: 409, ALREADY_CONFIRMED: 409, ORDER_EXISTS: 409, WRONG_PHASE: 409, PROJECT_CLOSED: 409,
  PROJECT_NO_CLIENT: 409, DUPLICATE_LINE: 409, LINE_LIMIT: 409, LIMIT_EXCEEDED: 400, CONFLICT: 409,
  GATE1_NOT_CONFIRMED: 409, SCHEMA_MISSING: 503, SCHEMA_OUTDATED: 503, LINE_NOT_OFFERED: 409,
};
export const SELECTION_ERROR_CODES = Object.freeze(Object.keys(STATUS));

export class SelectionError extends Error {
  constructor(code, message, { status, details } = {}) {
    super(message || code);
    this.name = 'SelectionError';
    this.code = code;
    this.status = status || STATUS[code] || 400;
    if (details !== undefined) this.details = details;
  }
}
const fail = (code, message, details) => new SelectionError(code, message, { details });
const invalid = (field, reason, message) => fail('INVALID_INPUT', message || `Invalid ${field}`, { field, reason });
const notFound = (what = 'Not found') => fail('NOT_FOUND', what);

// ---- small helpers -----------------------------------------------------------------------------------------
const nowIso = () => new Date().toISOString();
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const CTRL_ALL = /[\u0000-\u001F\u007F]/g;
const CTRL_KEEP_NL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

function parseArray(raw) {
  if (Array.isArray(raw)) return raw;
  if (!raw) return [];
  try { const v = JSON.parse(raw); return Array.isArray(v) ? v : []; } catch { return []; }
}
function chunks(list, size = CHUNK) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}
const marks = (n, from = 1) => Array.from({ length: n }, (_, i) => `?${i + from}`).join(', ');

function clientIdOf(v) {
  const n = typeof v === 'number' ? v : (typeof v === 'string' && /^\d{1,12}$/.test(v) ? Number(v) : NaN);
  if (!Number.isInteger(n) || n < 1) throw invalid('clientId', 'required', 'clientId is required');
  return n;
}
function projectNoOf(v) {
  if (typeof v !== 'string' || !PROJECT_NO_RE.test(v)) throw invalid('projectNo', 'format', 'Invalid project number');
  return v;
}
function intOf(v, field, { min = 1, max = 2147483647, optional = false } = {}) {
  if (v === undefined || v === null || v === '') {
    if (optional) return undefined;
    throw invalid(field, 'required');
  }
  const n = typeof v === 'number' ? v : (typeof v === 'string' && /^\d{1,12}$/.test(v) ? Number(v) : NaN);
  if (!Number.isInteger(n) || n < min || n > max) throw invalid(field, 'range');
  return n;
}
function lineText(v, field, max, { allowNewline = false, optional = true } = {}) {
  if (v === undefined || v === null) {
    if (optional) return '';
    throw invalid(field, 'required');
  }
  if (typeof v !== 'string') throw invalid(field, 'type');
  const s = v.replace(allowNewline ? CTRL_KEEP_NL : CTRL_ALL, '').trim();
  if (s.length > max) throw invalid(field, 'too_long', `${field} is too long (max ${max})`);
  return s;
}
function actorOf(actor, kinds = ['client_user', 'cyndi_admin', 'system']) {
  if (!isObj(actor) || !kinds.includes(actor.kind) || actor.id === undefined || actor.id === null || String(actor.id) === '') {
    throw invalid('actor', 'required', 'actor is required');
  }
  return { actorKind: actor.kind, actorId: String(actor.id).slice(0, 120) };
}
async function tableExists(db, name) {
  const row = await db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = ?1").bind(name).first();
  return !!row;
}
async function prep(db) {
  if (!db || typeof db.prepare !== 'function') throw new Error('selection: db is required');
  try { await ensureSelectionSchema(db); } catch (e) {
    if (e?.code === 'SCHEMA_OUTDATED') throw fail('SCHEMA_OUTDATED', e.message, { columns: e.columns });
    throw e;
  }
}

// ---- database error mapping -----------------------------------------------------------------------------
class GuardFailure extends Error {}
function mapDbError(e) {
  if (e instanceof SelectionError || e instanceof GuardFailure) return e;
  if (isBatchGuardError(e)) return new GuardFailure('guard');
  const msg = `${String(e?.message || e || '')} ${String(e?.cause?.message || '')}`;
  if (/UNIQUE constraint failed: selection_sheet_lines\.project_no, selection_sheet_lines\.product_id/.test(msg)) return fail('DUPLICATE_LINE', 'That product, colour and size is already on the sheet');
  if (/UNIQUE constraint failed|PRIMARY KEY/.test(msg)) return fail('CONFLICT', 'The document changed at the same moment, please retry');
  if (/DOCUMENT_IMMUTABLE/.test(msg)) return fail('NOT_DRAFT', 'This document is no longer a draft');
  if (/EMPTY_SHEET/.test(msg)) return fail('EMPTY_SHEET', 'The selection sheet is empty');
  if (/EMPTY_SHOWCASE/.test(msg)) return fail('EMPTY_SHOWCASE', 'The Showcase has no products');
  if (/PRODUCT_NOT_IN_CLIENT_CATALOG/.test(msg)) return fail('UNKNOWN_PRODUCT', 'Product is not in this client\'s catalogue');
  if (/no such table|no such column/i.test(msg)) return fail('SCHEMA_MISSING', 'The workflow tables are not installed yet');
  return e;
}
async function runBatch(db, statements) {
  try { return await db.batch(statements); } catch (e) { throw mapDbError(e); }
}

// ---- phase mapping ---------------------------------------------------------------------------------------
export function legacyStageForPhase(phase) {
  return Object.prototype.hasOwnProperty.call(LEGACY_STAGE_BY_PHASE, phase) ? LEGACY_STAGE_BY_PHASE[phase] : null;
}
function phaseList(phases) {
  return [].concat(phases).map((p) => {
    if (!PROJECT_PHASES.includes(p)) throw new Error(`unknown phase ${String(p)}`);
    return `'${p}'`;
  }).join(', ');
}
/**
 * UPDATE of client_projects.phase (and the derived legacy stage) for a batch. Only moves a project that is in `from`.
 * Optional `cond` (a trusted SQL fragment with ?5, ?6, ... placeholders) and `condBinds` add a further condition, for example
 * gate2ConditionSql('?1', '?5', '?6') with condBinds [revision, hash] (Gate 2, D34).
 */
export function phaseStmt(db, { projectNo, clientId, from, to, now, cond, condBinds = [] }) {
  const stage = legacyStageForPhase(to);
  const stageSet = stage == null ? '' : `stage = ${Number(stage)}, `;
  return rdxBind(db, `UPDATE client_projects SET phase = ?3, ${stageSet}updated_at = ?4
    WHERE project_no = ?1 AND client_id = ?2 AND phase IN (${phaseList(from)})${cond ? ` AND ${cond}` : ''}`, [projectNo, clientId, to, now, ...condBinds]);
}
export function phaseAuditStmt(db, { projectNo, clientId, actor, from, to, now }) {
  return auditStatement(db, {
    at: now, ...actor, clientId, entity: 'project', entityId: projectNo, action: 'project.phase',
    before: { phase: from }, after: { phase: to },
  }, 'EXISTS (SELECT 1 FROM client_projects WHERE project_no = ?12 AND phase = ?13)', [projectNo, to]);
}

/** Write client_projects.stage from phase (the single legacy mapping). Safe to call at any time. */
export async function syncLegacyStage(db, projectNo) {
  await prep(db);
  const no = projectNoOf(projectNo);
  const row = await db.prepare('SELECT phase FROM client_projects WHERE project_no = ?1').bind(no).first();
  if (!row) throw notFound('Project not found');
  const stage = legacyStageForPhase(row.phase);
  if (stage != null) {
    await db.prepare('UPDATE client_projects SET stage = ?2 WHERE project_no = ?1 AND stage <> ?2').bind(no, stage).run();
  }
  return { projectNo: no, phase: row.phase, stage };
}

// ---- step 1: project fields -------------------------------------------------------------------------------
function dateOnly(v, field) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw invalid(field, 'format', 'Use the date format YYYY-MM-DD');
  const d = new Date(`${v}T00:00:00.000Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v || d.getUTCFullYear() < 2000 || d.getUTCFullYear() > 2100) {
    throw invalid(field, 'range', 'That date does not exist');
  }
  return v;
}

/** Validate and normalise the step 1 fields (§3 step 1). Pure: no database. */
export function validateProjectFields(input) {
  if (!isObj(input)) throw invalid('fields', 'type', 'Project fields are required');
  const pick = (a, b) => (input[a] !== undefined ? input[a] : input[b]);
  const title = lineText(input.title, 'title', LIMITS.TITLE, { optional: false });
  if (!title) throw invalid('title', 'required', 'Give the project a title');
  const brief = lineText(input.brief, 'brief', LIMITS.BRIEF, { allowNewline: true });
  let categories = pick('categories', 'categories_json');
  if (categories === undefined || categories === null) categories = [];
  if (!Array.isArray(categories)) throw invalid('categories', 'type');
  if (categories.length > LIMITS.CATEGORIES) throw invalid('categories', 'too_many', `Choose at most ${LIMITS.CATEGORIES} categories`);
  const seen = new Set();
  for (const c of categories) {
    if (typeof c !== 'string' || !CATEGORY_ID_RE.test(c)) throw invalid('categories', 'format');
    if (seen.has(c)) throw invalid('categories', 'duplicate');
    seen.add(c);
  }
  const qtyEstimate = intOf(pick('qtyEstimate', 'qty_estimate'), 'qtyEstimate', { min: 1, max: LIMITS.QTY_ESTIMATE, optional: true }) ?? null;
  const neededBy = dateOnly(pick('neededBy', 'needed_by'), 'neededBy');
  const budgetNote = lineText(pick('budgetNote', 'budget_note'), 'budgetNote', LIMITS.BUDGET_NOTE);
  const deliveryCity = lineText(pick('deliveryCity', 'delivery_city'), 'deliveryCity', LIMITS.DELIVERY_CITY);
  return { title, brief, categories: [...categories], qtyEstimate, neededBy, budgetNote, deliveryCity };
}

/** Project number PRJ-YY-NNN: the current year, then the next free sequence number of that year. */
async function nextProjectNo(db, year) {
  const yy = String(year % 100).padStart(2, '0');
  const rows = await db.prepare('SELECT project_no FROM client_projects WHERE project_no LIKE ?1').bind(`PRJ-${yy}-%`).all();
  let max = 0;
  for (const r of rows.results || []) {
    const n = Number.parseInt(String(r.project_no).split('-').pop(), 10);
    if (Number.isFinite(n) && n > max) max = n;
  }
  return `PRJ-${yy}-${String(max + 1).padStart(3, '0')}`;
}

/**
 * Create a project in phase BRIEF for the client. client_id comes from the caller (membership row), never
 * from the fields. Retries the number up to 5 times when two projects are created at the same moment.
 */
export async function createProject(db, args) {
  await prep(db);
  const clientId = clientIdOf(args?.clientId);
  const fields = validateProjectFields(args?.fields);
  const userId = lineText(args?.userId === undefined ? undefined : String(args.userId), 'userId', 40, { optional: false });
  if (!userId) throw invalid('userId', 'required');
  const createdBy = lineText(args?.createdBy, 'createdBy', 120, { optional: false }) || 'Client';
  const createdFor = args?.createdFor == null ? null : (lineText(args.createdFor, 'createdFor', 120) || null);
  const actor = actorOf(args?.actor || { kind: createdFor ? 'cyndi_admin' : 'client_user', id: createdFor || userId });
  const now = args?.now || nowIso();
  if (fields.categories.length) {
    const rows = [];
    for (const part of chunks(fields.categories)) {
      const res = await db.prepare(`SELECT id FROM showcase_categories WHERE client_id = ?1 AND id IN (${marks(part.length, 2)})`)
        .bind(clientId, ...part).all();
      rows.push(...(res.results || []));
    }
    const known = new Set(rows.map((r) => r.id));
    const missing = fields.categories.filter((c) => !known.has(c));
    if (missing.length) throw fail('UNKNOWN_CATEGORY', 'Unknown product category', { field: 'categories', ids: missing });
  }
  for (let attempt = 0; attempt < 5; attempt++) {
    const projectNo = await nextProjectNo(db, Number(now.slice(0, 4)));
    try {
      await runBatch(db, [
        rdxBind(db, `INSERT INTO client_projects
          (project_no, user_id, title, created_by, created_at, stage, status, shortlist_json, mockups_json, brief, delivery_city,
           updated_at, client_id, phase, categories_json, qty_estimate, needed_by, budget_note, created_for)
          VALUES (?1, ?2, ?3, ?4, ?5, 1, 'active', '[]', '[]', ?6, ?7, ?5, ?8, 'BRIEF', ?9, ?10, ?11, ?12, ?13)`, [
          projectNo, userId, fields.title, createdBy, now, fields.brief, fields.deliveryCity, clientId,
          JSON.stringify(fields.categories), fields.qtyEstimate, fields.neededBy, fields.budgetNote, createdFor,
        ]),
        auditStatement(db, {
          at: now, ...actor, clientId, entity: 'project', entityId: projectNo, action: 'project.create',
          after: { phase: 'BRIEF', categories: fields.categories.length },
        }, 'EXISTS (SELECT 1 FROM client_projects WHERE project_no = ?12 AND client_id = ?13)', [projectNo, clientId]),
      ]);
      await logActivity(db, projectNo, createdBy, 'project_created', 'Project created', createdFor ? 'admin' : 'client');
      return { projectNo, phase: 'BRIEF', fields };
    } catch (e) {
      if (e instanceof SelectionError && e.code === 'CONFLICT') continue; // number taken: choose the next one
      throw e;
    }
  }
  throw fail('CONFLICT', 'Could not allocate a project number, please retry');
}

// ---- project loading -----------------------------------------------------------------------------------
/**
 * THE rule for "this project cannot be picked yet because Cyndi has not published its Showcase list": no published list on a project
 * that is still open. Open decision (owner): projects without a curated list may later fall back to the full Showcase; switching that on
 * means changing this one function (the portal reads the `awaitingShowcase` flag the Shortlist list carries, never the rule itself).
 */
export function awaitsShowcaseList(project, publishedNos) {
  return !publishedNos.has(project.project_no) && !CLOSED_PHASES.includes(project.phase);
}
const PROJECT_COLS = 'project_no, client_id, title, phase, status, created_by, created_at, updated_at, shortlist_json';
async function loadProject(db, projectNo, clientId) {
  const row = await db.prepare(`SELECT ${PROJECT_COLS} FROM client_projects WHERE project_no = ?1 AND client_id = ?2`)
    .bind(projectNo, clientId).first();
  if (!row) throw notFound('Project not found');
  return row;
}
async function loadProjectAdmin(db, projectNo) {
  const row = await db.prepare(`SELECT ${PROJECT_COLS} FROM client_projects WHERE project_no = ?1`).bind(projectNo).first();
  if (!row) throw notFound('Project not found');
  if (row.client_id == null) throw fail('PROJECT_NO_CLIENT', 'The project has no client yet; assign a client first');
  return row;
}
/** client_id of a project (admin screens that call the client-scoped list functions), or null. */
export async function adminProjectClientId(db, projectNo) {
  await prep(db);
  const row = await db.prepare('SELECT client_id FROM client_projects WHERE project_no = ?1').bind(projectNoOf(projectNo)).first();
  return row?.client_id == null ? null : Number(row.client_id);
}

// ---- step 2: Showcase (D26: one list per project, no versions) -------------------------------------------
// project_showcases has ONE row per project; status 'draft' (hidden from the client) or 'published'.
// Cyndi may add or remove products at any time, also while published (no freeze, no version, no superseded).
// The first add / set creates the row as a draft. Admin functions take an optional clientId: when given, the
// project must belong to that client (NOT_FOUND otherwise); the SQL always uses the project's own client_id.
const SHOWCASE_COLS = 'project_no, client_id, status, published_at, updated_at, updated_by';
const OPEN_PHASES_SQL = () => phaseList(PROJECT_PHASES.filter((p) => !CLOSED_PHASES.includes(p)));
function showcaseOut(r, projectNo) {
  if (!r) return { projectNo, status: 'draft', publishedAt: null, updatedAt: null, updatedBy: null };
  return { projectNo: r.project_no, status: r.status, publishedAt: r.published_at || null, updatedAt: r.updated_at, updatedBy: r.updated_by };
}
async function loadShowcaseItems(db, projectNo, clientId) {
  const res = await db.prepare(`SELECT product_id, sort_order, note FROM project_showcase_items
    WHERE project_no = ?1 AND client_id = ?2 ORDER BY sort_order ASC, product_id ASC`).bind(projectNo, clientId).all();
  return (res.results || []).map((r) => ({ productId: r.product_id, sort: Number(r.sort_order), note: r.note }));
}
async function showcaseRow(db, projectNo, clientId) {
  return db.prepare(`SELECT ${SHOWCASE_COLS} FROM project_showcases WHERE project_no = ?1 AND client_id = ?2`).bind(projectNo, clientId).first();
}
/** The Showcase row when it is published, else null (what the client may see and choose from). */
async function publishedShowcase(db, projectNo, clientId) {
  const row = await showcaseRow(db, projectNo, clientId);
  return row && row.status === 'published' ? row : null;
}
/** Project of an admin Showcase call: scoped by clientId when given, else the project's own client. */
async function showcaseProject(db, args, { open = true } = {}) {
  const projectNo = projectNoOf(args?.projectNo);
  const project = args?.clientId === undefined || args?.clientId === null
    ? await loadProjectAdmin(db, projectNo)
    : await loadProject(db, projectNo, clientIdOf(args.clientId));
  if (project.client_id == null) throw fail('PROJECT_NO_CLIENT', 'The project has no client yet; assign a client first');
  if (open && CLOSED_PHASES.includes(project.phase)) throw fail('PROJECT_CLOSED', 'The project is closed');
  return { projectNo, project, clientId: Number(project.client_id) };
}
// SQL pieces. ?1 project_no, ?2 client_id are fixed by every statement that uses them.
const SC_PROJECT_OPEN_SQL = () => `EXISTS (SELECT 1 FROM client_projects WHERE project_no = ?1 AND client_id = ?2 AND phase IN (${OPEN_PHASES_SQL()}))
  AND NOT EXISTS (SELECT 1 FROM project_showcases WHERE project_no = ?1 AND client_id <> ?2)`;
const SC_ENSURE_ROW_SQL = `INSERT INTO project_showcases (project_no, client_id, status, updated_at, updated_by)
  SELECT ?1, ?2, 'draft', ?3, ?4 WHERE NOT EXISTS (SELECT 1 FROM project_showcases WHERE project_no = ?1)`;
const SC_TOUCH_SQL = 'UPDATE project_showcases SET updated_at = ?3, updated_by = ?4 WHERE project_no = ?1 AND client_id = ?2';

const showcaseAudit = (db, { at, actor, clientId, projectNo, action, before, after, cond, binds }) => auditStatement(db, {
  at, ...actor, clientId, entity: 'showcase', entityId: projectNo, action, before, after,
}, cond, binds);

async function showcaseView(db, projectNo, clientId, { clientMode, canViewPrice }) {
  const row = await showcaseRow(db, projectNo, clientId);
  if (clientMode && !(row && row.status === 'published')) return { showcase: null, items: [] };
  const items = await loadShowcaseItems(db, projectNo, clientId);
  const byId = new Map();
  // A hidden product is never offered to a client (owner decision A): the client loader leaves it out, so it is neither shown nor
  // counted. Cyndi's view keeps it (flagged `hidden: true`) so she can still see and remove it.
  for (const part of chunks(items.map((i) => i.productId))) {
    for (const [k, v] of await loadClientProductsById(db, clientId, part, PRODUCT_COLS, { includeHidden: !clientMode })) byId.set(k, v);
  }
  const out = [];
  for (const it of items) {
    const p = byId.get(it.productId);
    if (!p && clientMode) continue; // no longer in this client's catalogue, or hidden: not offered to the client
    out.push({
      productId: it.productId, sku: p ? (p.sku || p.id) : null, name: p ? p.name : null, image: p ? (p.image || '') : '',
      note: it.note, sort: it.sort, colors: p ? coloursOf(p) : [], sizes: p ? sizesOf(p) : [],
      ...(canViewPrice === true && p ? { priceTiers: parseArray(p.pricing_json) } : {}),
      ...(p && Number(p.hidden) === 1 ? { hidden: true } : {}),
    });
  }
  // Display extras for the client's Showcase page (category filter, MOQ, lead time, one image per colour). Read in a separate, optional
  // query: a database without these columns still answers the page, only without the extras.
  if (clientMode && out.length) {
    try {
      const extra = new Map();
      for (const part of chunks(out.map((i) => i.productId))) {
        const res = await db.prepare(`SELECT p.id, p.category_id, c.name AS category_name, p.moq, p.lead_time, p.colors_json
          FROM showcase_products p LEFT JOIN showcase_categories c ON c.id = p.category_id AND c.client_id = p.client_id
          WHERE p.client_id = ?1 AND p.id IN (${marks(part.length, 2)})`).bind(clientId, ...part).all();
        for (const r of res.results || []) extra.set(String(r.id), r);
      }
      for (const it of out) {
        const r = extra.get(it.productId);
        if (!r) continue;
        if (r.category_id) { it.categoryId = String(r.category_id); it.category = String(r.category_name || r.category_id); }
        if (Number(r.moq) > 0) it.moq = Number(r.moq);
        if (Number(r.lead_time) > 0) it.leadTime = Number(r.lead_time);
        const images = {};
        for (const c of parseArray(r.colors_json)) if (isObj(c) && typeof c.id === 'string' && typeof c.image === 'string' && c.image) images[c.id] = c.image;
        if (Object.keys(images).length) it.colorImages = images;
      }
    } catch { /* the extras are optional */ }
  }
  return { showcase: showcaseOut(row, projectNo), items: out };
}
/**
 * CYNDI's view of the Showcase of a project, any status (an empty project reads as a draft with no items). Products that
 * left the catalogue show name null so Cyndi can remove them. clientId is optional: when given the project must belong
 * to that client. Price tiers only with canViewPrice === true.
 * Item: { productId, sku, name, image, note, sort, colors, sizes, priceTiers? }. errors: NOT_FOUND, PROJECT_NO_CLIENT
 * The client's view adds, when known: categoryId, category (name), moq, leadTime, colorImages {colourId: url}.
 */
export async function getShowcase(db, args) {
  await prep(db);
  const { projectNo, clientId } = await showcaseProject(db, args, { open: false });
  return showcaseView(db, projectNo, clientId, { clientMode: false, canViewPrice: args?.canViewPrice });
}
/**
 * The CLIENT's view: only a published Showcase, otherwise { showcase: null, items: [] }. clientId is required and
 * scopes the project (NOT_FOUND for another client's project). Price tiers only with canViewPrice === true.
 */
export async function getPublishedShowcase(db, args) {
  await prep(db);
  const clientId = clientIdOf(args?.clientId);
  const projectNo = projectNoOf(args?.projectNo);
  await loadProject(db, projectNo, clientId);
  return showcaseView(db, projectNo, clientId, { clientMode: true, canViewPrice: args?.canViewPrice });
}

function normaliseItems(list) {
  if (!Array.isArray(list)) throw invalid('items', 'type');
  if (list.length > LIMITS.MAX_SHOWCASE_ITEMS) throw fail('LIMIT_EXCEEDED', `A Showcase holds at most ${LIMITS.MAX_SHOWCASE_ITEMS} products`, { field: 'items' });
  const seen = new Set();
  return list.map((it, index) => {
    if (!isObj(it) || typeof it.productId !== 'string' || !it.productId || it.productId.length > LIMITS.PRODUCT_ID) throw invalid('items', 'productId');
    if (seen.has(it.productId)) throw invalid('items', 'duplicate');
    seen.add(it.productId);
    return { p: it.productId, s: index, n: lineText(it.note, 'items.note', LIMITS.NOTE) };
  });
}
/**
 * Every id must be a product of this client that is offered (hidden = 0). A hidden product answers like an unknown one
 * (UNKNOWN_PRODUCT). `keepListedProjectNo`: a hidden product that is already on THAT project's list may stay when the whole list is
 * replaced (nothing is added; Cyndi removes it by leaving it out).
 */
async function assertCatalogProducts(db, clientId, ids, keepListedProjectNo = null) {
  const found = new Set();
  for (const part of chunks(ids)) {
    const res = await db.prepare(`SELECT id FROM showcase_products p WHERE client_id = ?1 AND id IN (${marks(part.length, 3)})
      AND (COALESCE(hidden, 0) = 0 OR (?2 IS NOT NULL AND EXISTS (SELECT 1 FROM project_showcase_items x WHERE x.project_no = ?2 AND x.client_id = ?1 AND x.product_id = p.id)))`)
      .bind(clientId, keepListedProjectNo, ...part).all();
    for (const r of res.results || []) found.add(r.id);
  }
  const unknown = ids.filter((id) => !found.has(id));
  if (unknown.length) throw fail('UNKNOWN_PRODUCT', 'Some products are not in this client\'s catalogue', { productIds: unknown });
}
// ?1 project_no, ?2 client_id. Hidden products are refused, except (keepListed) one that is already on this project's list.
const ALL_IN_CATALOG_SQL = (idsParam, { keepListed = false } = {}) => `NOT EXISTS (SELECT 1 FROM json_each(${idsParam}) j WHERE NOT EXISTS (
  SELECT 1 FROM showcase_products p WHERE p.id = j.value AND p.client_id = ?2 AND (COALESCE(p.hidden, 0) = 0${keepListed
    ? ' OR EXISTS (SELECT 1 FROM project_showcase_items x WHERE x.project_no = ?1 AND x.client_id = ?2 AND x.product_id = p.id)' : ''})))`;
async function countItems(db, projectNo) {
  return Number((await db.prepare('SELECT COUNT(*) AS n FROM project_showcase_items WHERE project_no = ?1').bind(projectNo).first())?.n);
}
const guardToConflict = (e) => {
  if (e instanceof GuardFailure || (e instanceof SelectionError && e.code === 'CONFLICT')) return fail('CONFLICT', 'The Showcase changed at the same moment, please retry');
  return e;
};

/**
 * Replace the whole product list (order = position). Allowed in any status, an empty list too. Creates the Showcase
 * as a draft when the project has none. items = [{productId, note?}]. One batch.
 * errors: NOT_FOUND, PROJECT_NO_CLIENT, PROJECT_CLOSED, INVALID_INPUT, LIMIT_EXCEEDED, UNKNOWN_PRODUCT, CONFLICT
 */
export async function setShowcaseItems(db, args) {
  await prep(db);
  const actor = actorOf(args?.actor, ['cyndi_admin']);
  const now = args?.now || nowIso();
  const { projectNo, clientId } = await showcaseProject(db, args);
  const items = normaliseItems(args?.items);
  await assertCatalogProducts(db, clientId, items.map((i) => i.p), projectNo);
  const before = await countItems(db, projectNo);
  const payload = JSON.stringify(items);
  const ids = JSON.stringify(items.map((i) => i.p));
  const statements = [
    guardStmt(db, `${SC_PROJECT_OPEN_SQL()} AND ${ALL_IN_CATALOG_SQL('?5', { keepListed: true })}`, [projectNo, clientId, now, actor.actorId, ids]),
    rdxBind(db, SC_ENSURE_ROW_SQL, [projectNo, clientId, now, actor.actorId]),
    rdxBind(db, SC_TOUCH_SQL, [projectNo, clientId, now, actor.actorId]),
    rdxBind(db, 'DELETE FROM project_showcase_items WHERE project_no = ?1 AND client_id = ?2', [projectNo, clientId]),
  ];
  if (items.length) {
    statements.push(rdxBind(db, `INSERT INTO project_showcase_items (project_no, client_id, product_id, note, sort_order, created_at)
      SELECT ?1, ?2, json_extract(j.value, '$.p'), json_extract(j.value, '$.n'), json_extract(j.value, '$.s'), ?3 FROM json_each(?4) j`,
    [projectNo, clientId, now, payload]));
  }
  statements.push(
    showcaseAudit(db, {
      at: now, actor, clientId, projectNo, action: 'showcase.items_set', before: { count: before }, after: { count: items.length },
      cond: 'EXISTS (SELECT 1 FROM project_showcases WHERE project_no = ?12 AND client_id = ?13)', binds: [projectNo, clientId],
    }),
    guardStmt(db, 'EXISTS (SELECT 1 FROM project_showcases WHERE project_no = ?1 AND client_id = ?2) AND (SELECT COUNT(*) FROM project_showcase_items WHERE project_no = ?1) = ?3',
      [projectNo, clientId, items.length]),
  );
  try { await runBatch(db, statements); } catch (e) { throw guardToConflict(e); }
  return showcaseView(db, projectNo, clientId, { clientMode: false });
}

/** Add one product at the end of the list (creates the draft Showcase when there is none). A product that is already
 *  on the list is a no-op: { added: false }. errors: NOT_FOUND, PROJECT_CLOSED, INVALID_INPUT, UNKNOWN_PRODUCT, LIMIT_EXCEEDED */
export async function addShowcaseItem(db, args) {
  await prep(db);
  const actor = actorOf(args?.actor, ['cyndi_admin']);
  const now = args?.now || nowIso();
  const { projectNo, clientId } = await showcaseProject(db, args);
  if (typeof args?.productId !== 'string' || !args.productId || args.productId.length > LIMITS.PRODUCT_ID) throw invalid('productId', 'required');
  const productId = args.productId;
  const note = lineText(args?.note, 'note', LIMITS.NOTE);
  await assertCatalogProducts(db, clientId, [productId]);
  const present = await db.prepare('SELECT 1 AS x FROM project_showcase_items WHERE project_no = ?1 AND client_id = ?2 AND product_id = ?3')
    .bind(projectNo, clientId, productId).first();
  if (present) return { added: false, ...(await showcaseView(db, projectNo, clientId, { clientMode: false })) };
  const n = await countItems(db, projectNo);
  if (n >= LIMITS.MAX_SHOWCASE_ITEMS) throw fail('LIMIT_EXCEEDED', `A Showcase holds at most ${LIMITS.MAX_SHOWCASE_ITEMS} products`, { field: 'items' });
  const statements = [
    guardStmt(db, `${SC_PROJECT_OPEN_SQL()} AND ${ALL_IN_CATALOG_SQL('?6')}
      AND NOT EXISTS (SELECT 1 FROM project_showcase_items WHERE project_no = ?1 AND product_id = ?5)
      AND (SELECT COUNT(*) FROM project_showcase_items WHERE project_no = ?1) < ?7`,
    [projectNo, clientId, now, actor.actorId, productId, JSON.stringify([productId]), LIMITS.MAX_SHOWCASE_ITEMS]),
    rdxBind(db, SC_ENSURE_ROW_SQL, [projectNo, clientId, now, actor.actorId]),
    rdxBind(db, SC_TOUCH_SQL, [projectNo, clientId, now, actor.actorId]),
    rdxBind(db, `INSERT INTO project_showcase_items (project_no, client_id, product_id, note, sort_order, created_at)
      SELECT ?1, ?2, ?3, ?4, COALESCE(MAX(sort_order), -1) + 1, ?5 FROM project_showcase_items WHERE project_no = ?1
        AND EXISTS (SELECT 1 FROM showcase_products WHERE id = ?3 AND client_id = ?2 AND COALESCE(hidden, 0) = 0)`,
    [projectNo, clientId, productId, note, now]),
    showcaseAudit(db, {
      at: now, actor, clientId, projectNo, action: 'showcase.item_add', after: { productId, count: n + 1 },
      cond: 'EXISTS (SELECT 1 FROM project_showcase_items WHERE project_no = ?12 AND product_id = ?13)', binds: [projectNo, productId],
    }),
    guardStmt(db, 'EXISTS (SELECT 1 FROM project_showcase_items WHERE project_no = ?1 AND client_id = ?2 AND product_id = ?3)', [projectNo, clientId, productId]),
  ];
  try { await runBatch(db, statements); } catch (e) {
    if (e instanceof GuardFailure) {
      const again = await db.prepare('SELECT 1 AS x FROM project_showcase_items WHERE project_no = ?1 AND product_id = ?2').bind(projectNo, productId).first();
      if (again) return { added: false, ...(await showcaseView(db, projectNo, clientId, { clientMode: false })) };
    }
    throw guardToConflict(e);
  }
  return { added: true, ...(await showcaseView(db, projectNo, clientId, { clientMode: false })) };
}

/** Remove one product. Draft sheet lines that use it stay and are flagged notOffered on read. A product that is not on
 *  the list is a no-op: { removed: false }. errors: NOT_FOUND, PROJECT_CLOSED, INVALID_INPUT */
export async function removeShowcaseItem(db, args) {
  await prep(db);
  const actor = actorOf(args?.actor, ['cyndi_admin']);
  const now = args?.now || nowIso();
  const { projectNo, clientId } = await showcaseProject(db, args);
  if (typeof args?.productId !== 'string' || !args.productId || args.productId.length > LIMITS.PRODUCT_ID) throw invalid('productId', 'required');
  const productId = args.productId;
  const present = await db.prepare('SELECT 1 AS x FROM project_showcase_items WHERE project_no = ?1 AND client_id = ?2 AND product_id = ?3')
    .bind(projectNo, clientId, productId).first();
  if (!present) return { removed: false, ...(await showcaseView(db, projectNo, clientId, { clientMode: false })) };
  const n = await countItems(db, projectNo);
  const statements = [
    guardStmt(db, `${SC_PROJECT_OPEN_SQL()} AND EXISTS (SELECT 1 FROM project_showcase_items WHERE project_no = ?1 AND client_id = ?2 AND product_id = ?5)`,
      [projectNo, clientId, now, actor.actorId, productId]),
    rdxBind(db, SC_TOUCH_SQL, [projectNo, clientId, now, actor.actorId]),
    rdxBind(db, 'DELETE FROM project_showcase_items WHERE project_no = ?1 AND client_id = ?2 AND product_id = ?3', [projectNo, clientId, productId]),
    showcaseAudit(db, {
      at: now, actor, clientId, projectNo, action: 'showcase.item_remove', before: { productId, count: n }, after: { count: n - 1 },
      cond: 'NOT EXISTS (SELECT 1 FROM project_showcase_items WHERE project_no = ?12 AND product_id = ?13)', binds: [projectNo, productId],
    }),
    guardStmt(db, 'NOT EXISTS (SELECT 1 FROM project_showcase_items WHERE project_no = ?1 AND product_id = ?2)', [projectNo, productId]),
  ];
  try { await runBatch(db, statements); } catch (e) {
    if (e instanceof GuardFailure) {
      const again = await db.prepare('SELECT 1 AS x FROM project_showcase_items WHERE project_no = ?1 AND product_id = ?2').bind(projectNo, productId).first();
      if (!again) return { removed: false, ...(await showcaseView(db, projectNo, clientId, { clientMode: false })) };
    }
    throw guardToConflict(e);
  }
  return { removed: true, ...(await showcaseView(db, projectNo, clientId, { clientMode: false })) };
}

/** draft -> published: the client sees the list from now on. Needs at least one product. BRIEF -> SHOWCASE. Publishing a
 *  published Showcase changes nothing. errors: NOT_FOUND, PROJECT_NO_CLIENT, PROJECT_CLOSED, EMPTY_SHOWCASE, UNKNOWN_PRODUCT, CONFLICT */
export async function publishShowcase(db, args) {
  await prep(db);
  const actor = actorOf(args?.actor, ['cyndi_admin']);
  const now = args?.now || nowIso();
  const { projectNo, project, clientId } = await showcaseProject(db, args);
  const row = await showcaseRow(db, projectNo, clientId);
  if (row && row.status === 'published') return showcaseView(db, projectNo, clientId, { clientMode: false });
  const items = await loadShowcaseItems(db, projectNo, clientId);
  if (!items.length) throw fail('EMPTY_SHOWCASE', 'Add at least one product before publishing');
  await assertCatalogProducts(db, clientId, items.map((i) => i.productId));
  const movesPhase = project.phase === 'BRIEF';
  const statements = [
    guardStmt(db, `${SC_PROJECT_OPEN_SQL()} AND ${ALL_IN_CATALOG_SQL('?5')}
      AND EXISTS (SELECT 1 FROM project_showcases WHERE project_no = ?1 AND client_id = ?2 AND status = 'draft')
      AND EXISTS (SELECT 1 FROM project_showcase_items WHERE project_no = ?1)`,
    [projectNo, clientId, now, actor.actorId, JSON.stringify(items.map((i) => i.productId))]),
    rdxBind(db, `UPDATE project_showcases SET status = 'published', published_at = ?3, updated_at = ?3, updated_by = ?4
      WHERE project_no = ?1 AND client_id = ?2 AND status = 'draft'`, [projectNo, clientId, now, actor.actorId]),
  ];
  if (movesPhase) statements.push(phaseStmt(db, { projectNo, clientId, from: 'BRIEF', to: 'SHOWCASE', now }));
  statements.push(showcaseAudit(db, {
    at: now, actor, clientId, projectNo, action: 'showcase.publish', before: { status: 'draft' }, after: { status: 'published', count: items.length },
    cond: "EXISTS (SELECT 1 FROM project_showcases WHERE project_no = ?12 AND status = 'published')", binds: [projectNo],
  }));
  if (movesPhase) statements.push(phaseAuditStmt(db, { projectNo, clientId, actor, from: 'BRIEF', to: 'SHOWCASE', now }));
  statements.push(guardStmt(db, "EXISTS (SELECT 1 FROM project_showcases WHERE project_no = ?1 AND client_id = ?2 AND status = 'published')", [projectNo, clientId]));
  try { await runBatch(db, statements); } catch (e) {
    if (e instanceof GuardFailure) {
      const again = await showcaseRow(db, projectNo, clientId);
      if (again && again.status === 'published') return showcaseView(db, projectNo, clientId, { clientMode: false }); // somebody else published it
      throw fail('CONFLICT', 'The Showcase changed at the same moment, please retry');
    }
    throw e;
  }
  await logActivity(db, projectNo, 'Cyndi Global', 'showcase_published', 'Showcase published', 'admin');
  return showcaseView(db, projectNo, clientId, { clientMode: false });
}

/** published -> draft: the list is hidden from the client and no new sheet lines can be added. Sheets are not touched
 *  (existing lines keep their state). Unpublishing a Showcase that is not published changes nothing.
 *  errors: NOT_FOUND, PROJECT_NO_CLIENT, PROJECT_CLOSED */
export async function unpublishShowcase(db, args) {
  await prep(db);
  const actor = actorOf(args?.actor, ['cyndi_admin']);
  const now = args?.now || nowIso();
  const { projectNo, clientId } = await showcaseProject(db, args);
  const row = await showcaseRow(db, projectNo, clientId);
  if (!row || row.status !== 'published') return showcaseView(db, projectNo, clientId, { clientMode: false });
  const n = await countItems(db, projectNo);
  const statements = [
    guardStmt(db, `${SC_PROJECT_OPEN_SQL()} AND EXISTS (SELECT 1 FROM project_showcases WHERE project_no = ?1 AND client_id = ?2 AND status = 'published')`,
      [projectNo, clientId]),
    rdxBind(db, "UPDATE project_showcases SET status = 'draft', updated_at = ?3, updated_by = ?4 WHERE project_no = ?1 AND client_id = ?2 AND status = 'published'",
      [projectNo, clientId, now, actor.actorId]),
    showcaseAudit(db, {
      at: now, actor, clientId, projectNo, action: 'showcase.unpublish', before: { status: 'published', count: n }, after: { status: 'draft' },
      cond: "EXISTS (SELECT 1 FROM project_showcases WHERE project_no = ?12 AND status = 'draft')", binds: [projectNo],
    }),
    guardStmt(db, "EXISTS (SELECT 1 FROM project_showcases WHERE project_no = ?1 AND client_id = ?2 AND status = 'draft')", [projectNo, clientId]),
  ];
  try { await runBatch(db, statements); } catch (e) {
    if (e instanceof GuardFailure) {
      const again = await showcaseRow(db, projectNo, clientId);
      if (again && again.status === 'draft') return showcaseView(db, projectNo, clientId, { clientMode: false });
    }
    throw guardToConflict(e);
  }
  return showcaseView(db, projectNo, clientId, { clientMode: false });
}


const PRODUCT_COLS = 'id, sku, name, image, colors_json, sizes_json, pricing_json';
function tierUnitPrice(pricing, quantity) {
  const tiers = parseArray(pricing)
    .filter((t) => t && Number.isFinite(Number(t.quantity)) && Number.isFinite(Number(t.price)))
    .sort((a, b) => Number(a.quantity) - Number(b.quantity));
  if (!tiers.length) return 0;
  let price = Number(tiers[0].price);
  for (const t of tiers) if (quantity >= Number(t.quantity)) price = Number(t.price);
  return round2(price);
}
const coloursOf = (p) => parseArray(p?.colors_json).filter(isObj).filter((c) => typeof c.id === 'string' && COLOUR_ID_RE.test(c.id))
  .map((c) => ({ id: c.id, name: String(c.name ?? ''), hex: String(c.hex ?? '') }));
const sizesOf = (p) => parseArray(p?.sizes_json).filter((s) => typeof s === 'string');

// ---- step 3: content hash, variants -------------------------------------------------------------------
function normLine(l) {
  return {
    productId: String(l.productId ?? l.product_id ?? ''),
    colorId: String(l.colorId ?? l.color_id ?? ''),
    size: String(l.size ?? ''),
    qty: Number(l.qty),
    note: String(l.note ?? ''),
  };
}
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
/**
 * SHA-256 over the lines in a fixed order (product, colour, size), independent of line numbers and of the
 * order they were added. A change to any of product, colour, size, quantity or note changes the hash.
 */
export async function computeContentHash(lines) {
  if (!Array.isArray(lines)) throw invalid('lines', 'type');
  const rows = lines.map(normLine).sort((a, b) => cmp(a.productId, b.productId) || cmp(a.colorId, b.colorId) || cmp(a.size, b.size));
  const payload = JSON.stringify(['sel1', rows.map((r) => [r.productId, r.colorId, r.size, r.qty, r.note])]);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(payload));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Colour and size of a line against the product (the inventory convention): a product with colours needs one of
 * their ids, a product without colours takes ''; the same for sizes. Omitted values default to '' only for
 * products that have none.
 */
function resolveVariant(product, colorId, size) {
  const allColours = parseArray(product.colors_json);
  const validColours = coloursOf(product);
  const sizes = sizesOf(product);
  let colour = null;
  if (allColours.length) {
    if (typeof colorId !== 'string' || !colorId) throw fail('INVALID_COLOUR', 'Choose a colour', { field: 'colorId', reason: 'required' });
    colour = validColours.find((c) => c.id === colorId) || null;
    if (!colour) throw fail('INVALID_COLOUR', 'That colour is not available for this product', { field: 'colorId', reason: 'unknown' });
  } else if (colorId !== undefined && colorId !== '') {
    throw fail('INVALID_COLOUR', 'This product has no colours', { field: 'colorId', reason: 'none' });
  }
  if (sizes.length) {
    if (typeof size !== 'string' || !size) throw fail('INVALID_SIZE', 'Choose a size', { field: 'size', reason: 'required' });
    if (!sizes.includes(size)) throw fail('INVALID_SIZE', 'That size is not available for this product', { field: 'size', reason: 'unknown' });
  } else if (size !== undefined && size !== '') {
    throw fail('INVALID_SIZE', 'This product has no sizes', { field: 'size', reason: 'none' });
  }
  return { colorId: colour ? colour.id : '', colorName: colour ? colour.name : '', size: sizes.length ? size : '' };
}
const defaultVariant = (product) => {
  const colours = parseArray(product.colors_json);
  const first = colours.length ? colours[0] : null;
  const sizes = sizesOf(product);
  return {
    colorId: colours.length ? (isObj(first) && typeof first.id === 'string' && COLOUR_ID_RE.test(first.id) ? first.id : null) : '',
    size: sizes.length ? sizes[0] : '',
  };
};

// ---- step 3: sheet loading ----------------------------------------------------------------------------
// D27 (2026-11-27): ONE row per project in selection_sheets (primary key project_no) and no history of earlier versions.
// Lines are keyed by (project_no, line_no). status is 'draft' or 'confirmed'. `revision` starts at 1 and goes up by one on
// every confirm and on every reopen; content_hash is set at confirm and cleared at reopen.
const SHEET_COLS = `project_no, client_id, status, revision, content_hash, confirmed_by, confirmed_at,
  confirmed_ip_hash, created_by, created_at, updated_at`;
async function sheetRow(db, projectNo, clientId) {
  return db.prepare(`SELECT ${SHEET_COLS} FROM selection_sheets WHERE project_no = ?1 AND client_id = ?2`)
    .bind(projectNo, clientId).first();
}
async function draftSheet(db, projectNo, clientId) {
  const row = await sheetRow(db, projectNo, clientId);
  return row && row.status === 'draft' ? row : null;
}
async function sheetLines(db, projectNo) {
  const res = await db.prepare(`SELECT line_no, product_id, color_id, size, qty, note FROM selection_sheet_lines
    WHERE project_no = ?1 ORDER BY line_no ASC`).bind(projectNo).all();
  return res.results || [];
}
function sheetBrief(r, lines, hash) {
  return {
    projectNo: r.project_no, revision: Number(r.revision), status: r.status,
    contentHash: hash ?? r.content_hash ?? null, confirmedAt: r.confirmed_at || null,
    ...(lines ? { lineCount: lines.length, unitCount: lines.reduce((s, l) => s + Number(l.qty), 0) } : {}),
  };
}
async function sheetOut(db, row) {
  const lines = await sheetLines(db, row.project_no);
  const hash = row.status === 'draft' ? await computeContentHash(lines) : row.content_hash;
  return sheetBrief(row, lines, hash);
}
const lineOut = (l) => ({
  lineNo: Number(l.line_no), productId: l.product_id, colorId: l.color_id, size: l.size, qty: Number(l.qty), note: l.note,
});
function checkExpectedRevision(sheet, expected) {
  if (expected !== undefined && Number(sheet.revision) !== expected) {
    throw fail('STALE_VERSION', 'The selection sheet changed, please reload', { currentRevision: Number(sheet.revision) });
  }
}

/** The draft the client may edit, or the precise reason there is none. */
async function requireDraft(db, projectNo, clientId, expectedRevision) {
  const project = await loadProject(db, projectNo, clientId);
  const sheet = await draftSheet(db, projectNo, clientId);
  if (!sheet) {
    const any = await sheetRow(db, projectNo, clientId);
    throw fail('NOT_DRAFT', 'There is no draft selection sheet', { latestStatus: any ? any.status : null });
  }
  checkExpectedRevision(sheet, expectedRevision);
  return { project, sheet };
}

// The SQL form of "the sheet may still be edited": used as the first statement of every line write.
// ?1 project_no, ?2 client_id, ?3 the revision the caller read.
const DRAFT_EDITABLE_SQL = `EXISTS (SELECT 1 FROM selection_sheets s JOIN client_projects p ON p.project_no = s.project_no AND p.client_id = s.client_id
  WHERE s.project_no = ?1 AND s.client_id = ?2 AND s.status = 'draft' AND s.revision = ?3 AND p.phase = 'SHOWCASE')`;
// Every line write also moves updated_at of the (draft) sheet. ?1 project_no, ?2 now.
const TOUCH_SHEET_SQL = "UPDATE selection_sheets SET updated_at = ?2 WHERE project_no = ?1 AND status = 'draft'";

async function createDraft(db, args, { reuse }) {
  await prep(db);
  const clientId = clientIdOf(args?.clientId);
  const projectNo = projectNoOf(args?.projectNo);
  const actor = actorOf(args?.actor);
  const now = args?.now || nowIso();
  const project = await loadProject(db, projectNo, clientId);
  const existing = await sheetRow(db, projectNo, clientId);
  if (existing && existing.status === 'draft') {
    if (reuse) return sheetOut(db, existing);
    throw fail('DRAFT_EXISTS', 'A draft selection sheet already exists', { projectNo });
  }
  const showcase = await publishedShowcase(db, projectNo, clientId);
  if (project.phase === 'BRIEF' || !showcase) {
    if (CLOSED_PHASES.includes(project.phase)) throw fail('WRONG_PHASE', 'The project is closed', { phase: project.phase });
    throw fail('NO_PUBLISHED_SHOWCASE', 'Cyndi has not published a Showcase for this project yet');
  }
  if (project.phase !== 'SHOWCASE') {
    if (['SELECTION_CONFIRMED', 'MOCKUP_APPROVED'].includes(project.phase)) throw fail('ALREADY_CONFIRMED', 'The selection is confirmed; reopen it to change it', { phase: project.phase });
    throw fail('WRONG_PHASE', 'The selection can no longer be changed', { phase: project.phase });
  }
  if (existing && existing.status === 'confirmed') throw fail('ALREADY_CONFIRMED', 'The selection is confirmed; reopen it to change it');
  try {
    await runBatch(db, [
      guardStmt(db, `EXISTS (SELECT 1 FROM client_projects WHERE project_no = ?1 AND client_id = ?2 AND phase = 'SHOWCASE')
        AND EXISTS (SELECT 1 FROM project_showcases WHERE project_no = ?1 AND client_id = ?2 AND status = 'published')
        AND NOT EXISTS (SELECT 1 FROM selection_sheets WHERE project_no = ?1)`,
      [projectNo, clientId]),
      rdxBind(db, `INSERT INTO selection_sheets (project_no, client_id, status, revision, created_by, created_at, updated_at)
        VALUES (?1, ?2, 'draft', 1, ?3, ?4, ?4)`, [projectNo, clientId, actor.actorId, now]),
      auditStatement(db, {
        at: now, ...actor, clientId, entity: 'selection_sheet', entityId: projectNo, action: 'selection.create',
        after: { status: 'draft', revision: 1 },
      }, "EXISTS (SELECT 1 FROM selection_sheets WHERE project_no = ?12 AND status = 'draft')", [projectNo]),
      guardStmt(db, "EXISTS (SELECT 1 FROM selection_sheets WHERE project_no = ?1 AND status = 'draft')", [projectNo]),
    ]);
  } catch (e) {
    if (e instanceof GuardFailure || (e instanceof SelectionError && e.code === 'CONFLICT')) {
      const d = await draftSheet(db, projectNo, clientId);
      if (d && reuse) return sheetOut(db, d);
      if (d) throw fail('DRAFT_EXISTS', 'A draft selection sheet already exists', { projectNo });
      throw fail('CONFLICT', 'The project changed at the same moment, please retry');
    }
    throw e;
  }
  return sheetOut(db, await draftSheet(db, projectNo, clientId));
}
export const createDraftSheet = (db, args) => createDraft(db, args, { reuse: false });
export const ensureDraftSheet = (db, args) => createDraft(db, args, { reuse: true });

/**
 * The product of this client when it is on the project's Showcase AND the Showcase is published. NO_PUBLISHED_SHOWCASE when
 * the Showcase is a draft or missing; NOT_IN_SHOWCASE for a product that is not on the list (also another client's product
 * and unknown ids).
 */
async function productInShowcase(db, clientId, projectNo, productId) {
  const showcase = await publishedShowcase(db, projectNo, clientId);
  if (!showcase) throw fail('NO_PUBLISHED_SHOWCASE', 'Cyndi has not published a Showcase for this project yet');
  const row = await db.prepare(`SELECT ${PRODUCT_COLS} FROM showcase_products p
    WHERE p.id = ?1 AND p.client_id = ?2 AND COALESCE(p.hidden, 0) = 0 AND EXISTS (SELECT 1 FROM project_showcase_items i WHERE i.project_no = ?3 AND i.client_id = ?2 AND i.product_id = p.id)`)
    .bind(productId, clientId, projectNo).first();
  if (!row) throw fail('NOT_IN_SHOWCASE', 'That product is not in this project\'s Showcase');
  return { product: row };
}
function guardFailureToDraftError() {
  return fail('NOT_DRAFT', 'The selection sheet is no longer a draft');
}

export async function addLine(db, args) {
  await prep(db);
  const clientId = clientIdOf(args?.clientId);
  const projectNo = projectNoOf(args?.projectNo);
  actorOf(args?.actor);
  if (typeof args?.productId !== 'string' || !args.productId || args.productId.length > LIMITS.PRODUCT_ID) throw invalid('productId', 'required');
  if (args.colorId !== undefined && args.colorId !== null && (typeof args.colorId !== 'string' || args.colorId.length > LIMITS.COLOUR_ID)) throw invalid('colorId', 'type');
  if (args.size !== undefined && args.size !== null && (typeof args.size !== 'string' || args.size.length > LIMITS.SIZE)) throw invalid('size', 'type');
  const useDefaults = args?.useDefaults === true;
  if (useDefaults && (args.colorId || args.size)) throw invalid('useDefaults', 'conflict');
  const qty = useDefaults && args?.qty === undefined ? 1 : intOf(args?.qty, 'qty', { min: 1, max: LIMITS.QTY });
  const note = lineText(args?.note, 'note', LIMITS.NOTE);
  const expectedRevision = intOf(args?.expectedRevision, 'expectedRevision', { optional: true });
  const now = args?.now || nowIso();
  const { sheet } = await requireDraft(db, projectNo, clientId, expectedRevision);
  const { product } = await productInShowcase(db, clientId, projectNo, args.productId);
  let variant;
  if (useDefaults) {
    // "Add the product only" from the Showcase: first colour, first size, as the old shortlist did. A product that is already
    // on the sheet (any variant) is left alone, so a double click or a second tab never writes a second line.
    const present = await db.prepare('SELECT line_no, product_id, color_id, size, qty, note FROM selection_sheet_lines WHERE project_no = ?1 AND product_id = ?2 ORDER BY line_no ASC LIMIT 1')
      .bind(projectNo, product.id).first();
    if (present) return { sheet: await sheetOut(db, sheet), line: lineOut(present), added: false };
    variant = defaultVariant(product);
    if (variant.colorId === null) throw fail('INVALID_COLOUR', 'This product\'s first colour has no id; choose the colour in the Shortlist tab', { field: 'colorId', reason: 'no_id' });
    const first = parseArray(product.colors_json)[0];
    variant.colorName = isObj(first) && typeof first.name === 'string' ? first.name : '';
  } else {
    variant = resolveVariant(product, args.colorId ?? undefined, args.size ?? undefined);
  }
  const count = await db.prepare('SELECT COUNT(*) AS n FROM selection_sheet_lines WHERE project_no = ?1').bind(projectNo).first();
  if (Number(count.n) >= LIMITS.MAX_LINES) throw fail('LINE_LIMIT', `A selection sheet holds at most ${LIMITS.MAX_LINES} lines`);
  try {
    await runBatch(db, [
      guardStmt(db, `${DRAFT_EDITABLE_SQL}
        AND (SELECT COUNT(*) FROM selection_sheet_lines WHERE project_no = ?1) < ?4
        AND EXISTS (SELECT 1 FROM project_showcase_items WHERE project_no = ?1 AND client_id = ?2 AND product_id = ?5)
        AND EXISTS (SELECT 1 FROM showcase_products WHERE id = ?5 AND client_id = ?2 AND COALESCE(hidden, 0) = 0)
        AND EXISTS (SELECT 1 FROM project_showcases WHERE project_no = ?1 AND client_id = ?2 AND status = 'published')`,
      [projectNo, clientId, sheet.revision, LIMITS.MAX_LINES, product.id]),
      rdxBind(db, `INSERT INTO selection_sheet_lines (project_no, line_no, product_id, color_id, size, qty, note)
        SELECT ?1, COALESCE(MAX(line_no), 0) + 1, ?2, ?3, ?4, ?5, ?6 FROM selection_sheet_lines WHERE project_no = ?1`,
      [projectNo, product.id, variant.colorId, variant.size, qty, note]),
      rdxBind(db, TOUCH_SHEET_SQL, [projectNo, now]),
    ]);
  } catch (e) {
    if (e instanceof GuardFailure) {
      await diagnoseDraftChange(db, projectNo, clientId, sheet);
      if (!(await publishedShowcase(db, projectNo, clientId))) throw fail('NO_PUBLISHED_SHOWCASE', 'Cyndi has not published a Showcase for this project yet');
      const inSc = await db.prepare('SELECT 1 AS x FROM project_showcase_items WHERE project_no = ?1 AND client_id = ?2 AND product_id = ?3')
        .bind(projectNo, clientId, product.id).first();
      if (!inSc) throw fail('NOT_IN_SHOWCASE', 'That product is not in this project\'s Showcase');
      if ((await hiddenProductIds(db, clientId, [product.id])).size) throw fail('NOT_IN_SHOWCASE', 'That product is not in this project\'s Showcase');
      const count2 = await db.prepare('SELECT COUNT(*) AS n FROM selection_sheet_lines WHERE project_no = ?1').bind(projectNo).first();
      if (Number(count2.n) >= LIMITS.MAX_LINES) throw fail('LINE_LIMIT', `A selection sheet holds at most ${LIMITS.MAX_LINES} lines`);
      throw fail('CONFLICT', 'The selection sheet changed at the same moment, please retry');
    }
    throw e;
  }
  const row = await db.prepare(`SELECT line_no, product_id, color_id, size, qty, note FROM selection_sheet_lines
    WHERE project_no = ?1 AND product_id = ?2 AND color_id = ?3 AND size = ?4`).bind(projectNo, product.id, variant.colorId, variant.size).first();
  return { sheet: await sheetOut(db, sheet), line: lineOut(row) };
}

/**
 * After a failed guard of a line write: throw what changed underneath the caller (draft gone, a newer revision, wrong
 * phase). Returns normally when the draft is still the same one, so the caller can look at its own reasons.
 */
async function diagnoseDraftChange(db, projectNo, clientId, sheet) {
  const now = await draftSheet(db, projectNo, clientId);
  if (!now) throw guardFailureToDraftError();
  if (Number(now.revision) !== Number(sheet.revision)) throw fail('STALE_VERSION', 'The selection sheet changed, please reload', { currentRevision: Number(now.revision) });
  const proj = await db.prepare('SELECT phase FROM client_projects WHERE project_no = ?1 AND client_id = ?2').bind(projectNo, clientId).first();
  if (!proj || proj.phase !== 'SHOWCASE') throw fail('WRONG_PHASE', 'The selection can no longer be changed');
}

async function loadOwnLine(db, projectNo, lineNo) {
  const row = await db.prepare(`SELECT line_no, product_id, color_id, size, qty, note FROM selection_sheet_lines
    WHERE project_no = ?1 AND line_no = ?2`).bind(projectNo, lineNo).first();
  if (!row) throw notFound('Line not found');
  return row;
}

export async function updateLine(db, args) {
  await prep(db);
  const clientId = clientIdOf(args?.clientId);
  const projectNo = projectNoOf(args?.projectNo);
  actorOf(args?.actor);
  const lineNo = intOf(args?.lineNo, 'lineNo');
  const expectedRevision = intOf(args?.expectedRevision, 'expectedRevision', { optional: true });
  const now = args?.now || nowIso();
  const has = (k) => args[k] !== undefined;
  if (!has('qty') && !has('note') && !has('colorId') && !has('size')) throw invalid('fields', 'empty', 'Nothing to change');
  const qty = has('qty') ? intOf(args.qty, 'qty', { min: 1, max: LIMITS.QTY }) : undefined;
  const note = has('note') ? lineText(args.note, 'note', LIMITS.NOTE) : undefined;
  if (has('colorId') && (typeof args.colorId !== 'string' || args.colorId.length > LIMITS.COLOUR_ID)) throw invalid('colorId', 'type');
  if (has('size') && (typeof args.size !== 'string' || args.size.length > LIMITS.SIZE)) throw invalid('size', 'type');
  const { sheet } = await requireDraft(db, projectNo, clientId, expectedRevision);
  const current = await loadOwnLine(db, projectNo, lineNo);
  let colorId = current.color_id;
  let size = current.size;
  if (has('colorId') || has('size')) {
    const product = (await loadClientProductsById(db, clientId, [current.product_id], PRODUCT_COLS)).get(current.product_id);
    if (!product) throw fail('NOT_IN_SHOWCASE', 'That product is no longer available');
    const v = resolveVariant(product, has('colorId') ? args.colorId : current.color_id, has('size') ? args.size : current.size);
    colorId = v.colorId;
    size = v.size;
  }
  const nextQty = qty ?? Number(current.qty);
  const nextNote = note ?? current.note;
  try {
    await runBatch(db, [
      guardStmt(db, `${DRAFT_EDITABLE_SQL} AND EXISTS (SELECT 1 FROM selection_sheet_lines WHERE project_no = ?1 AND line_no = ?4)`,
        [projectNo, clientId, sheet.revision, lineNo]),
      rdxBind(db, `UPDATE selection_sheet_lines SET color_id = ?3, size = ?4, qty = ?5, note = ?6
        WHERE project_no = ?1 AND line_no = ?2`, [projectNo, lineNo, colorId, size, nextQty, nextNote]),
      rdxBind(db, TOUCH_SHEET_SQL, [projectNo, now]),
    ]);
  } catch (e) {
    if (e instanceof GuardFailure) {
      await diagnoseDraftChange(db, projectNo, clientId, sheet);
      throw notFound('Line not found'); // the draft is the same one, so the line itself is gone
    }
    throw e;
  }
  return { sheet: await sheetOut(db, sheet), line: lineOut(await loadOwnLine(db, projectNo, lineNo)) };
}

export async function removeLine(db, args) {
  await prep(db);
  const clientId = clientIdOf(args?.clientId);
  const projectNo = projectNoOf(args?.projectNo);
  actorOf(args?.actor);
  const lineNo = intOf(args?.lineNo, 'lineNo');
  const expectedRevision = intOf(args?.expectedRevision, 'expectedRevision', { optional: true });
  const now = args?.now || nowIso();
  const { sheet } = await requireDraft(db, projectNo, clientId, expectedRevision);
  await loadOwnLine(db, projectNo, lineNo);
  try {
    await runBatch(db, [
      guardStmt(db, `${DRAFT_EDITABLE_SQL} AND EXISTS (SELECT 1 FROM selection_sheet_lines WHERE project_no = ?1 AND line_no = ?4)`,
        [projectNo, clientId, sheet.revision, lineNo]),
      rdxBind(db, 'DELETE FROM selection_sheet_lines WHERE project_no = ?1 AND line_no = ?2', [projectNo, lineNo]),
      rdxBind(db, TOUCH_SHEET_SQL, [projectNo, now]),
    ]);
  } catch (e) {
    if (e instanceof GuardFailure) {
      await diagnoseDraftChange(db, projectNo, clientId, sheet);
      throw notFound('Line not found'); // the draft is the same one, so the line itself is gone
    }
    throw e;
  }
  return { sheet: await sheetOut(db, sheet) };
}

/** Ids (of the given ones) of this client's products that are hidden (hidden = 1). Pure read. */
async function hiddenProductIds(db, clientId, ids) {
  const out = new Set();
  for (const part of chunks([...new Set(ids)])) {
    const res = await db.prepare(`SELECT id FROM showcase_products WHERE client_id = ?1 AND COALESCE(hidden, 0) = 1 AND id IN (${marks(part.length, 2)})`)
      .bind(clientId, ...part).all();
    for (const r of res.results || []) out.add(String(r.id));
  }
  return out;
}
/** Lines of a draft whose product is no longer on the project's Showcase list (any Showcase status) or has been hidden. Pure data, no write. */
async function notOfferedLines(db, projectNo, clientId, lines) {
  const items = new Set((await loadShowcaseItems(db, projectNo, clientId)).map((i) => i.productId));
  const hidden = await hiddenProductIds(db, clientId, lines.map((l) => l.product_id));
  return lines.filter((l) => !items.has(l.product_id) || hidden.has(String(l.product_id)));
}
/** LINE_NOT_OFFERED (409) with the lines when the draft still holds a product Cyndi removed from the Showcase. */
async function assertAllOffered(db, projectNo, clientId, lines) {
  const out = await notOfferedLines(db, projectNo, clientId, lines);
  if (out.length) {
    throw fail('LINE_NOT_OFFERED', 'Some products are no longer offered; remove them or ask Cyndi before confirming', {
      lineNos: out.map((l) => Number(l.line_no)), productIds: [...new Set(out.map((l) => l.product_id))],
    });
  }
}

// ---- step 3: confirm (Gate 1) -----------------------------------------------------------------------------
/**
 * draft -> confirmed on the SAME row. revision goes up by one (the draft's revision N becomes N + 1), content_hash is stored.
 * expectedRevision and expectedHash are what the browser tab showed: a tab that is out of date cannot confirm a changed sheet.
 */
export async function confirmSheet(db, args) {
  await prep(db);
  const clientId = clientIdOf(args?.clientId);
  const projectNo = projectNoOf(args?.projectNo);
  const actor = actorOf(args?.actor, ['client_user']);
  const confirmedBy = intOf(actor.actorId, 'actor.id');
  const expectedRevision = intOf(args?.expectedRevision, 'expectedRevision');
  if (typeof args?.expectedHash !== 'string' || !HASH_RE.test(args.expectedHash)) throw invalid('expectedHash', 'format');
  const ipHash = args?.ipHash == null ? null : String(args.ipHash).slice(0, 64);
  const now = args?.now || nowIso();
  const project = await loadProject(db, projectNo, clientId);
  const sheet = await sheetRow(db, projectNo, clientId);
  if (!sheet || sheet.status !== 'draft') {
    throw fail('NOT_DRAFT', 'There is no draft selection sheet to confirm', { latestStatus: sheet ? sheet.status : null });
  }
  const stale = () => fail('STALE_VERSION', 'The selection sheet changed, please reload', { currentRevision: Number(sheet.revision) });
  if (Number(sheet.revision) !== expectedRevision) throw stale();
  const lines = await sheetLines(db, projectNo);
  if (!lines.length) throw fail('EMPTY_SHEET', 'Add at least one product before confirming');
  const hash = await computeContentHash(lines);
  if (hash !== args.expectedHash) throw stale();
  if (project.phase !== 'SHOWCASE') throw fail('WRONG_PHASE', 'The project is not at the selection step', { phase: project.phase });
  await assertAllOffered(db, projectNo, clientId, lines);
  const units = lines.reduce((s, l) => s + Number(l.qty), 0);
  const revision = Number(sheet.revision) + 1;
  const payload = JSON.stringify(lines.map((l) => ({ p: l.product_id, c: l.color_id, s: l.size, q: Number(l.qty), n: l.note })));
  // ?1 project_no, ?2 client_id, ?3 revision read, ?4 line count, ?5 lines payload
  const guard = `EXISTS (SELECT 1 FROM selection_sheets s WHERE s.project_no = ?1 AND s.client_id = ?2 AND s.status = 'draft' AND s.revision = ?3)
    AND EXISTS (SELECT 1 FROM client_projects p WHERE p.project_no = ?1 AND p.client_id = ?2 AND p.phase = 'SHOWCASE')
    AND ?4 >= 1 AND (SELECT COUNT(*) FROM selection_sheet_lines WHERE project_no = ?1) = ?4
    AND NOT EXISTS (SELECT 1 FROM json_each(?5) j WHERE NOT EXISTS (
      SELECT 1 FROM selection_sheet_lines l WHERE l.project_no = ?1 AND l.product_id = json_extract(j.value, '$.p')
        AND l.color_id = json_extract(j.value, '$.c') AND l.size = json_extract(j.value, '$.s')
        AND l.qty = json_extract(j.value, '$.q') AND l.note = json_extract(j.value, '$.n')))
    AND NOT EXISTS (SELECT 1 FROM selection_sheet_lines l WHERE l.project_no = ?1 AND NOT EXISTS (
      SELECT 1 FROM project_showcase_items i WHERE i.project_no = ?1 AND i.client_id = ?2 AND i.product_id = l.product_id))
    AND NOT EXISTS (SELECT 1 FROM selection_sheet_lines l WHERE l.project_no = ?1 AND EXISTS (
      SELECT 1 FROM showcase_products p WHERE p.id = l.product_id AND p.client_id = ?2 AND COALESCE(p.hidden, 0) = 1))`;
  // Mockups (D33, D35): one `todo` per distinct product, in the SAME batch. The writes come AFTER the statement that makes
  // the sheet 'confirmed' (the Gate 1 trigger of 0021b looks at that state). The numbers are for the audit row only.
  const productIds = [...new Set(lines.map((l) => l.product_id))];
  const plan = await planMockupSync(db, { projectNo, clientId, productIds });
  const statements = [
    guardStmt(db, guard, [projectNo, clientId, sheet.revision, lines.length, payload]),
    // Two confirms with the same hash at the same moment: the first changes status and revision, so the guard of the second fails.
    rdxBind(db, `UPDATE selection_sheets SET status = 'confirmed', revision = revision + 1, content_hash = ?2, confirmed_by = ?3,
        confirmed_at = ?4, confirmed_ip_hash = ?5, updated_at = ?4
      WHERE project_no = ?1 AND status = 'draft' AND revision = ?6`, [projectNo, hash, confirmedBy, now, ipHash, sheet.revision]),
    phaseStmt(db, { projectNo, clientId, from: 'SHOWCASE', to: 'SELECTION_CONFIRMED', now }),
    // The phase audit row asks for phase = SELECTION_CONFIRMED, so it must come before Gate 2 can move the project further.
    phaseAuditStmt(db, { projectNo, clientId, actor, from: 'SHOWCASE', to: 'SELECTION_CONFIRMED', now }),
    auditStatement(db, {
      at: now, ...actor, clientId, entity: 'selection_sheet', entityId: projectNo, action: 'selection.confirm',
      before: { status: 'draft', revision: Number(sheet.revision) },
      after: { status: 'confirmed', revision, hash, count: lines.length, units }, ipHash,
    }, "EXISTS (SELECT 1 FROM selection_sheets WHERE project_no = ?12 AND status = 'confirmed' AND content_hash = ?13 AND revision = ?14)", [projectNo, hash, revision]),
    ...mockupSyncStatements(db, { projectNo, clientId, revision, hash, now }),
    // Gate 2 is recomputed here (D34): when no product is new and every kept mockup was approved, the project goes straight on.
    phaseStmt(db, {
      projectNo, clientId, from: 'SELECTION_CONFIRMED', to: 'MOCKUP_APPROVED', now,
      cond: gate2ConditionSql('?1', '?5', '?6'), condBinds: [revision, hash],
    }),
    auditStatement(db, {
      at: now, ...actor, clientId, entity: 'project', entityId: projectNo, action: 'project.phase',
      before: { phase: 'SELECTION_CONFIRMED' }, after: { phase: 'MOCKUP_APPROVED' },
    }, 'changes() > 0'), // directly after the UPDATE above: written only when that UPDATE moved the project
    mockupSyncAuditStatement(db, { projectNo, clientId, actor, revision, plan, now }),
    // Result check: sheet confirmed, and the mockups are exactly right (a product without a live mockup rolls the confirmation back too).
    guardStmt(db, `EXISTS (SELECT 1 FROM selection_sheets WHERE project_no = ?1 AND status = 'confirmed' AND content_hash = ?2 AND revision = ?3)
      AND EXISTS (SELECT 1 FROM client_projects WHERE project_no = ?1 AND phase IN ('SELECTION_CONFIRMED', 'MOCKUP_APPROVED'))
      AND ${mockupsConsistentSql('?1', '?3', '?2')}`, [projectNo, hash, revision]),
  ];
  try { await runBatch(db, statements); } catch (e) {
    if (e instanceof GuardFailure) {
      // Somebody else got there first, or the content moved between our read and the write.
      const again = await sheetRow(db, projectNo, clientId);
      if (!again || again.status !== 'draft') throw fail('NOT_DRAFT', 'This selection sheet is no longer a draft', { latestStatus: again ? again.status : null });
      await assertAllOffered(db, projectNo, clientId, await sheetLines(db, projectNo)); // Cyndi removed a product in between
      throw fail('STALE_VERSION', 'The selection sheet changed, please reload', { currentRevision: Number(again.revision) });
    }
    throw e;
  }
  await logActivity(db, projectNo, args?.actorName || 'Client', 'selection_confirmed', `Selection confirmed (revision ${revision})`, 'client');
  const row = await db.prepare(`SELECT ${SHEET_COLS} FROM selection_sheets WHERE project_no = ?1`).bind(projectNo).first();
  const after = await db.prepare('SELECT phase FROM client_projects WHERE project_no = ?1').bind(projectNo).first();
  return {
    sheet: sheetBrief(row, lines, hash),
    // SELECTION_CONFIRMED, or MOCKUP_APPROVED when the re-confirmation left every live mockup approved (D34, D35)
    project: { projectNo, phase: after?.phase || 'SELECTION_CONFIRMED' },
    mockups: plan,
  };
}

// ---- step 3: reopen ----------------------------------------------------------------------------------------
/**
 * confirmed -> draft on the SAME row (D27): the lines stay and become editable again, revision goes up by one,
 * content_hash and the confirmation fields are cleared (the audit_log keeps who confirmed what revision and hash).
 * No new row, no copy of lines. The status changes first in the batch; documents built on the selection become outdated.
 */
export async function reopenSheet(db, args) {
  await prep(db);
  const clientId = clientIdOf(args?.clientId);
  const projectNo = projectNoOf(args?.projectNo);
  const actor = actorOf(args?.actor, ['client_user']);
  const expectedRevision = intOf(args?.expectedRevision, 'expectedRevision', { optional: true });
  const now = args?.now || nowIso();
  const project = await loadProject(db, projectNo, clientId);
  const hasQuotes = await tableExists(db, 'quotes');
  // D6: once an order (or a confirmed quote) exists, the selection can no longer be reopened.
  const order = await db.prepare("SELECT 1 AS x FROM orders WHERE project_no = ?1 AND order_no LIKE 'ORD-%' AND status <> 'cancelled' LIMIT 1").bind(projectNo).first();
  const quote = hasQuotes ? await db.prepare("SELECT 1 AS x FROM quotes WHERE project_no = ?1 AND status = 'confirmed' LIMIT 1").bind(projectNo).first() : null;
  if (order || quote || ['ORDER_CONFIRMED', 'COMPLETED'].includes(project.phase)) throw fail('ORDER_EXISTS', 'An order exists for this project; the selection can no longer be reopened');
  const old = await sheetRow(db, projectNo, clientId);
  if (old && old.status === 'draft') throw fail('DRAFT_EXISTS', 'A draft selection sheet already exists', { projectNo });
  if (!['SELECTION_CONFIRMED', 'MOCKUP_APPROVED'].includes(project.phase)) {
    if (project.phase === 'CANCELLED') throw fail('WRONG_PHASE', 'The project is closed', { phase: project.phase });
    throw fail('NOT_CONFIRMED', 'There is no confirmed selection sheet to reopen', { phase: project.phase });
  }
  if (!old || old.status !== 'confirmed') throw fail('NOT_CONFIRMED', 'There is no confirmed selection sheet to reopen');
  if (expectedRevision !== undefined && Number(old.revision) !== expectedRevision) {
    throw fail('STALE_VERSION', 'The selection sheet changed, please reload', { currentRevision: Number(old.revision) });
  }
  const revision = Number(old.revision) + 1;
  const lineCount = Number((await db.prepare('SELECT COUNT(*) AS n FROM selection_sheet_lines WHERE project_no = ?1').bind(projectNo).first()).n);
  // ?1 project_no, ?2 client_id, ?3 the confirmed revision read
  const cond = `EXISTS (SELECT 1 FROM client_projects p WHERE p.project_no = ?1 AND p.client_id = ?2 AND p.phase IN ('SELECTION_CONFIRMED', 'MOCKUP_APPROVED'))
    AND EXISTS (SELECT 1 FROM selection_sheets s WHERE s.project_no = ?1 AND s.client_id = ?2 AND s.status = 'confirmed' AND s.revision = ?3)
    AND NOT EXISTS (SELECT 1 FROM orders WHERE project_no = ?1 AND order_no LIKE 'ORD-%' AND status <> 'cancelled')
    ${hasQuotes ? "AND NOT EXISTS (SELECT 1 FROM quotes WHERE project_no = ?1 AND status = 'confirmed')" : ''}`;
  const statements = [
    guardStmt(db, cond, [projectNo, clientId, old.revision]),
    // The status changes FIRST: from here on the lines of the row can be edited (the freeze triggers look at the status).
    rdxBind(db, `UPDATE selection_sheets SET status = 'draft', revision = revision + 1, content_hash = NULL, confirmed_by = NULL,
        confirmed_at = NULL, confirmed_ip_hash = NULL, updated_at = ?4
      WHERE project_no = ?1 AND client_id = ?2 AND status = 'confirmed' AND revision = ?3`, [projectNo, clientId, old.revision, now]),
  ];
  // Mockups are NOT touched here (D35): while the sheet is a draft every write on a mockup is blocked by Gate 1, and the
  // re-confirmation (confirmSheet) settles them product by product. Open quotes are still outdated at once (§3 step 3, §4.2).
  if (hasQuotes) {
    statements.push(rdxBind(db, "UPDATE quotes SET status = 'superseded' WHERE project_no = ?1 AND status IN ('draft', 'sent')", [projectNo]));
  }
  statements.push(
    phaseStmt(db, { projectNo, clientId, from: ['SELECTION_CONFIRMED', 'MOCKUP_APPROVED'], to: 'SHOWCASE', now }),
    auditStatement(db, {
      at: now, ...actor, clientId, entity: 'selection_sheet', entityId: projectNo, action: 'selection.reopen',
      before: { status: 'confirmed', revision: Number(old.revision), hash: old.content_hash, count: lineCount },
      after: { status: 'draft', revision },
    }, "EXISTS (SELECT 1 FROM selection_sheets WHERE project_no = ?12 AND status = 'draft' AND revision = ?13)", [projectNo, revision]),
    phaseAuditStmt(db, { projectNo, clientId, actor, from: project.phase, to: 'SHOWCASE', now }),
    guardStmt(db, `EXISTS (SELECT 1 FROM selection_sheets WHERE project_no = ?1 AND status = 'draft' AND revision = ?2)
      AND EXISTS (SELECT 1 FROM client_projects WHERE project_no = ?1 AND phase = 'SHOWCASE')`, [projectNo, revision]),
  );
  try { await runBatch(db, statements); } catch (e) {
    if (e instanceof GuardFailure || (e instanceof SelectionError && e.code === 'CONFLICT')) {
      const d = await draftSheet(db, projectNo, clientId);
      if (d) throw fail('DRAFT_EXISTS', 'A draft selection sheet already exists', { projectNo });
      throw fail('CONFLICT', 'The project changed at the same moment, please retry');
    }
    throw e;
  }
  await logActivity(db, projectNo, args?.actorName || 'Client', 'selection_reopened', `Selection reopened (revision ${revision})`, 'client');
  return sheetOut(db, await draftSheet(db, projectNo, clientId));
}

// ---- Gate 1 ---------------------------------------------------------------------------------------------------
/**
 * The predicate of trg_gate1_mockup as a SQL fragment, for the later mockup code ("INSERT ... SELECT ... WHERE <this>").
 * D27: the sheet is one row per project, so a document binds to (project, revision, content hash).
 * All three parameters are placeholders like '?1', never values.
 */
export function gate1ConditionSql(projectNoParam, revisionParam, hashParam) {
  for (const p of [projectNoParam, revisionParam, hashParam]) if (!/^\?\d{1,3}$/.test(String(p))) throw new Error('gate1ConditionSql: placeholders only');
  return `EXISTS (SELECT 1 FROM selection_sheets s WHERE s.project_no = ${projectNoParam}
    AND s.status = 'confirmed' AND s.revision = ${revisionParam} AND s.content_hash = ${hashParam})`;
}
/**
 * Gate 1: the project's selection sheet is confirmed (a reopened sheet is a draft again and closes the gate).
 * Returns { ok:true, revision, contentHash } for the CURRENT confirmation: the later mockup / quote code stores both
 * with its document. Optional checks: opts.revision and opts.contentHash must equal the current confirmation (a document
 * built on an older confirmation fails), opts.clientId must own the project. Returns a result, never throws on "closed".
 */
export async function assertGate1(db, projectNo, opts = {}) {
  await prep(db);
  const closed = { ok: false, code: 'GATE1_NOT_CONFIRMED', status: 409, message: 'The selection sheet is not confirmed (Gate 1)' };
  if (typeof projectNo !== 'string' || !PROJECT_NO_RE.test(projectNo)) return closed;
  const row = await db.prepare(`SELECT revision, content_hash, client_id FROM selection_sheets
    WHERE project_no = ?1 AND status = 'confirmed'`).bind(projectNo).first();
  if (!row) return closed;
  if (opts.revision !== undefined && Number(opts.revision) !== Number(row.revision)) return closed;
  if (opts.contentHash !== undefined && opts.contentHash !== row.content_hash) return closed;
  if (opts.clientId !== undefined && Number(opts.clientId) !== Number(row.client_id)) return closed;
  return { ok: true, revision: Number(row.revision), contentHash: row.content_hash };
}

// ---- lists (tab contract §14.3.4) --------------------------------------------------------------------------
function legacyList(raw) {
  const out = [];
  for (const it of parseArray(raw)) {
    if (!Array.isArray(it)) continue;
    out.push({ name: String(it[0] ?? '').slice(0, 160), sku: String(it[1] ?? '').slice(0, 80), image: String(it[3] ?? '').slice(0, 500) });
  }
  return out;
}
async function inChunks(list, fn) {
  const out = [];
  for (const part of chunks(list)) out.push(...(await fn(part)));
  return out;
}

/**
 * Selection sheets of one client, grouped by project. Every query carries clientId. Price keys exist only with
 * canViewPrice === true, stock keys only with canViewStock === true; otherwise they are absent.
 */
export async function listShortlist(db, args) {
  await prep(db);
  const clientId = clientIdOf(args?.clientId);
  const projectNo = args?.projectNo === undefined || args?.projectNo === null || args?.projectNo === '' ? null : projectNoOf(args.projectNo);
  const status = args?.status === undefined || args?.status === null || args?.status === '' ? null : args.status;
  if (status !== null && !SHEET_STATUSES.includes(status)) throw invalid('status', 'enum', 'Unknown status');
  const canPrice = args?.canViewPrice === true;
  const canStock = args?.canViewStock === true;
  const scopeProject = projectNo ? ' AND project_no = ?2' : '';
  const sbind = projectNo ? [clientId, projectNo] : [clientId];
  const projects = await db.prepare(`SELECT ${PROJECT_COLS} FROM client_projects WHERE client_id = ?1${scopeProject}
    ORDER BY updated_at DESC, project_no DESC`).bind(...sbind).all();
  const projectRows = projects.results || [];
  if (projectNo && !projectRows.length) throw notFound('Project not found');
  const statusClause = status ? ` AND s.status = ?${sbind.length + 1}` : '';
  const sheetBind = status ? [...sbind, status] : sbind;
  const projectClause = projectNo ? ' AND s.project_no = ?2' : '';
  const sheetRows = (await db.prepare(`SELECT s.project_no, s.revision, s.status, s.content_hash, s.confirmed_at, s.updated_at,
      c.display_name AS confirmed_by_name
    FROM selection_sheets s LEFT JOIN customers c ON c.id = s.confirmed_by
    WHERE s.client_id = ?1${projectClause}${statusClause} ORDER BY s.project_no ASC`).bind(...sheetBind).all()).results || [];
  const lineRows = (await db.prepare(`SELECT l.project_no, l.line_no, l.product_id, l.color_id, l.size, l.qty, l.note
    FROM selection_sheet_lines l JOIN selection_sheets s ON s.project_no = l.project_no
    WHERE s.client_id = ?1${projectClause}${statusClause} ORDER BY l.project_no ASC, l.line_no ASC`).bind(...sheetBind).all()).results || [];
  const linesByProject = new Map();
  for (const l of lineRows) {
    if (!linesByProject.has(l.project_no)) linesByProject.set(l.project_no, []);
    linesByProject.get(l.project_no).push(l);
  }
  const sheetByProject = new Map(sheetRows.map((s) => [s.project_no, s])); // ONE sheet per project (D27)
  // Which projects appear: all that have a matching sheet; a project asked for by number always; a project that
  // only has the old shortlist_json (no sheet at all) when no status filter is set.
  const anySheet = new Set((await db.prepare('SELECT DISTINCT project_no FROM selection_sheets WHERE client_id = ?1').bind(clientId).all()).results.map((r) => r.project_no));
  // A project with no sheet that still waits for Cyndi's Showcase list is listed too (a greyed "waiting" card), see awaitsShowcaseList.
  const publishedNos = new Set((await db.prepare("SELECT project_no FROM project_showcases WHERE client_id = ?1 AND status = 'published'").bind(clientId).all()).results.map((r) => r.project_no));
  const shown = projectRows.filter((p) => projectNo
    || sheetByProject.has(p.project_no)
    || (!status && !anySheet.has(p.project_no) && (legacyList(p.shortlist_json).length > 0 || awaitsShowcaseList(p, publishedNos))));
  shown.sort((a, b) => {
    const da = sheetByProject.get(a.project_no)?.status === 'draft' ? 0 : 1;
    const db2 = sheetByProject.get(b.project_no)?.status === 'draft' ? 0 : 1;
    return da - db2 || cmp(String(b.updated_at), String(a.updated_at)) || cmp(b.project_no, a.project_no);
  });
  const truncated = shown.length > LIMITS.MAX_GROUPS;
  const page = shown.slice(0, LIMITS.MAX_GROUPS);
  const pageNos = page.map((p) => p.project_no);
  // Product data (names, colours, tier prices) and stock, only for products on the sheets shown.
  const shownNos = new Set(pageNos);
  const productIds = [...new Set(lineRows.filter((l) => shownNos.has(l.project_no)).map((l) => l.product_id))];
  const products = new Map();
  for (const part of chunks(productIds)) {
    // Hidden products stay readable here: a line the client already chose keeps its name (a confirmed sheet is never re-checked);
    // on a draft the line is flagged notOffered instead.
    for (const [k, v] of await loadClientProductsById(db, clientId, part, PRODUCT_COLS, { includeHidden: true })) products.set(k, v);
  }
  const stock = new Map();
  if (canStock && products.size) {
    try {
      const rows = await inChunks([...products.keys()], async (part) => (await db.prepare(
        `SELECT product_id, color_id, size, available FROM inventory WHERE product_id IN (${marks(part.length)})`).bind(...part).all()).results || []);
      for (const r of rows) stock.set(JSON.stringify([r.product_id, r.color_id, r.size]), Number(r.available));
    } catch (e) {
      if (!/no such table/i.test(String(e?.message))) throw e; // inventory not installed: every variant is untracked
    }
  }
  // Showcase of each project shown (published ones only, for the header) and its product set (for the notOffered flag of draft lines).
  const showcases = new Map();
  const showcaseItems = new Map();
  for (const part of chunks(pageNos)) {
    const sc = (await db.prepare(`SELECT project_no, published_at, updated_at FROM project_showcases
      WHERE client_id = ?1 AND status = 'published' AND project_no IN (${marks(part.length, 2)})`).bind(clientId, ...part).all()).results || [];
    for (const r of sc) showcases.set(r.project_no, r);
  }
  const draftProjects = pageNos.filter((no) => sheetByProject.get(no)?.status === 'draft');
  for (const part of chunks(draftProjects)) {
    const rows = (await db.prepare(`SELECT project_no, product_id FROM project_showcase_items
      WHERE client_id = ?1 AND project_no IN (${marks(part.length, 2)})`).bind(clientId, ...part).all()).results || [];
    for (const r of rows) {
      if (!showcaseItems.has(r.project_no)) showcaseItems.set(r.project_no, new Set());
      showcaseItems.get(r.project_no).add(r.product_id);
    }
  }
  const buildLine = (l, sheetStatus, projectNoOfSheet) => {
    const p = products.get(l.product_id);
    const colour = p ? parseArray(p.colors_json).find((c) => isObj(c) && c.id === l.color_id) : null;
    const out = {
      lineNo: Number(l.line_no), productId: l.product_id, sku: p ? (p.sku || p.id) : null, name: p ? p.name : null,
      image: p ? (p.image || '') : '', colorId: l.color_id, colorName: colour ? String(colour.name ?? '') : '',
      size: l.size, qty: Number(l.qty), note: l.note,
    };
    // Only a DRAFT line is ever flagged: a confirmed sheet is frozen and never compared with the Showcase.
    if (sheetStatus === 'draft') out.notOffered = !showcaseItems.get(projectNoOfSheet)?.has(l.product_id) || Number(p?.hidden) === 1;
    if (canPrice) {
      const unit = p ? tierUnitPrice(p.pricing_json, Number(l.qty)) : 0;
      out.unitPrice = unit;
      out.lineTotal = round2(unit * Number(l.qty));
    }
    if (canStock) {
      const key = JSON.stringify([l.product_id, l.color_id, l.size]);
      out.available = stock.has(key) ? stock.get(key) : null;
    }
    return out;
  };
  const groups = [];
  for (const p of page) {
    const s = sheetByProject.get(p.project_no);
    let sheet = null;
    if (s) {
      const lines = linesByProject.get(p.project_no) || [];
      sheet = {
        projectNo: p.project_no, revision: Number(s.revision), status: s.status,
        contentHash: s.status === 'draft' ? null : s.content_hash, confirmedAt: s.confirmed_at || null, confirmedByName: s.confirmed_by_name || null,
        updatedAt: s.updated_at, lineCount: lines.length, unitCount: lines.reduce((n, l) => n + Number(l.qty), 0),
      };
      sheet.lines = lines.map((l) => buildLine(l, s.status, p.project_no));
      if (s.status === 'draft') sheet.notOfferedCount = sheet.lines.filter((l) => l.notOffered).length;
      if (canPrice) sheet.priceSubtotal = round2(sheet.lines.reduce((n, l) => n + (l.lineTotal || 0), 0));
      // A draft's hash is computed from its lines (the stored column is empty while the sheet is a draft).
      if (s.status === 'draft') sheet.contentHash = await computeContentHash(lines);
    }
    const sc = showcases.get(p.project_no);
    const group = {
      project: {
        projectNo: p.project_no, title: p.title, phase: p.phase, createdBy: p.created_by, createdAt: p.created_at, updatedAt: p.updated_at,
      },
      showcase: sc ? { status: 'published', publishedAt: sc.published_at, updatedAt: sc.updated_at } : null,
      sheet,
      awaitingShowcase: !s && awaitsShowcaseList(p, publishedNos),
    };
    if (!anySheet.has(p.project_no)) {
      const legacy = legacyList(p.shortlist_json);
      if (legacy.length) group.legacyShortlist = legacy;
    }
    groups.push(group);
  }
  return { groups, truncated };
}

/** One project's group (its one sheet, with all lines, or sheet:null). NOT_FOUND for another client's project. */
export async function getProjectSelection(db, args) {
  const projectNo = projectNoOf(args?.projectNo);
  const res = await listShortlist(db, { ...args, projectNo, status: undefined });
  const group = res.groups[0];
  if (!group) throw notFound('Project not found');
  return group;
}

// ---- legacy adapter ---------------------------------------------------------------------------------------
async function findLegacyProduct(db, clientId, key, showcaseSet) {
  const all = (await db.prepare(`SELECT ${PRODUCT_COLS}, COALESCE(hidden, 0) AS hidden FROM showcase_products WHERE client_id = ?1 AND (sku = ?2 OR id = ?2)
    ORDER BY sort ASC, id ASC`).bind(clientId, key).all()).results || [];
  // A hidden product is never offered, so it is never converted (the caller reports HIDDEN_PRODUCT).
  const rows = all.filter((r) => Number(r.hidden) !== 1);
  if (!rows.length) return { product: null, inShowcase: false, hidden: all.length > 0 };
  const hit = rows.find((r) => showcaseSet.has(r.id));
  return hit ? { product: hit, inShowcase: true } : { product: rows[0], inShowcase: false };
}

/**
 * Convert the project's old shortlist_json ([name, sku, price, image] items) into lines of the draft sheet:
 * qty 1, the first colour id and the first size (or '' for a product without any). A product that is not in the
 * latest published Showcase is skipped with reason NOT_IN_SHOWCASE and NO row is written for it. Products already
 * on the draft (any colour or size) are skipped as DUPLICATE. The old column is not changed. Re-running adds nothing.
 */
export async function legacyShortlistToDraft(db, projectNo, opts = {}) {
  await prep(db);
  const no = projectNoOf(projectNo);
  const project = opts.clientId === undefined || opts.clientId === null ? await loadProjectAdmin(db, no) : await loadProject(db, no, clientIdOf(opts.clientId));
  const clientId = Number(project.client_id);
  const entries = parseArray(project.shortlist_json);
  const result = { ok: true, code: null, draft: false, added: [], skipped: [] };
  if (!entries.length) {
    const d = await draftSheet(db, no, clientId);
    return { ...result, draft: !!d };
  }
  const sheet = await ensureDraftSheet(db, { clientId, projectNo: no, actor: opts.actor || { kind: 'system', id: 'legacy' }, now: opts.now });
  result.draft = true;
  const showcase = await publishedShowcase(db, no, clientId);
  if (!showcase) throw fail('NO_PUBLISHED_SHOWCASE', 'Cyndi has not published a Showcase for this project yet');
  const showcaseSet = new Set((await loadShowcaseItems(db, no, clientId)).map((i) => i.productId));
  const have = new Set((await sheetLines(db, no)).map((l) => l.product_id));
  let room = LIMITS.MAX_LINES - have.size;
  const plan = [];
  for (const entry of entries) {
    const key = Array.isArray(entry) && typeof entry[1] === 'string' ? entry[1].trim().slice(0, LIMITS.PRODUCT_ID) : '';
    if (!key) { result.skipped.push({ key: '', reason: 'BAD_ITEM' }); continue; }
    const { product, inShowcase, hidden } = await findLegacyProduct(db, clientId, key, showcaseSet);
    if (!product) { result.skipped.push({ key, reason: hidden ? 'HIDDEN_PRODUCT' : 'UNKNOWN_PRODUCT' }); continue; }
    if (!inShowcase) { result.skipped.push({ key, reason: 'NOT_IN_SHOWCASE' }); continue; }
    if (have.has(product.id)) { result.skipped.push({ key, reason: 'DUPLICATE' }); continue; }
    const def = defaultVariant(product);
    if (def.colorId === null) { result.skipped.push({ key, reason: 'NO_COLOUR_ID' }); continue; }
    if (room <= 0) { result.skipped.push({ key, reason: 'LINE_LIMIT' }); continue; }
    have.add(product.id);
    room -= 1;
    plan.push({ key, product, colorId: def.colorId, size: def.size });
  }
  if (plan.length) {
    const statements = [guardStmt(db, DRAFT_EDITABLE_SQL, [no, clientId, sheet.revision])];
    for (const it of plan) {
      statements.push(rdxBind(db, `INSERT INTO selection_sheet_lines (project_no, line_no, product_id, color_id, size, qty, note)
        SELECT ?1, COALESCE(MAX(line_no), 0) + 1, ?2, ?3, ?4, 1, '' FROM selection_sheet_lines WHERE project_no = ?1`,
      [no, it.product.id, it.colorId, it.size]));
    }
    statements.push(rdxBind(db, TOUCH_SHEET_SQL, [no, opts.now || nowIso()]));
    try { await runBatch(db, statements); } catch (e) {
      if (e instanceof GuardFailure) throw fail('CONFLICT', 'The selection sheet changed at the same moment, please retry');
      throw e;
    }
    const now = await sheetLines(db, no);
    for (const it of plan) {
      const l = now.find((x) => x.product_id === it.product.id);
      if (l) result.added.push({ key: it.key, productId: it.product.id, lineNo: Number(l.line_no) });
    }
  }
  result.ok = result.skipped.length === 0;
  result.code = result.skipped.length ? result.skipped[0].reason : null;
  return result;
}

/** The old addShortlist for one product: qty 1, first colour id, first size. Throws NOT_IN_SHOWCASE; a product already on the draft is a no-op. */
export async function legacyAddToDraft(db, args) {
  await prep(db);
  const clientId = clientIdOf(args?.clientId);
  const projectNo = projectNoOf(args?.projectNo);
  if (typeof args?.productId !== 'string' || !args.productId || args.productId.length > LIMITS.PRODUCT_ID) throw invalid('productId', 'required');
  await loadProject(db, projectNo, clientId); // NOT_FOUND for another client's project, before anything else
  const { product } = await productInShowcase(db, clientId, projectNo, args.productId);
  const sheet = await ensureDraftSheet(db, { clientId, projectNo, actor: args.actor, now: args.now });
  const present = await db.prepare('SELECT 1 AS x FROM selection_sheet_lines WHERE project_no = ?1 AND product_id = ?2 LIMIT 1').bind(projectNo, product.id).first();
  if (present) return { added: false, reason: 'DUPLICATE', sheet };
  const def = defaultVariant(product);
  if (def.colorId === null) throw fail('INVALID_COLOUR', 'This product\'s first colour has no id; choose the colour in the Shortlist tab', { field: 'colorId', reason: 'no_id' });
  const res = await addLine(db, {
    clientId, projectNo, actor: args.actor, productId: product.id, colorId: def.colorId, size: def.size, qty: 1, now: args.now,
  });
  return { added: true, sheet: res.sheet, line: res.line };
}
/**
 * Projects of this company the Showcase can pick for: phase SHOWCASE, Showcase published, and no sheet yet or a draft sheet.
 * Per project: the list size and the number of selected products (both without hidden products). With `productId` only the
 * projects whose list contains that (visible) product. Newest first, MAX_GROUPS at most. No price and no stock keys.
 */
export async function listPickableProjects(db, args) {
  await prep(db);
  const clientId = clientIdOf(args?.clientId);
  const productId = args?.productId;
  if (productId !== undefined && productId !== null && (typeof productId !== 'string' || !productId || productId.length > LIMITS.PRODUCT_ID)) throw invalid('productId', 'type');
  const filterSql = productId
    ? `AND EXISTS (SELECT 1 FROM project_showcase_items fi JOIN showcase_products fp ON fp.id = fi.product_id AND fp.client_id = p.client_id
        WHERE fi.project_no = p.project_no AND fi.client_id = p.client_id AND fi.product_id = ?3 AND COALESCE(fp.hidden, 0) = 0)`
    : '';
  const binds = productId ? [clientId, LIMITS.MAX_GROUPS + 1, productId] : [clientId, LIMITS.MAX_GROUPS + 1];
  const res = await db.prepare(`SELECT p.project_no, p.title, p.phase, p.updated_at, s.revision AS sheet_revision,
      (SELECT COUNT(*) FROM project_showcase_items i JOIN showcase_products sp ON sp.id = i.product_id AND sp.client_id = p.client_id
        WHERE i.project_no = p.project_no AND i.client_id = p.client_id AND COALESCE(sp.hidden, 0) = 0) AS list_count,
      (SELECT COUNT(DISTINCT l.product_id) FROM selection_sheet_lines l
        JOIN project_showcase_items li ON li.project_no = l.project_no AND li.client_id = p.client_id AND li.product_id = l.product_id
        JOIN showcase_products lp ON lp.id = l.product_id AND lp.client_id = p.client_id AND COALESCE(lp.hidden, 0) = 0
        WHERE l.project_no = p.project_no AND s.status = 'draft') AS selected_count
    FROM client_projects p
    JOIN project_showcases sc ON sc.project_no = p.project_no AND sc.client_id = p.client_id AND sc.status = 'published'
    LEFT JOIN selection_sheets s ON s.project_no = p.project_no AND s.client_id = p.client_id
    WHERE p.client_id = ?1 AND p.phase = 'SHOWCASE' AND (s.project_no IS NULL OR s.status = 'draft') ${filterSql}
    ORDER BY p.updated_at DESC, p.project_no DESC LIMIT ?2`).bind(...binds).all();
  const rows = res.results || [];
  return {
    truncated: rows.length > LIMITS.MAX_GROUPS,
    projects: rows.slice(0, LIMITS.MAX_GROUPS).map((r) => ({
      projectNo: r.project_no, title: r.title, phase: r.phase,
      sheet: { status: r.sheet_revision == null ? null : 'draft', revision: r.sheet_revision == null ? null : Number(r.sheet_revision) },
      listCount: Number(r.list_count), selectedCount: Number(r.selected_count),
    })),
  };
}
