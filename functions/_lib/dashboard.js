// Portal dashboard data layer — reads/writes the REAL D1 database (cyndi-logistics).
//
// Live schema: customers(id,email,display_name,...), orders(order_no,customer_id,customer_name,
// customer_email,items_json,item_count,total,status,created_at,status_updated_at).
// The dashboard needs projects (shortlist -> mockup -> order) and an order->project link,
// which the legacy schema does not have. We add them idempotently at runtime:
//   client_projects          (new table)
//   client_project_activity  (new table — pushed updates / latest action feed)
//   orders.project_no       (new nullable column; ALTER TABLE ADD COLUMN cannot use IF NOT EXISTS)
// No existing row is modified unless the customer explicitly confirms a shortlist/mockup/order.

import { runOnce } from './ready-once.js';
import { logActivity, listActivity } from './project-activity.js';
import { createProject, legacyAddToDraft, removeLine, syncLegacyStage, assertGate1, phaseStmt, phaseAuditStmt } from './selection.js';
import { assertGate2 } from './mockups.js';
import { gate2ConditionSql } from './mockup-sql.js';
import { guardStmt, isBatchGuardError, rdxBind } from './batch-guard.js';
import { auditStatement } from './audit.js';
import { ensureOrderPricingSchema } from './order-pricing-schema.js';
import { ensureShippingOrderSchema } from './shipping-order-schema.js';
import { buildOrderLines, orderableProducts } from './order-lines.js';
import { acceptPrice, breakdownOf, lineAmounts, offersByOrder, questionPrice, roundPrint } from './order-pricing.js';
import { ensureSelectionSchema } from './selection-schema.js';
import { schemaPresent } from './schema-probe.js';
import { clientIdOfMember, hasPrice, loadClientCatalog, priceOnly } from './client-scope.js';
import {
  CHANNELS, ensureOrderChannelSchema, normalizeChannel, channelLabel, orderKind,
} from './order-channels.js';
import { boundedText, tooLongMessage } from './text-limits.js';

// Per-binding cache: previews and tests use several D1 bindings in one isolate.
const schemaDone = new WeakSet();
/** A finished, archived or cancelled project belongs under Past Projects. */
function projectIsClosed(r) {
  // status completed with phase ORDER_CONFIRMED is an older single-order project: it stays open until it is closed by hand (phase COMPLETED).
  return (r.status === 'completed' && r.phase !== 'ORDER_CONFIRMED') || r.status === 'archived' || r.status === 'cancelled'
    || r.phase === 'COMPLETED' || r.phase === 'CANCELLED';
}

export async function ensureDashboardSchema(db) {
  return runOnce(schemaDone, db, async () => {
      // Fast path: the project table, its index and the late columns already exist; only the channel check remains.
      if (await schemaPresent(db, {
        objects: ['client_projects', 'idx_client_projects_user'],
        columns: ['client_projects.brief', 'client_projects.delivery_city', 'orders.project_no'],
      })) { await ensureOrderChannelSchema(db); await ensureOrderPricingSchema(db); return; }
      await db.prepare(`CREATE TABLE IF NOT EXISTS client_projects (
        project_no      TEXT PRIMARY KEY,
        user_id         TEXT NOT NULL,
        title           TEXT NOT NULL,
        created_by      TEXT NOT NULL,
        created_at      TEXT NOT NULL,
        stage           INTEGER NOT NULL DEFAULT 1,
        status          TEXT NOT NULL DEFAULT 'active',
        shortlist_json  TEXT NOT NULL DEFAULT '[]',
        mockups_json    TEXT NOT NULL DEFAULT '[]',
        brief           TEXT NOT NULL DEFAULT '',
        delivery_city   TEXT NOT NULL DEFAULT '',
        updated_at      TEXT NOT NULL
      )`).run();
      try {
        await db.prepare('CREATE INDEX IF NOT EXISTS idx_client_projects_user ON client_projects(user_id, created_at DESC)').run();
      } catch {}
      // Existing installs created before `brief` / `delivery_city` existed — add them defensively.
      try {
        await db.prepare("ALTER TABLE client_projects ADD COLUMN brief TEXT NOT NULL DEFAULT ''").run();
      } catch (e) {
        if (!/duplicate column|already exists/i.test(e?.message || '')) {
          console.error('dashboard schema (client_projects.brief):', e?.message);
        }
      }
      try {
        await db.prepare("ALTER TABLE client_projects ADD COLUMN delivery_city TEXT NOT NULL DEFAULT ''").run();
      } catch (e) {
        if (!/duplicate column|already exists/i.test(e?.message || '')) {
          console.error('dashboard schema (client_projects.delivery_city):', e?.message);
        }
      }
      try {
        await db.prepare('ALTER TABLE orders ADD COLUMN project_no TEXT').run();
      } catch (e) {
        if (!/duplicate column|already exists/i.test(e?.message || '')) {
          console.error('dashboard schema (orders.project_no):', e?.message);
        }
      }
      await ensureOrderChannelSchema(db);
      await ensureOrderPricingSchema(db);
  });
}

const now = () => new Date().toISOString();
const LIMITED_ADDRESS_SOURCES = new Set(['PERSONAL_LINK', 'OPEN_PORTAL', 'SHIPPING_ORDER']);
const day = (v) => String(v || '').slice(0, 10);
const uid = (user) => String(user?.id ?? '');
const uname = (user) => user?.display_name || user?.displayName || user?.email || 'Cyndi client';

function parseJson(raw, fallback) {
  try {
    const value = JSON.parse(raw);
    return value == null ? fallback : value;
  } catch {
    return fallback;
  }
}
function arrayOf(value) { return Array.isArray(value) ? value : []; }
function text(value, max = 500) { return typeof value === 'string' ? value.trim().slice(0, max) : ''; }
// Text an admin typed: refused (400, field and limit named) when longer than its limit; never cut.
const textMax = (value, max, label, field) => boundedText(value, max, label, {
  field, make: (l, m, n, f) => Object.assign(new Error(tooLongMessage(l, m, n)), { status: 400, code: 'TOO_LONG', field: f || l, max: m }),
});
function int(value, fallback = 0) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

// Frontend order items are arrays:
// [name, sku, size, qty, color, unitPrice, lineTotal, setupFee, printFee, decoration].
// D1 keeps a snapshot with shop fields; map both shapes defensively.
function shapeOrderItems(raw) {
  return arrayOf(parseJson(raw, [])).map((it) => {
    const common = [
      String(it?.name || 'Product'),
      String(it?.sku || it?.stockSku || it?.id || 'ITEM'),
      String(it?.selectedSize || it?.size || 'OS'),
      int(it?.quantity, 1),
      String(it?.colorName || it?.color || ''),
    ];
    if (Array.isArray(it)) {
      return [
        common[0], common[1], common[2], common[3], String(it[4] || ''),
        Number(it[5]) || 0, Number(it[6]) || 0,
        Number(it[7]) || 0, Number(it[8]) || 0, String(it[9] || ''),
      ];
    }
    return [
      ...common,
      Number(it?.unitPrice) || 0, Number(it?.lineTotal) || 0,
      Number(it?.setupFee) || 0, Number(it?.printFee) || 0,
      String(it?.decoration || ''),
    ];
  });
}
// The size of a stored line is its variant key: a fee save writes back what was stored, so an empty size does not turn into 'OS'.
// Only a line stored without any size field (or as an array) takes the display value.
function variantSize(keep, shown) {
  if (typeof keep.selectedSize === 'string' && keep.selectedSize) return keep.selectedSize;
  return typeof keep.size === 'string' ? keep.size : shown;
}
function units(items) { return items.reduce((sum, it) => sum + int(it[3], 0), 0); }
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
function orderTotal(items) { return round2(items.reduce((sum, it) => sum + (Number(it[6]) || 0), 0)); }

// Same tier rule as the Showcase checkout: highest quantity tier <= ordered qty.
function tierUnitPrice(pricing, quantity) {
  const tiers = (Array.isArray(pricing) ? pricing : [])
    .filter((t) => t && Number.isFinite(Number(t.quantity)) && Number.isFinite(Number(t.price)))
    .sort((a, b) => Number(a.quantity) - Number(b.quantity));
  if (!tiers.length) return 0;
  let price = Number(tiers[0].price);
  for (const t of tiers) if (quantity >= Number(t.quantity)) price = Number(t.price);
  return round2(price);
}
function priceLine(catalogue, sku, qty, setupFee = 0, printFee = 0, decoration = '') {
  const product = catalogue.find((p) => String(p.sku) === String(sku));
  const unitPrice = tierUnitPrice(product?.pricing, qty);
  const setup = Math.max(0, Number(setupFee) || 0);
  const print = Math.max(0, Number(printFee) || 0);
  const lineTotal = round2(qty * unitPrice + setup + qty * print);
  return { unitPrice, setupFee: round2(setup), printFee: round2(print), decoration: textMax(decoration, 40, 'Decoration', 'decoration'), lineTotal };
}

/**
 * The next order number of a project: ORD-<yy>-<project sequence>-NN. The year is the one in the PROJECT number (PRJ-26-014 gives ORD-26-014-NN
 * even when the order is placed in 2027), so the orders of a project stay grouped under it. Only a malformed project number takes the year of `at`.
 */
function orderNoForProject(db, projectNo, at = new Date()) {
  return (async () => {
    const parts = String(projectNo || '').split('-');
    const suffix = parts.pop();
    const fromProject = /^\d{2}$/.test(parts[1] || '') ? parts[1] : '';
    const yy = fromProject || String(at.getUTCFullYear() % 100).padStart(2, '0');
    const prefix = `ORD-${yy}-${suffix}-`;
    const rows = await db.prepare('SELECT order_no FROM orders WHERE order_no LIKE ?1').bind(`${prefix}%`).all();
    let seq = 0;
    for (const r of rows.results || []) {
      const n = int(String(r.order_no || '').slice(prefix.length), 0);
      if (n > seq) seq = n;
    }
    return prefix + String(seq + 1).padStart(2, '0');
  })();
}

// The client's catalogue (price lookup for the legacy order actions and the old product picker). The old per-account showcase pool
// is retired (D30): it is not read. Which products a project may add is its Showcase list (selection.js); the server checks every add.
async function showcaseForDashboard(db, customerId, scope = null) {
  try {
    let cats, prods;
    if (scope) {
      // Client tier (P2): this client's own categories and products.
      const c = await loadClientCatalog(db, { clientId: scope.clientId, customer: { id: customerId } },
        'id, category_id, sku, name, image, colors_json, sizes_json, pricing_json');
      cats = { results: c.categories };
      prods = { results: c.products };
    } else {
      cats = await db.prepare('SELECT id, name FROM showcase_categories ORDER BY sort ASC, name ASC').all();
      prods = await db.prepare(
        `SELECT id, category_id, sku, name, image, colors_json, sizes_json, pricing_json
         FROM showcase_products ORDER BY sort ASC, name ASC`
      ).all();
    }
    const names = new Map((cats.results || []).map((c) => [c.id, c.name]));
    const list = (prods.results || []).map((p) => {
      let price = 0;
      try {
        const arr = JSON.parse(p.pricing_json || '[]');
        if (Array.isArray(arr) && arr.length) price = Number(arr[0].price) || 0;
      } catch {}
      return {
        id: String(p.id), sku: p.sku || String(p.id), name: p.name,
        image: p.image || '', price, category: names.get(p.category_id) || '',
        colors: arrayOf(parseJson(p.colors_json, [])),
        sizes: arrayOf(parseJson(p.sizes_json, [])),
        pricing: arrayOf(parseJson(p.pricing_json, [])),
      };
    });
    return list;
  } catch (e) {
    console.error('dashboard showcase:', e?.message);
    return [];
  }
}

// Capability each client-tier action needs (user-permission-design.md §5.4). Enforced inside mutateDashboard
// when a scope is passed, so no caller can skip it; unknown actions are a plain 400.
export const DASHBOARD_ACTION_CAPS = Object.freeze({
  addShortlist: 'selection.edit',
  removeShortlist: 'selection.edit',
  confirmShortlist: 'selection.confirm',
  confirmOrder: 'order.confirm',
  completeProject: 'order.confirm',
  acceptPrice: 'order.confirm',
  questionPrice: 'order.confirm',
});
// Client actions of the old JSON flow that no longer exist. They answer 410 for every member, whatever the role, and write nothing:
// the design step lives in the Mockups tab (authenticated mockup routes, one row per product, Gate 1 and Gate 2 enforced by the server).
// The old column client_projects.mockups_json is read-only history now.
export const RETIRED_DASHBOARD_ACTIONS = Object.freeze({
  createProject: 'PROJECT_CREATE_RETIRED', // projects are set up by Cyndi in the admin (adminCreateProject); a client cannot create one
  uploadMockup: 'USE_MOCKUPS_TAB',
  removeMockup: 'USE_MOCKUPS_TAB',
  returnMockup: 'USE_MOCKUPS_TAB',
  confirmMockup: 'USE_MOCKUPS_TAB',
});
export function retiredActionError(action) {
  const code = Object.prototype.hasOwnProperty.call(RETIRED_DASHBOARD_ACTIONS, action) ? RETIRED_DASHBOARD_ACTIONS[action] : null;
  if (!code) return null;
  const message = code === 'PROJECT_CREATE_RETIRED' ? 'Projects are set up by Cyndi Global'
    : 'This action has moved: upload, review and approve designs in the Mockups tab';
  return Object.assign(new Error(message), { status: 410, code });
}
// Activity lines whose text carries an amount ("$123.00 · 600 pcs").
const PRICED_ACTIVITY = new Set(['order_created', 'order_priced']);

/**
 * The legacy [name, sku, price, image] shortlist of each project that HAS a selection sheet, derived from the sheet's lines (one entry
 * per product, in the order of its first line). A project without a sheet is not in the map (the caller falls back to shortlist_json).
 * The first price tier is the old "price" slot; the caller blanks it for a role without price.view. Never throws: a database that
 * does not have the S3a tables yet simply has no sheets.
 */
async function shortlistsFromSheets(db, projectNos) {
  const out = new Map();
  if (!projectNos.length) return out;
  try {
    await ensureSelectionSchema(db);
    for (let i = 0; i < projectNos.length; i += 90) {
      const part = projectNos.slice(i, i + 90);
      const marks = part.map((_, k) => `?${k + 1}`).join(', ');
      const res = await db.prepare(`SELECT s.project_no, l.product_id, MIN(l.line_no) AS first_line, p.name, p.sku, p.image, p.pricing_json
        FROM selection_sheets s
        LEFT JOIN selection_sheet_lines l ON l.project_no = s.project_no
        LEFT JOIN showcase_products p ON p.id = l.product_id AND p.client_id = s.client_id
        WHERE s.project_no IN (${marks}) GROUP BY s.project_no, l.product_id ORDER BY s.project_no ASC, first_line ASC`).bind(...part).all();
      for (const r of res.results || []) {
        if (!out.has(r.project_no)) out.set(r.project_no, []);
        if (r.product_id == null) continue; // a sheet without lines
        const tiers = arrayOf(parseJson(r.pricing_json, []));
        out.get(r.project_no).push([r.name || 'Product', r.sku || r.product_id, Number(tiers[0]?.price) || 0, r.image || '']);
      }
    }
  } catch (e) {
    console.error('dashboard shortlist from sheets:', String(e?.message || e).slice(0, 120));
    out.clear();
  }
  return out;
}

/**
 * What the Projects tab needs to say whose turn it is, per project: sheet status and line count, whether Cyndi published the project
 * Showcase list, and the mockup counts by status. Never throws (a database without those tables simply has no facts).
 */
async function turnFacts(db, projectNos, canMockups) {
  const out = new Map(projectNos.map((no) => [no, { sheetStatus: null, sheetLines: 0, showcasePublished: false, mockupCounts: {} }]));
  const marks = (part) => part.map((_, k) => `?${k + 1}`).join(', ');
  const read = async (sql, each) => {
    for (let i = 0; i < projectNos.length; i += 90) {
      const part = projectNos.slice(i, i + 90);
      try { for (const r of (await db.prepare(sql.replace('%IN%', marks(part))).bind(...part).all()).results || []) each(r); } catch (e) {
        console.error('dashboard turn facts:', String(e?.message || e).slice(0, 120));
      }
    }
  };
  await read('SELECT s.project_no, s.status, (SELECT COUNT(*) FROM selection_sheet_lines l WHERE l.project_no = s.project_no) AS n FROM selection_sheets s WHERE s.project_no IN (%IN%)',
    (r) => { const f = out.get(r.project_no); if (f) { f.sheetStatus = r.status; f.sheetLines = Number(r.n) || 0; } });
  await read("SELECT project_no FROM project_showcases WHERE status = 'published' AND project_no IN (%IN%)",
    (r) => { const f = out.get(r.project_no); if (f) f.showcasePublished = true; });
  if (canMockups) {
    await read("SELECT project_no, status, COUNT(*) AS n FROM mockups WHERE status <> 'void' AND project_no IN (%IN%) GROUP BY project_no, status",
      (r) => { const f = out.get(r.project_no); if (f) f.mockupCounts[r.status] = Number(r.n) || 0; });
  }
  return out;
}
// One read assembles every dashboard section from real D1 rows.
// `scope` = { clientId, caps } from requireClientCapability (the client tier, P2): projects and orders are
// read by client_id (every member of the company sees the same projects), and the sections a role may not see
// are not generated at all: orders need order.view, amounts need price.view (stock has its own endpoint, /api/client/inventory).
// Without a scope (admin tooling, old callers) the legacy per-account behaviour is unchanged.
export async function loadDashboard(db, user, scope = null) {
  await ensureDashboardSchema(db);
  // New accounts start with an empty project list. Demo seeding was removed
  // because "Projects" must be the real starting point for every client event.
  const id = uid(user);
  const caps = scope?.caps || null;
  // Client tier: each section is built only when its own capability is present (a role without shortlist.view
  // gets an empty project list, not an error). The design team (mockup.view only) reads its projects through
  // GET /api/client/mockups, so it gets nothing here.
  const withProjects = !scope || caps.has('shortlist.view');
  // The three independent reads (projects, orders, catalogue) run together: fewer sequential D1 round trips.
  const withCatalogue = !scope || caps.has('catalog.view');
  const cataloguePromise = withCatalogue ? showcaseForDashboard(db, id, scope) : Promise.resolve([]);
  const pPromise = !withProjects ? { results: [] } : scope
    ? db.prepare("SELECT * FROM client_projects WHERE status <> 'test_archive' AND client_id = ?1 ORDER BY created_at DESC").bind(Number(scope.clientId)).all()
    : db.prepare("SELECT * FROM client_projects WHERE status <> 'test_archive' AND user_id = ?1 ORDER BY created_at DESC").bind(id).all();
  // Orders carry amounts: the section needs order.view AND price.view (no role has the first without the second).
  const withOrders = !scope || (caps.has('order.view') && hasPrice(caps));
  // Stock is no longer netted from the orders: GET /api/client/inventory reads the real stock (item 11).
  const oPromise = !withOrders ? { results: [] }
    : scope
      ? db.prepare("SELECT * FROM orders WHERE client_id = ?1 AND NOT EXISTS (SELECT 1 FROM client_projects p WHERE p.project_no = orders.project_no AND p.status = 'test_archive') AND COALESCE(order_channel, 'M1') <> 'M5' ORDER BY created_at DESC LIMIT 200").bind(Number(scope.clientId)).all()
      : db.prepare("SELECT * FROM orders WHERE customer_id = ?1 AND NOT EXISTS (SELECT 1 FROM client_projects p WHERE p.project_no = orders.project_no AND p.status = 'test_archive') AND COALESCE(order_channel, 'M1') <> 'M5' ORDER BY created_at DESC LIMIT 200").bind(Number(id)).all();
  const [pRes, oRes] = await Promise.all([pPromise, oPromise]);
  // Orders Cyndi created for the client (the audit rows); the client sees that it was done on their behalf, not which admin did it.
  const behalf = scope && withOrders && (oRes.results || []).some((r) => String(r.order_no || '').startsWith('ORD-'))
    ? await onBehalfMarkers(db, scope.clientId) : new Map();
  const orders = (oRes.results || []).map((r) => {
    const channel = normalizeChannel(r.order_channel, r.source_type === 'REWARDS_STORE' ? 'M2'
      : r.source_type === 'PERSONAL_LINK' ? 'M3' : r.source_type === 'OPEN_PORTAL' ? 'M4' : 'M1');
    const meta = CHANNELS[channel];
    return {
      id: r.order_no,
      project: r.project_no || '',
      created: day(r.created_at),
      items: shapeOrderItems(r.items_json),
      status: r.status || 'received',
      total: Number(r.total || 0),
      channel,
      channelLabel: channelLabel(channel),
      kind: orderKind(r),
      portalId: r.portal_id || '',
      isTest: Number(r.is_test) === 1,
      origin: r.origin_type || meta.origin,
      sourceType: r.source_type || meta.sourceType,
      approvalStatus: r.approval_status || 'NOT_REQUIRED',
      fulfilmentStatus: r.fulfilment_status || 'READY_FOR_DISPATCH',
      createdOnBehalf: behalf.has(r.order_no) ? { at: behalf.get(r.order_no).at, for: String(r.customer_name || '') } : null,
      // Orders for a person outside the client (personal link, open link, shipping order): only city and country leave the server in
      // this payload. The full address is shown on the approval card and the Cyndi pages, never in a list.
      shipping: r.shipping_name && LIMITED_ADDRESS_SOURCES.has(r.source_type) ? {
        countryCode: r.shipping_country_code || '', city: r.shipping_city || '',
      } : r.shipping_name ? {
        name: r.shipping_name, email: r.shipping_email || '', phone: r.shipping_phone || '',
        countryCode: r.shipping_country_code || '', state: r.shipping_state || '',
        city: r.shipping_city || '', postalCode: r.shipping_postal_code || '',
        address1: r.shipping_address_line1 || '', address2: r.shipping_address_line2 || '',
      } : null,
    };
  });

  const projectRows = pRes.results || [];
  const feed = await listActivity(db, projectRows.map((r) => r.project_no));
  const byProject = new Map();
  for (const a of feed) {
    if (!byProject.has(a.project)) byProject.set(a.project, []);
    byProject.get(a.project).push(a);
  }

  // Whitelist per capability (client tier): the shortlist keeps its [name, sku, price, image] shape but the
  // price slot is null without price.view; mockups need mockup.view; the order count needs order.view; activity
  // lines that print an amount are dropped without price.view.
  const sheetLists = await shortlistsFromSheets(db, projectRows.map((r) => r.project_no));
  const shapeShortlist = (raw) => {
    const list = Array.isArray(raw) ? raw : arrayOf(parseJson(raw, []));
    if (!scope || hasPrice(caps)) return list;
    return list.map((row) => (Array.isArray(row) ? [row[0], row[1], null, row[3]] : row));
  };
  const shapeActivity = (list) => (!scope || (hasPrice(caps) && caps.has('order.view'))
    ? list : list.filter((a) => !PRICED_ACTIVITY.has(a.action)));
  const facts = withProjects ? await turnFacts(db, projectRows.map((r) => r.project_no), !scope || caps.has('mockup.view')) : new Map();
  const projects = projectRows.map((r) => {
    const activity = shapeActivity(byProject.get(r.project_no) || []);
    return {
      id: r.project_no,
      name: r.title,
      creator: r.created_by,
      created: day(r.created_at),
      updated: day(r.updated_at),
      brief: text(r.brief, 600),
      deliveryCity: text(r.delivery_city, 120),
      stage: int(r.stage, 1),
      done: projectIsClosed(r),
      closed: projectIsClosed(r) && r.status !== 'completed',
      status: r.status || 'active',
      phase: r.phase || '',
      ...(facts.get(r.project_no) || {}),
      // S3a: the old keys shortlist / stage / done stay (the Showcase app reads them). The shortlist is derived from the project's selection
      // sheet (one entry per product); only a project that has no sheet at all still shows its old shortlist_json (read-only history).
      // Only with shortlist.view (portal-access rule).
      shortlist: !scope || caps.has('shortlist.view')
        ? shapeShortlist(sheetLists.has(r.project_no) ? sheetLists.get(r.project_no) : r.shortlist_json) : [],
      mockups: !scope || caps.has('mockup.view') ? arrayOf(parseJson(r.mockups_json, [])) : [],
      ...(withOrders ? { orderCount: orders.filter((o) => o.project === r.project_no).length } : {}),
      activity,
      latest: activity[0] || null,
    };
  });

  // Product picker: id, sku, name, image, category, colours, sizes always; price and tiers only with price.view.
  const catalogue = await cataloguePromise;
  const pickable = scope ? catalogue.map((p) => ({
    id: p.id, sku: p.sku, name: p.name, image: p.image, category: p.category, colors: p.colors, sizes: p.sizes,
    ...priceOnly(caps, { price: p.price, pricing: p.pricing }),
  })) : catalogue;
  return {
    user: { id: user.id, email: user.email, displayName: user.displayName || user.display_name },
    projects,
    ...(scope ? { capabilities: [...caps].sort() } : {}),
    showcase: pickable,
    ...(withOrders ? { orders } : {}),
    // The static examples are for legacy, unscoped previews only. Company members see live records.
    showcases: scope ? [] : [
      ['Cyndi Design | Global Onboarding', '74', '04/08/2026'],
      ['Brand Refresh | Holiday Event', '73', '04/02/2026'],
      ['EMEA Client Gifts | Swag', '143', '03/25/2026'],
    ],
    portals: scope ? [] : [
      'New Hire Kits (/newhire-welcome)',
      'Employee Swag (/employeeswag)',
      'Client Gifts (/clientgifts)',
      'EMEA Portal (/emea)',
    ],
  };
}

// Client tier: a project is found by its client_id (the caller's company), not by the account that created it;
// a project of another company is a plain 404 (same as an unknown number). Legacy callers: by user_id.
async function getProject(db, user, projectNo, scope = null) {
  const r = scope
    ? await db.prepare("SELECT * FROM client_projects WHERE status <> 'test_archive' AND project_no = ?1 AND client_id = ?2").bind(projectNo, Number(scope.clientId)).first()
    : await db.prepare("SELECT * FROM client_projects WHERE status <> 'test_archive' AND project_no = ?1 AND user_id = ?2").bind(projectNo, uid(user)).first();
  if (!r) throw Object.assign(new Error('Project not found'), { status: 404 });
  return r;
}

// A SelectionError (selection.js) as the plain Error with status + code that the dashboard endpoint turns into a response.
function selectionToHttp(e) {
  if (e && e.name === 'SelectionError') {
    return Object.assign(new Error(e.status >= 500 ? 'The service is not ready yet, please try again later' : e.message), { status: e.status, code: e.code });
  }
  return e;
}

// POST /api/portal/dashboard/ — every dashboard action, written back to D1.
export async function mutateDashboard(db, user, body, scope = null) {
  await ensureDashboardSchema(db);
  const action = text(body?.action, 40);
  const retired = retiredActionError(action);
  if (retired) throw retired;
  // Client tier: the capability for this action, checked here as well as at the endpoint (default deny).
  if (scope) {
    const need = DASHBOARD_ACTION_CAPS[action];
    if (!need) throw Object.assign(new Error('Unknown action'), { status: 400 });
    if (!scope.caps.has(need)) throw Object.assign(new Error('You do not have permission to do this'), { status: 403, code: 'NO_CAPABILITY' });
  }
  const projectNo = text(body?.projectNo, 40);
  const row = await getProject(db, user, projectNo, scope);
  const ts = now();

  switch (action) {
    // S3a compatibility layer (workflow-redesign.md §16 S3a row). The three old shortlist actions now work on the project's selection
    // sheet: addShortlist writes ONE line (qty 1, first colour and size) to the DRAFT sheet and only for a product on the project's
    // PUBLISHED Showcase (409 NOT_IN_SHOWCASE / NO_PUBLISHED_SHOWCASE); removeShortlist deletes only from the draft; confirmShortlist
    // is retired (410 USE_SELECTION_CONFIRM: the confirmation needs the revision and content hash the Shortlist tab shows).
    // shortlist_json is not written any more. The stage column follows the phase (syncLegacyStage).
    case 'addShortlist': {
      const ids = (Array.isArray(body?.productIds) ? body.productIds : [body?.productId])
        .map((x) => (typeof x === 'string' ? x.trim() : '')).filter(Boolean);
      if (!ids.length) throw Object.assign(new Error('Choose a product first'), { status: 400 });
      const clientId = scope ? Number(scope.clientId) : (row.client_id == null ? null : Number(row.client_id));
      if (clientId == null) throw Object.assign(new Error('This project is not assigned to a company yet'), { status: 409, code: 'PROJECT_NO_CLIENT' });
      const picked = [];
      try {
        for (const id of [...new Set(ids)]) {
          const r = await legacyAddToDraft(db, { clientId, projectNo, productId: id, actor: { kind: 'client_user', id: user.id } });
          if (r.added) picked.push(id);
        }
      } catch (e) { throw selectionToHttp(e); }
      if (picked.length) {
        const names = [];
        for (const id of picked) {
          const p = await db.prepare('SELECT name FROM showcase_products WHERE id = ?1 AND client_id = ?2').bind(id, clientId).first();
          names.push(p?.name || 'Product');
        }
        await syncLegacyStage(db, projectNo).catch(() => {});
        await logActivity(db, projectNo, uname(user), 'shortlist_item_added',
          `${picked.length} product${picked.length === 1 ? '' : 's'} added from your showcase: ${names.join(', ')}`, 'client');
      }
      return { ok: true, added: picked.length, message: picked.length ? `${picked.length} product(s) added to the shortlist` : 'Already in the shortlist' };
    }
    case 'removeShortlist': {
      const clientId = scope ? Number(scope.clientId) : (row.client_id == null ? null : Number(row.client_id));
      await ensureSelectionSchema(db);
      const sheet = clientId == null ? null : await db.prepare('SELECT status FROM selection_sheets WHERE project_no = ?1 AND client_id = ?2').bind(projectNo, clientId).first();
      if (!sheet || sheet.status !== 'draft') {
        throw Object.assign(new Error(sheet ? 'The selection is confirmed; reopen it in the Shortlist tab to change it' : 'There is no draft selection yet; use the Shortlist tab'),
          { status: 409, code: 'NOT_DRAFT' });
      }
      // The old index points into the list of products (one line per product, in line order).
      const products = (await db.prepare('SELECT line_no FROM selection_sheet_lines WHERE project_no = ?1 ORDER BY line_no ASC').bind(projectNo).all()).results || [];
      const i = int(body?.index, -1);
      if (i < 0 || i >= products.length) throw Object.assign(new Error('Invalid index'), { status: 400 });
      try {
        await removeLine(db, { clientId, projectNo, actor: { kind: 'client_user', id: user.id }, lineNo: Number(products[i].line_no) });
      } catch (e) { throw selectionToHttp(e); }
      return { ok: true, message: 'Product removed from shortlist' };
    }
    case 'confirmShortlist': {
      throw Object.assign(new Error('Confirm your selection in the Shortlist tab'), { status: 410, code: 'USE_SELECTION_CONFIRM' });
    }
    case 'confirmOrder':
      return confirmProjectOrder(db, user, { projectNo, scope, row, now: ts, items: body?.items, requestKey: body?.requestKey });
    case 'completeProject':
      return completeProjectForClient(db, user, { scope, row, now: ts });
    case 'acceptPrice':
    case 'questionPrice': {
      if (!scope || scope.clientId == null) throw orderError(403, 'CLIENT_SCOPE_REQUIRED', 'A company membership is required');
      if (!scope.caps?.has('order.confirm')) throw orderError(403, 'NO_CAPABILITY', 'You do not have permission to do this');
      const orderNo = text(body?.orderNo, 40);
      const owner = await db.prepare('SELECT project_no FROM orders WHERE order_no = ?1 AND client_id = ?2').bind(orderNo, Number(scope.clientId)).first();
      if (!owner || owner.project_no !== row.project_no) throw orderError(404, 'NOT_FOUND', 'Order not found');
      const common = { orderNo, offerId: body?.offerId, clientId: Number(scope.clientId), now: ts, actor: { kind: 'client_user', id: String(user.id) }, actorName: uname(user) };
      return action === 'acceptPrice' ? acceptPrice(db, common) : questionPrice(db, { ...common, reason: body?.reason });
    }
    default:
      throw Object.assign(new Error('Unknown action'), { status: 400 });
  }
}


const orderError = (status, code, message, extra = {}) => Object.assign(new Error(message), { status, code, ...extra });
export const ON_BEHALF_AUDIT_ACTION = 'order.create_on_behalf';
/**
 * The order step for a project, shared by the client's "Place order" (confirmOrder) and Cyndi's "Create order for client"
 * (adminCreateOrderForClient). ONE code path builds the order: the checks of Gate 1, Gate 2 and the phase (checkOrderGates), the lines
 * from the request (buildOrderLines of order-lines.js: product x colour x size x quantity of the products on the confirmed Shortlist) and
 * the batch (placeProjectOrder) in which the gates are checked again inside the INSERT ... WHERE. A project can have several orders, with
 * no cap and no "remaining quantity". The amount is an ESTIMATE (price_state 'estimate'): Cyndi sends the final price later (order-pricing.js).
 * The request carries `items` ([{ productId, colorId, size, qty, note? }]) and, for Cyndi, unit prices per product.
 * The project stays open (phase ORDER_CONFIRMED) until completeProject closes it by hand.
 * Errors (status code): 403 NO_CAPABILITY | CLIENT_SCOPE_REQUIRED; 404; 409 PROJECT_COMPLETED, GATE1_NOT_CONFIRMED, GATE2_NOT_APPROVED,
 * WRONG_PHASE, PRODUCT_UNAVAILABLE, PRICE_MISSING, EMPTY_SELECTION, STALE_VERSION, PROJECT_NO_CLIENT;
 * 400 BAD_ITEMS | BAD_PRICE | UNKNOWN_PRODUCT | BAD_QUANTITY | INVALID_COLOUR | INVALID_SIZE.
 */
/** Phase, Gate 1 and Gate 2 for the order step; throws the stable error, otherwise returns the confirmed revision and hash. */
async function checkOrderGates(db, projectNo, clientId) {
  await ensureSelectionSchema(db);
  await ensureOrderChannelSchema(db);
  // Re-read the phase here (the row the caller has may be a moment old).
  const phase = (await db.prepare("SELECT phase FROM client_projects WHERE status <> 'test_archive' AND project_no = ?1 AND client_id = ?2").bind(projectNo, clientId).first())?.phase;
  if (phase === 'COMPLETED') throw orderError(409, 'PROJECT_COMPLETED', 'This project is completed; no further orders can be placed', { phase });
  const g1 = await assertGate1(db, projectNo, { clientId });
  if (!g1.ok) throw orderError(409, g1.code, g1.message);
  const g2 = await assertGate2(db, projectNo, { clientId, revision: g1.revision, contentHash: g1.contentHash });
  if (!g2.ok) throw orderError(409, g2.code, g2.message);
  if (phase !== 'MOCKUP_APPROVED' && phase !== 'ORDER_CONFIRMED') throw orderError(409, 'WRONG_PHASE', 'The project is not at the order step', { phase });
  return { phase, revision: g1.revision, contentHash: g1.contentHash };
}
/**
 * One batch: the gates are checked again inside the INSERT ... WHERE and in a guard statement, so a reopen between the read and the write
 * rolls everything back; every product of the order must still be a visible line of the confirmed Shortlist. First order: phase MOCKUP_APPROVED -> ORDER_CONFIRMED (audit row); later orders leave the phase alone.
 * The project is never completed here; completeProject does that by hand. `actor` is { kind: 'client_user' | 'cyndi_admin', id },
 * `buyer` the customer columns of the row, `audit` the audit action name, `items` the [{ productId, colorId, size, qty, note? }] of the order.
 */
const NEW_ORDER_ATTEMPTS = 5;
// One form opening of the order drawer sends one request key. The key is stored on the order as po:<project>:<key>:<fingerprint of the items>, in the
// column and unique index (client_id, request_key) of the shipping orders. The same key and items return the first order; the same key with other items is refused.
const REQUEST_KEY_RE = /^[A-Za-z0-9_-]{16,64}$/;
function requestKeyOf(raw) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string' || !REQUEST_KEY_RE.test(raw)) throw orderError(400, 'BAD_REQUEST_KEY', 'The request key is not valid; open the order form again');
  return raw;
}
async function itemsFingerprint(items) {
  const norm = (Array.isArray(items) ? items : []).map((i) => [String(i?.productId ?? ''), String(i?.colorId ?? ''), String(i?.size ?? ''), String(i?.qty ?? ''), String(i?.note ?? '')]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(norm)));
  return Array.from(new Uint8Array(digest).slice(0, 8), (b) => b.toString(16).padStart(2, '0')).join('');
}
async function placeProjectOrder(db, { projectNo, clientId, actor, buyer, audit, unitPrices, items, activity, requestKey = null, now: ts }) {
  const meta = CHANNELS.M1;
  const onBehalf = audit === ON_BEHALF_AUDIT_ACTION;
  let storedKey = null;
  let findReplay = null;
  if (requestKey) {
    await ensureShippingOrderSchema(db);
    const prefix = `po:${projectNo}:${requestKey}:`;
    storedKey = prefix + await itemsFingerprint(items);
    const replay = async () => {
      // scoped by the company and the project (the prefix); a key of another company or project never matches
      const hit = await db.prepare('SELECT order_no, total, item_count, request_key FROM orders WHERE client_id = ?1 AND project_no = ?2 AND substr(request_key, 1, ?3) = ?4')
        .bind(clientId, projectNo, prefix.length, prefix).first();
      if (!hit) return null;
      if (hit.request_key !== storedKey) throw orderError(409, 'REQUEST_KEY_REUSED', 'This order form was already used with other quantities; open New order again for another batch');
      const pieces = Number(hit.item_count) || 0, total = Number(hit.total) || 0;
      return { ok: true, replayed: true, orderNo: hit.order_no, total, pieces, message: `${hit.order_no} created \u00b7 $${total.toFixed(2)} \u00b7 ${pieces} pcs` };
    };
    findReplay = replay;
    const first = await replay();
    if (first) return first;
  }
  for (let attempt = 1; ; attempt++) {
    if (requestKey && attempt > 1) { const again = await findReplay(); if (again) return again; }
    const gate = await checkOrderGates(db, projectNo, clientId);
    const built = await buildOrderLines(db, { projectNo, clientId, items, unitPrices });
    const { snapshot, pieces, goods: total } = built;
    const orderNo = await orderNoForProject(db, projectNo, new Date(ts));
    const itemsJson = JSON.stringify(snapshot);
    // ?1 project, ?2 client, ?3 revision, ?4 hash, ?9 the items of the new order. The same text is the guard and the WHERE of the INSERT.
    const gates = `EXISTS (SELECT 1 FROM client_projects cp WHERE cp.status <> 'test_archive' AND cp.project_no = ?1 AND cp.client_id = ?2 AND cp.phase IN ('MOCKUP_APPROVED', 'ORDER_CONFIRMED'))
      AND ${gate2ConditionSql('?1', '?3', '?4')}
      AND NOT EXISTS (SELECT 1 FROM selection_sheet_lines l WHERE l.project_no = ?1 AND NOT EXISTS (
        SELECT 1 FROM showcase_products p WHERE p.id = l.product_id AND p.client_id = ?2 AND COALESCE(p.hidden, 0) = 0))
      AND NOT EXISTS (SELECT 1 FROM json_each(?9) n WHERE NOT EXISTS (
        SELECT 1 FROM selection_sheet_lines l WHERE l.project_no = ?1 AND l.product_id = json_extract(n.value, '$.productId')))`;
    const noBinds = [null, null, null, null];
    const guardBinds = [projectNo, clientId, gate.revision, gate.contentHash, ...noBinds, itemsJson];
    const statements = [
      guardStmt(db, gates, guardBinds),
      rdxBind(db, `INSERT INTO orders
        (order_no,customer_id,customer_name,customer_email,items_json,item_count,total,status,created_at,status_updated_at,project_no,
         source_type,approval_status,fulfilment_status,order_channel,origin_type,client_id,price_state${storedKey ? ',request_key' : ''})
        SELECT ?5,?6,?7,?8,?9,?10,?11,'confirmed',?12,?12,?1,?13,'NOT_REQUIRED','READY_FOR_DISPATCH',?14,?15,?2,'estimate'${storedKey ? ',?16' : ''} WHERE ${gates}`,
      [projectNo, clientId, gate.revision, gate.contentHash, orderNo, buyer.customerId, buyer.name, buyer.email, itemsJson, pieces, total, ts,
        meta.sourceType, 'M1', meta.origin, ...(storedKey ? [storedKey] : [])]),
      phaseStmt(db, {
        projectNo, clientId, from: ['MOCKUP_APPROVED'], to: 'ORDER_CONFIRMED', now: ts,
        cond: "EXISTS (SELECT 1 FROM orders WHERE order_no = ?5 AND project_no = ?1)", condBinds: [orderNo],
      }),
      // The phase audit row belongs to the first order of the project only (count 1 = this one).
      auditStatement(db, {
        at: ts, actorKind: actor.kind, actorId: actor.id, clientId, entity: 'project', entityId: projectNo, action: 'project.phase',
        before: { phase: 'MOCKUP_APPROVED' }, after: { phase: 'ORDER_CONFIRMED' },
      }, "(SELECT COUNT(*) FROM orders WHERE project_no = ?12 AND order_no LIKE 'ORD-%') = 1 AND EXISTS (SELECT 1 FROM orders WHERE order_no = ?13 AND project_no = ?12)", [projectNo, orderNo]),
      auditStatement(db, {
        at: ts, actorKind: actor.kind, actorId: actor.id, clientId, entity: 'order', entityId: orderNo, action: audit,
        before: { phase: gate.phase },
        after: { project: projectNo, revision: gate.revision, hash: gate.contentHash, lines: snapshot.length, units: pieces, total,
          priceState: 'estimate', products: built.productIds,
          ...(onBehalf ? { onBehalf: true, pricedProducts: unitPrices ? unitPrices.length : 0 } : {}) },
      }, 'EXISTS (SELECT 1 FROM orders WHERE order_no = ?12 AND project_no = ?13)', [orderNo, projectNo]),
      guardStmt(db, "EXISTS (SELECT 1 FROM orders WHERE order_no = ?1 AND project_no = ?2) AND EXISTS (SELECT 1 FROM client_projects WHERE project_no = ?2 AND phase = 'ORDER_CONFIRMED')",
        [orderNo, projectNo]),
    ];
    try {
      await db.batch(statements);
    } catch (e) {
      // Same order number taken by a concurrent order: the batch rolled back; read again and take the next number (or learn the pieces are gone).
      if (/UNIQUE constraint failed: orders/i.test(String(e?.message || e)) && attempt < NEW_ORDER_ATTEMPTS) continue;
      if (isBatchGuardError(e) || /UNIQUE constraint failed: orders/i.test(String(e?.message || e))) {
        // Learn why: re-run the checks on fresh data; they throw the precise error (completed, gates).
        try { await checkOrderGates(db, projectNo, clientId); } catch (g) { if (g?.code === 'PROJECT_COMPLETED') throw g; }
        throw orderError(409, 'STALE_VERSION', 'The selection or the designs changed while confirming; reload and check them again');
      }
      throw e;
    }
    const message = `${orderNo} created${onBehalf ? ' by Cyndi on behalf of the client' : ''} \u00b7 $${total.toFixed(2)} \u00b7 ${pieces} pcs`;
    await logActivity(db, projectNo, activity.by, 'order_created', message, activity.audience);
    return { ok: true, orderNo, total, pieces, message };
  }
}
/**
 * "Mark project as completed": the project is closed by hand once every batch is done (never automatically, not even when nothing is left to
 * order). Needs the phase ORDER_CONFIRMED and at least one non-cancelled order. Phase -> COMPLETED, status completed, two audit rows.
 * `actor` is { kind: 'client_user' | 'cyndi_admin', id }.
 */
async function completeProject(db, { projectNo, clientId, actor, now: ts, activity }) {
  await ensureSelectionSchema(db);
  const phase = (await db.prepare("SELECT phase FROM client_projects WHERE status <> 'test_archive' AND project_no = ?1 AND client_id = ?2").bind(projectNo, clientId).first())?.phase;
  if (!phase) throw orderError(404, 'NOT_FOUND', 'Project not found');
  if (phase === 'COMPLETED') throw orderError(409, 'ALREADY_COMPLETED', 'This project is already completed', { phase });
  const open = "EXISTS (SELECT 1 FROM orders WHERE project_no = ?1 AND order_no LIKE 'ORD-%' AND LOWER(COALESCE(status, '')) <> 'cancelled')";
  if (phase !== 'ORDER_CONFIRMED') throw orderError(409, 'WRONG_PHASE', 'Only a project with a purchase order can be marked as completed', { phase });
  const hasOrder = await db.prepare(`SELECT ${open} AS ok`).bind(projectNo).first();
  if (!Number(hasOrder?.ok)) throw orderError(409, 'NO_ORDERS', 'Place at least one purchase order before completing the project');
  // A final price that waits for the client admin (offered) or for Cyndi after a question (questioned) is an open item: finish it first.
  await ensureOrderPricingSchema(db);
  const pending = "EXISTS (SELECT 1 FROM orders WHERE project_no = ?1 AND order_no LIKE 'ORD-%' AND LOWER(COALESCE(status, '')) <> 'cancelled' AND price_state IN ('offered', 'questioned'))";
  const priceBlock = () => orderError(409, 'PRICE_PENDING', 'A final price is still waiting to be settled. Accept it (or wait for the revised price) before completing the project');
  if (Number((await db.prepare(`SELECT ${pending} AS pending`).bind(projectNo).first())?.pending)) throw priceBlock();
  try {
    await db.batch([
      guardStmt(db, `${open} AND NOT ${pending} AND EXISTS (SELECT 1 FROM client_projects WHERE status <> 'test_archive' AND project_no = ?1 AND client_id = ?2 AND phase = 'ORDER_CONFIRMED')`, [projectNo, clientId]),
      phaseStmt(db, { projectNo, clientId, from: ['ORDER_CONFIRMED'], to: 'COMPLETED', now: ts }),
      rdxBind(db, "UPDATE client_projects SET status = 'completed' WHERE project_no = ?1 AND client_id = ?2 AND phase = 'COMPLETED'", [projectNo, clientId]),
      phaseAuditStmt(db, { projectNo, clientId, actor: { actorKind: actor.kind, actorId: actor.id }, from: 'ORDER_CONFIRMED', to: 'COMPLETED', now: ts }),
      auditStatement(db, {
        at: ts, actorKind: actor.kind, actorId: actor.id, clientId, entity: 'project', entityId: projectNo, action: 'project.complete',
        before: { phase: 'ORDER_CONFIRMED' }, after: { phase: 'COMPLETED' },
      }, "EXISTS (SELECT 1 FROM client_projects WHERE project_no = ?12 AND phase = 'COMPLETED')", [projectNo]),
      guardStmt(db, "EXISTS (SELECT 1 FROM client_projects WHERE project_no = ?1 AND phase = 'COMPLETED')", [projectNo]),
    ]);
  } catch (e) {
    if (isBatchGuardError(e)) {
      const again = (await db.prepare("SELECT phase FROM client_projects WHERE status <> 'test_archive' AND project_no = ?1").bind(projectNo).first())?.phase;
      if (again === 'COMPLETED') throw orderError(409, 'ALREADY_COMPLETED', 'This project is already completed', { phase: again });
      if (Number((await db.prepare(`SELECT ${pending} AS pending`).bind(projectNo).first())?.pending)) throw priceBlock();
      throw orderError(409, 'STALE_VERSION', 'The project changed meanwhile; reload and try again');
    }
    throw e;
  }
  const message = `Project marked as completed${activity.audience === 'admin' ? ' by Cyndi' : ''}`;
  await logActivity(db, projectNo, activity.by, 'project_completed', message, activity.audience);
  return { ok: true, message: 'Project marked as completed' };
}
/** "Place order" by the client admin. Request prices and channel are never read; only `items`. */
async function confirmProjectOrder(db, user, { projectNo, scope, row, now: ts, items, requestKey }) {
  if (!scope || scope.clientId == null) throw orderError(403, 'CLIENT_SCOPE_REQUIRED', 'A company membership is required to confirm an order');
  if (!scope.caps?.has('order.confirm')) throw orderError(403, 'NO_CAPABILITY', 'You do not have permission to do this');
  const clientId = Number(scope.clientId);
  if (Number(row.client_id) !== clientId) throw orderError(404, 'NOT_FOUND', 'Project not found');
  const key = requestKeyOf(requestKey);
  return placeProjectOrder(db, {
    projectNo, clientId, now: ts, audit: 'order.confirm', unitPrices: null, items: items == null ? null : items, requestKey: key,
    actor: { kind: 'client_user', id: String(user.id) },
    buyer: { customerId: Number(uid(user)) || 0, name: uname(user), email: user.email || '' },
    activity: { by: uname(user), audience: 'client' },
  });
}
/** "Mark project as completed" by a member who may confirm orders (client admin). Only the project number is read. */
async function completeProjectForClient(db, user, { scope, row, now: ts }) {
  if (!scope || scope.clientId == null) throw orderError(403, 'CLIENT_SCOPE_REQUIRED', 'A company membership is required to complete a project');
  if (!scope.caps?.has('order.confirm')) throw orderError(403, 'NO_CAPABILITY', 'You do not have permission to do this');
  const clientId = Number(scope.clientId);
  if (Number(row.client_id) !== clientId) throw orderError(404, 'NOT_FOUND', 'Project not found');
  return completeProject(db, {
    projectNo: row.project_no, clientId, now: ts, actor: { kind: 'client_user', id: String(user.id) },
    activity: { by: uname(user), audience: 'client' },
  });
}
async function adminOrderProject(db, projectNo) {
  const row = await db.prepare("SELECT project_no, client_id, user_id, title FROM client_projects WHERE status <> 'test_archive' AND project_no = ?1").bind(String(projectNo || '')).first();
  if (!row) throw orderError(404, 'NOT_FOUND', 'Project not found');
  if (row.client_id == null) throw orderError(409, 'PROJECT_NO_CLIENT', 'This project is not assigned to a company yet');
  return row;
}
/**
 * Cyndi's "Create order for client": the same order, phase and side effects as the client's confirm, made on the client's behalf and
 * marked by an audit row (action order.create_on_behalf, actor = the admin id, at = the time). Same Gate 1, Gate 2 and phase; the lines come
 * only from the confirmed selection sheet. `unitPrices` ([{ productId, unitPrice }], optional) are the unit prices Cyndi enters; a product
 * without one keeps the product's price tier. The caller (the admin route) has checked the admin session.
 */
export async function adminCompleteProject(db, projectNo, adminId) {
  await ensureDashboardSchema(db);
  const row = await adminOrderProject(db, projectNo);
  return completeProject(db, {
    projectNo: row.project_no, clientId: Number(row.client_id), now: now(), actor: { kind: 'cyndi_admin', id: String(adminId || 'admin') },
    activity: { by: 'Cyndi Global', audience: 'admin' },
  });
}
export async function adminCreateOrderForClient(db, projectNo, unitPrices, adminId, items = null) {
  await ensureDashboardSchema(db);
  const row = await adminOrderProject(db, projectNo);
  const customer = await db.prepare('SELECT id, email, display_name, username FROM customers WHERE CAST(id AS TEXT) = ?1').bind(String(row.user_id)).first();
  return placeProjectOrder(db, {
    projectNo: row.project_no, clientId: Number(row.client_id), now: now(), audit: ON_BEHALF_AUDIT_ACTION,
    unitPrices: unitPrices == null ? null : unitPrices, items: items == null ? null : items,
    actor: { kind: 'cyndi_admin', id: String(adminId || 'admin') },
    buyer: { customerId: Number(row.user_id) || 0, name: customer?.display_name || customer?.username || '', email: customer?.email || '' },
    activity: { by: 'Cyndi Global', audience: 'admin' },
  });
}
/** Whether Cyndi can create an order for this project now (the same checks as the client), without loading the products: { ready } or { ready: false, code, message }. */
export async function adminOrderGate(db, projectNo) {
  await ensureDashboardSchema(db);
  const row = await adminOrderProject(db, projectNo);
  try {
    await checkOrderGates(db, row.project_no, Number(row.client_id));
    return { ready: true };
  } catch (e) {
    if (!e?.code || e.status !== 409) throw e;
    return { ready: false, code: e.code, message: e.message };
  }
}
/** What the admin dialog shows: whether the order can be created now (the same checks) and the approved products with colours, sizes and tier prices. */
export async function adminPreviewClientOrder(db, projectNo) {
  await ensureDashboardSchema(db);
  const row = await adminOrderProject(db, projectNo);
  const clientId = Number(row.client_id);
  try {
    await checkOrderGates(db, row.project_no, clientId);
    const products = await orderableProducts(db, row.project_no, clientId, { withDesign: true });
    if (!products.length) throw orderError(409, 'EMPTY_SELECTION', 'The confirmed selection has no products');
    return { ready: true, projectNo: row.project_no, products };
  } catch (e) {
    if (!e?.code || e.status !== 409) throw e;
    return { ready: false, projectNo: row.project_no, code: e.code, message: e.message, ...(e.orderNo ? { orderNo: e.orderNo } : {}) };
  }
}
/** Orders created by Cyndi on a client's behalf: Map(order_no -> { at, by }). Read from the audit rows; a failure only hides the marker. */
export async function onBehalfMarkers(db, clientId = null) {
  const out = new Map();
  try {
    const sql = `SELECT entity_id, actor_id, at FROM audit_log WHERE entity = 'order' AND action = ?1${clientId == null ? '' : ' AND client_id = ?2'} LIMIT 2000`;
    const res = await (clientId == null ? db.prepare(sql).bind(ON_BEHALF_AUDIT_ACTION) : db.prepare(sql).bind(ON_BEHALF_AUDIT_ACTION, Number(clientId))).all();
    for (const r of res.results || []) out.set(String(r.entity_id), { at: day(r.at), by: String(r.actor_id || '') });
  } catch (e) { console.error('on-behalf markers:', String(e?.message || e).slice(0, 120)); }
  return out;
}
// ---------------------------------------------------------------------------
// Admin-side project management. These write the SAME client_projects rows the
// customer dashboard reads, so anything published here appears in the client's
// portal immediately (with an activity entry as the "latest action").
// ---------------------------------------------------------------------------

/** All projects across customers, joined with the owner, for the admin console. */
export async function listAdminProjects(db) {
  await ensureDashboardSchema(db);
  const res = await db.prepare(`SELECT p.*, c.email AS owner_email, c.display_name AS owner_name, c.username AS owner_username
    FROM client_projects p LEFT JOIN customers c ON CAST(c.id AS TEXT) = p.user_id
    WHERE p.status <> 'test_archive'
    ORDER BY p.updated_at DESC, p.created_at DESC`).all();
  const rows = res.results || [];
  const orderRes = await db.prepare(
    "SELECT * FROM orders WHERE project_no IS NOT NULL AND NOT EXISTS (SELECT 1 FROM client_projects p WHERE p.project_no = orders.project_no AND p.status = 'test_archive') ORDER BY created_at DESC LIMIT 200"
  ).all();
  const ordersByProject = new Map();
  const behalf = await onBehalfMarkers(db);
  const offers = await offersByOrder(db, (orderRes.results || []).map((o) => o.order_no));
  for (const o of orderRes.results || []) {
    if (!ordersByProject.has(o.project_no)) ordersByProject.set(o.project_no, []);
    const channel = normalizeChannel(o.order_channel, o.source_type === 'REWARDS_STORE' ? 'M2' : 'M1');
    ordersByProject.get(o.project_no).push({
      id: o.order_no, total: Number(o.total || 0), status: o.status || 'confirmed',
      created: day(o.created_at), items: shapeOrderItems(o.items_json),
      priceState: o.price_state || 'fixed', priceVersion: Number(o.price_version || 0),
      shippingCharge: o.shipping_charge == null ? null : Number(o.shipping_charge), offers: offers.get(o.order_no) || [],
      estimateTotal: breakdownOf(o.items_json).goods,
      channel, channelLabel: channelLabel(channel),
      approvalStatus: o.approval_status || 'NOT_REQUIRED',
      createdOnBehalf: behalf.has(o.order_no) ? { at: behalf.get(o.order_no).at, by: behalf.get(o.order_no).by, for: String(o.customer_name || '') } : null,
    });
  }
  const feed = await listActivity(db, rows.map((r) => r.project_no));
  const byProject = new Map();
  for (const a of feed) {
    if (!byProject.has(a.project)) byProject.set(a.project, []);
    byProject.get(a.project).push(a);
  }
  // S3a: the shortlist of a project that has a selection sheet comes from the sheet (the old shortlist_json is history).
  const sheetLists = await shortlistsFromSheets(db, rows.map((r) => r.project_no));
  return rows.map((r) => ({
    id: r.project_no,
    title: r.title,
    customerId: Number(r.user_id) || 0,
    customerEmail: r.owner_email || '',
    customerName: r.owner_name || r.owner_username || '',
    creator: r.created_by,
    created: day(r.created_at),
    updated: day(r.updated_at),
    brief: text(r.brief, 600),
    deliveryCity: text(r.delivery_city, 120),
    stage: int(r.stage, 1),
    phase: r.phase || '',
    status: r.status || 'active',
    done: projectIsClosed(r),
    closed: projectIsClosed(r) && r.status !== 'completed',
    shortlist: sheetLists.has(r.project_no) ? sheetLists.get(r.project_no) : arrayOf(parseJson(r.shortlist_json, [])),
    mockups: arrayOf(parseJson(r.mockups_json, [])),
    orders: ordersByProject.get(r.project_no) || [],
    orderCount: (ordersByProject.get(r.project_no) || []).length,
    activity: byProject.get(r.project_no) || [],
    latest: (byProject.get(r.project_no) || [])[0] || null,
  }));
}

/**
 * Cyndi creates a project for a client account: the ONLY way a project comes into being. The project belongs to the account's company
 * (membership row), starts in phase BRIEF, and is written with its audit row and activity entry by createProject() of selection.js.
 * An account without a company is refused (409 PROJECT_NO_CLIENT): no client could see the project. Optional fields: categories,
 * qtyEstimate, neededBy, budgetNote, deliveryCity. `actorId` = the admin login, recorded in the audit row.
 */
export async function adminCreateProject(db, customer, data, adminName, actorId = 'admin') {
  await ensureDashboardSchema(db);
  const clientId = await clientIdOfMember(db, customer.id);
  if (clientId == null) {
    throw Object.assign(new Error('This account has no company yet; add it to a company before creating a project'), { status: 409, code: 'PROJECT_NO_CLIENT' });
  }
  const fields = {
    title: textMax(data?.title, 160, 'Title', 'title') || 'New SWAG Project',
    brief: textMax(data?.brief, 2000, 'Brief', 'brief'),
    deliveryCity: textMax(data?.deliveryCity ?? data?.delivery_city, 120, 'Delivery city', 'deliveryCity'),
  };
  for (const k of ['categories', 'qtyEstimate', 'neededBy', 'budgetNote']) if (data && data[k] !== undefined && data[k] !== '') fields[k] = data[k];
  const out = await createProject(db, {
    clientId, userId: String(customer.id), createdBy: adminName, createdFor: String(customer.id),
    actor: { kind: 'cyndi_admin', id: String(actorId || 'admin').slice(0, 60) }, fields,
  });
  return { ok: true, projectNo: out.projectNo };
}

export async function adminUpdateProject(db, projectNo, data, adminName) {
  await ensureDashboardSchema(db);
  const title = textMax(data?.title, 160, 'Title', 'title');
  const brief = textMax(data?.brief, 2000, 'Brief', 'brief');
  const deliveryCity = textMax(data?.deliveryCity ?? data?.delivery_city, 120, 'Delivery city', 'deliveryCity');
  if (!title && !brief && !deliveryCity) return { ok: true };
  const sets = [], binds = [];
  if (title) { sets.push('title=?'); binds.push(title); }
  if (brief) { sets.push('brief=?'); binds.push(brief); }
  if (deliveryCity) { sets.push('delivery_city=?'); binds.push(deliveryCity); }
  sets.push('updated_at=?'); binds.push(now());
  binds.push(projectNo);
  const res = await db.prepare(`UPDATE client_projects SET ${sets.join(',')} WHERE project_no=? AND status <> 'test_archive'`).bind(...binds).run();
  if (!Number(res?.meta?.changes ?? res?.changes ?? 0)) throw Object.assign(new Error('Project not found'), { status: 404 });
  await logActivity(db, projectNo, adminName, 'project_updated', title ? `Title set to ${title}` : 'Brief updated', 'admin');
  return { ok: true };
}

/**
 * Retired: the old free-form admin create (lines from the shortlist and the request body, no gates). It stays impossible: always 410, nothing is
 * read or written. Cyndi's gated way is adminCreateOrderForClient (the same code path as the client's confirmOrder).
 */
export async function adminCreateOrder() {
  throw Object.assign(new Error('Orders are confirmed by the client after the designs are approved; the quote step will replace this'), { status: 410, code: 'USE_CLIENT_CONFIRM' });
}

/**
 * Cyndi adds setup / per-piece decoration fees to an existing project order. One guarded batch: the audit row (order.fees) and the UPDATE both
 * need the order not accepted, the working copy unchanged since it was read and, when the page sends it, the price version it showed. A client
 * accepting (or another save) in between leaves nothing written and the answer is 409 (PRICE_ACCEPTED or STALE_VERSION).
 * `opts`: { actorId (the admin login for the audit row), expectedVersion }.
 */
export async function adminUpdateOrderPricing(db, orderNo, lines, adminName, opts = {}) {
  await ensureDashboardSchema(db);
  const row = await db.prepare("SELECT * FROM orders WHERE order_no = ?1 AND NOT EXISTS (SELECT 1 FROM client_projects p WHERE p.project_no = orders.project_no AND p.status = 'test_archive')").bind(orderNo).first();
  if (!row) throw Object.assign(new Error('Order not found'), { status: 404 });
  // Only project purchase orders (ORD-) can be repriced; SHOWCASE-/SW-/RDM- numbers belong to other flows.
  if (!/^ORD-/.test(String(row.order_no || ''))) {
    throw Object.assign(new Error('Only project purchase orders (ORD-) can be repriced'), { status: 403 });
  }
  if (['M3', 'M4'].includes(normalizeChannel(row.order_channel))) {
    throw Object.assign(new Error('Personal redemption prices are fixed; only company orders can be repriced'), { status: 403 });
  }
  const accepted = () => Object.assign(new Error('The client accepted this price; it can no longer be edited'), { status: 409, code: 'PRICE_ACCEPTED' });
  if (row.price_state === 'accepted') throw accepted();
  const expectedVersion = opts.expectedVersion === undefined || opts.expectedVersion === null ? null : Number(opts.expectedVersion);
  if (expectedVersion !== null && (!Number.isInteger(expectedVersion) || expectedVersion !== Number(row.price_version))) {
    throw Object.assign(new Error('The price changed meanwhile; reload and check it again'), { status: 409, code: 'STALE_VERSION' });
  }
  const items = shapeOrderItems(row.items_json);
  const updates = Array.isArray(lines) ? lines : [];
  for (const update of updates) {
    const i = int(update?.index, -1);
    if (i < 0 || i >= items.length || !items[i]) continue;
    const setup = round2(Math.max(0, Number(update?.setupFee) || 0));
    const print = roundPrint(Math.max(0, Number(update?.printFee) || 0));
    const unitPrice = Number(items[i][5]) || 0;
    const qty = Math.max(1, int(items[i][3], 1));
    items[i] = [
      items[i][0], items[i][1], items[i][2], qty, String(items[i][4] || ''),
      unitPrice, lineAmounts(qty, unitPrice, setup, print).total,
      setup, print, String(textMax(update?.decoration || items[i][9], 40, 'Decoration', 'decoration')),
    ];
  }
  const total = orderTotal(items);
  const original = arrayOf(parseJson(row.items_json, []));
  const itemsJson = JSON.stringify(items.map((it, i) => {
    const keep = original[i] && !Array.isArray(original[i]) ? original[i] : {};
    return {
      ...(keep.productId ? { productId: keep.productId } : {}), ...(typeof keep.colorId === 'string' ? { colorId: keep.colorId } : {}), ...(keep.note ? { note: keep.note } : {}),
      ...(keep.offlineVariant === true ? { offlineVariant: true } : {}),
      name: it[0], sku: it[1], size: variantSize(keep, it[2]), quantity: it[3], color: it[4],
      unitPrice: it[5], lineTotal: it[6], setupFee: it[7], printFee: it[8], decoration: it[9],
    };
  }));
  const ts = now();
  // ?1 order, ?2 working copy read, ?3 expected version (NULL = not checked)
  const open = "EXISTS (SELECT 1 FROM orders WHERE order_no = ?1 AND COALESCE(price_state, 'fixed') <> 'accepted' AND items_json = ?2 AND (?3 IS NULL OR price_version = ?3))";
  const binds = [orderNo, row.items_json, expectedVersion];
  const res = await db.batch([
    auditStatement(db, {
      at: ts, actorKind: 'cyndi_admin', actorId: String(opts.actorId || adminName || 'admin'), clientId: row.client_id == null ? null : Number(row.client_id),
      entity: 'order', entityId: orderNo, action: 'order.fees',
      before: { total: round2(row.total) }, after: { total, lines: updates.length },
    }, open.replace(/\?1/g, '?12').replace(/\?2/g, '?13').replace(/\?3/g, '?14'), binds),
    // A save moves the price version, so a page that still shows the old fees cannot send them (STALE_VERSION). While an offer is open
    // (offered) the version stays: it identifies the frozen offer the client may accept, and a working-copy edit does not change that offer.
    rdxBind(db, `UPDATE orders SET items_json = ?4, total = ?5, status_updated_at = ?6,
        price_version = price_version + (CASE WHEN COALESCE(price_state, 'fixed') IN ('estimate', 'questioned') THEN 1 ELSE 0 END)
      WHERE order_no = ?1 AND COALESCE(price_state, 'fixed') <> 'accepted'
      AND items_json = ?2 AND (?3 IS NULL OR price_version = ?3)`, [...binds, itemsJson, total, ts]),
  ]);
  if (!Number(res[res.length - 1]?.meta?.changes || 0)) {
    const now2 = await db.prepare('SELECT price_state FROM orders WHERE order_no = ?1').bind(orderNo).first();
    if (!now2) throw Object.assign(new Error('Order not found'), { status: 404 });
    if (now2.price_state === 'accepted') throw accepted();
    throw Object.assign(new Error('The order changed meanwhile; reload and check it again'), { status: 409, code: 'STALE_VERSION' });
  }
  if (row.project_no) {
    await logActivity(db, row.project_no, adminName, 'order_priced',
      `Cyndi priced ${orderNo} · $${total.toFixed(2)}`, 'admin');
  }
  const after = await db.prepare('SELECT price_version FROM orders WHERE order_no = ?1').bind(orderNo).first();
  return { ok: true, orderNo, total, version: Number(after?.price_version) || 0 };
}
export async function adminDeleteProject(db, projectNo, adminName, actorId = '') {
  await ensureDashboardSchema(db);
  // Delete only when no order references the project. The check, the audit row and the delete are one batch: when an order appears
  // meanwhile the guard fails, nothing is written and the project stays.
  let row = null;
  try { row = await db.prepare("SELECT client_id, phase FROM client_projects WHERE status <> 'test_archive' AND project_no = ?1").bind(projectNo).first(); } catch (e) {
    if (!/no such (table|column)/i.test(String(e?.message))) throw e;
  }
  const noOrders = 'NOT EXISTS (SELECT 1 FROM orders WHERE project_no = ?1)';
  let removed = false;
  if (row) {
    try {
      await db.batch([
        guardStmt(db, `EXISTS (SELECT 1 FROM client_projects WHERE status <> 'test_archive' AND project_no = ?1) AND ${noOrders}`, [projectNo]),
        auditStatement(db, {
          actorKind: 'cyndi_admin', actorId: String(actorId || adminName || 'admin'), clientId: row.client_id == null ? null : Number(row.client_id),
          entity: 'project', entityId: projectNo, action: 'project.delete', before: { phase: row.phase },
        }, `EXISTS (SELECT 1 FROM client_projects WHERE status <> 'test_archive' AND project_no = ?12) AND ${noOrders.replace('?1', '?12')}`, [projectNo]),
        rdxBind(db, `DELETE FROM client_projects WHERE status <> 'test_archive' AND project_no = ?1 AND ${noOrders}`, [projectNo]),
      ]);
      removed = true;
    } catch (e) {
      if (/FOREIGN KEY/i.test(String(e?.message))) {
        throw Object.assign(new Error('This project has a Showcase list, Shortlist or other documents and cannot be deleted. Cancel it instead.'), { status: 409, code: 'HAS_DOCUMENTS' });
      }
      if (!isBatchGuardError(e)) throw e;
      const still = await db.prepare("SELECT project_no FROM client_projects WHERE status <> 'test_archive' AND project_no = ?1").bind(projectNo).first();
      if (still) throw Object.assign(new Error('Project has orders and cannot be deleted'), { status: 409, code: 'HAS_ORDERS' });
      return { ok: true };
    }
  } else {
    const res = await db.prepare(`DELETE FROM client_projects WHERE status <> 'test_archive' AND project_no = ?1 AND ${noOrders}`).bind(projectNo).run();
    if (!Number(res?.meta?.changes || 0)) {
      const still = await db.prepare("SELECT project_no FROM client_projects WHERE status <> 'test_archive' AND project_no = ?1").bind(projectNo).first();
      if (still) throw Object.assign(new Error('Project has orders and cannot be deleted'), { status: 409, code: 'HAS_ORDERS' });
      return { ok: true };
    }
    removed = true;
  }
  if (removed) {
    await logActivity(db, projectNo, adminName, 'project_deleted', 'Project deleted by Cyndi Global', 'admin');
    await db.prepare('DELETE FROM client_project_activity WHERE project_no = ?1').bind(projectNo).run();
  }
  return { ok: true };
}
export { orderNoForProject };
