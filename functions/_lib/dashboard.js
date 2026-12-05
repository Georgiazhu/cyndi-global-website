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
import { loadAllocation } from './order-allocation.js';
import { ensureSelectionSchema } from './selection-schema.js';
import { schemaPresent } from './schema-probe.js';
import { clientIdOfMember, hasPrice, hasStock, loadClientCatalog, priceOnly } from './client-scope.js';
import {
  CHANNELS, ensureOrderChannelSchema, normalizeChannel, channelLabel, orderKind,
} from './order-channels.js';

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
      })) { await ensureOrderChannelSchema(db); return; }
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
  });
}

const now = () => new Date().toISOString();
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
  return { unitPrice, setupFee: round2(setup), printFee: round2(print), decoration: text(decoration, 40), lineTotal };
}

function orderNoForProject(db, projectNo) {
  return (async () => {
    const suffix = String(projectNo || '').split('-').pop();
    const prefix = `ORD-26-${suffix}-`;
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
// are not generated at all: orders and inventory need order.view / inventory.view, amounts need price.view.
// Without a scope (admin tooling, old callers) the legacy per-account behaviour is unchanged.
export async function loadDashboard(db, user, scope = null) {
  await ensureDashboardSchema(db);
  // New accounts start with an empty project list. Demo seeding was removed
  // because "Projects" must be the real starting point for every client event.
  const id = uid(user);
  const caps = scope?.caps || null;
  // Client tier: each section is built only when its own capability is present (a role without shortlist.view
  // or mockup.view gets an empty project list, not an error).
  const withProjects = !scope || caps.has('shortlist.view') || caps.has('mockup.view');
  // The three independent reads (projects, orders, catalogue) run together: fewer sequential D1 round trips.
  const withCatalogue = !scope || caps.has('catalog.view');
  const cataloguePromise = withCatalogue ? showcaseForDashboard(db, id, scope) : Promise.resolve([]);
  const pPromise = !withProjects ? { results: [] } : scope
    ? db.prepare('SELECT * FROM client_projects WHERE client_id = ?1 ORDER BY created_at DESC').bind(Number(scope.clientId)).all()
    : db.prepare('SELECT * FROM client_projects WHERE user_id = ?1 ORDER BY created_at DESC').bind(id).all();
  // Orders carry amounts: the section needs order.view AND price.view (no role has the first without the second).
  const withOrders = !scope || (caps.has('order.view') && hasPrice(caps));
  // The stock view is netted from the order rows, so they are read for inventory.view too; they are only
  // returned (with amounts) when withOrders is true.
  const withInventory = !scope || hasStock(caps);
  const oPromise = !(withOrders || withInventory) ? { results: [] }
    : scope
      ? db.prepare('SELECT * FROM orders WHERE client_id = ?1 ORDER BY created_at DESC LIMIT 200').bind(Number(scope.clientId)).all()
      : db.prepare('SELECT * FROM orders WHERE customer_id = ?1 ORDER BY created_at DESC LIMIT 200').bind(Number(id)).all();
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
      shipping: r.shipping_name ? {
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

  // Dashboard stock is the net of purchase orders (in) and requisitions (out).
  // The warehouse table is the source of truth for admin; this is the client-facing view.
  // Never let a stock-shaping edge case take down the whole Projects page.
  let inventory = [];
  if (withInventory) try {
    const stock = new Map();
    for (const o of orders) {
      const cancelled = ['cancelled', 'rejected'].includes(String(o.status || '').toLowerCase())
        || String(o.approvalStatus || '').toUpperCase() === 'REJECTED';
      // TEST orders never touched stock (workflow-redesign §9.5), so they are not part of the net.
      if (cancelled || o.isTest) continue;
      const isReq = o.kind === 'REQUISITION';
      for (const it of o.items) {
        const color = it[4] || '';
        const key = `${it[1]}::${it[2]}::${color}`;
        const row = stock.get(key) || {
          sku: it[1], name: it[0], color, size: it[2], onHand: 0,
          purchaseOrders: 0, requisitions: 0, source: 'Purchase orders − requisitions',
        };
        const qty = int(it[3], 0);
        row.purchaseOrders += isReq ? 0 : qty;
        row.requisitions += isReq ? qty : 0;
        row.onHand += isReq ? -qty : qty;
        stock.set(key, row);
      }
    }
    inventory = [...stock.values()].sort((a, b) => b.onHand - a.onHand);
  } catch (e) {
    console.error('dashboard stock:', e?.message);
    // Fallback: keep the old positive-only view so Projects / Orders still load.
    try {
      const stock = new Map();
      for (const o of orders) {
        if (!Array.isArray(o.items)) continue;
        for (const it of o.items) {
          if (!Array.isArray(it)) continue;
          const color = it[4] || '';
          const key = `${it[1]}::${it[2]}::${color}`;
          const row = stock.get(key) || {
            sku: it[1], name: it[0], color, size: it[2], onHand: 0,
            purchaseOrders: int(it[3], 0), requisitions: 0, source: 'Purchase orders',
          };
          row.onHand += int(it[3], 0);
          stock.set(key, row);
        }
      }
      inventory = [...stock.values()].sort((a, b) => b.onHand - a.onHand);
    } catch {
      inventory = [];
    }
  }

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
    ...(withInventory ? { inventory } : {}),
    showcases: [
      ['Cyndi Design | Global Onboarding', '74', '04/08/2026'],
      ['Brand Refresh | Holiday Event', '73', '04/02/2026'],
      ['EMEA Client Gifts | Swag', '143', '03/25/2026'],
    ],
    portals: [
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
    ? await db.prepare('SELECT * FROM client_projects WHERE project_no = ?1 AND client_id = ?2').bind(projectNo, Number(scope.clientId)).first()
    : await db.prepare('SELECT * FROM client_projects WHERE project_no = ?1 AND user_id = ?2').bind(projectNo, uid(user)).first();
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
        .map((x) => text(x, 80)).filter(Boolean);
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
      // The old index points into the list of products (one entry per product, order of the first line); all lines of that product go.
      const products = (await db.prepare(`SELECT product_id, MIN(line_no) AS first_line FROM selection_sheet_lines WHERE project_no = ?1
        GROUP BY product_id ORDER BY first_line ASC`).bind(projectNo).all()).results || [];
      const i = int(body?.index, -1);
      if (i < 0 || i >= products.length) throw Object.assign(new Error('Invalid index'), { status: 400 });
      const lineNos = ((await db.prepare('SELECT line_no FROM selection_sheet_lines WHERE project_no = ?1 AND product_id = ?2 ORDER BY line_no ASC')
        .bind(projectNo, products[i].product_id).all()).results || []).map((r) => Number(r.line_no));
      try {
        for (const lineNo of lineNos) await removeLine(db, { clientId, projectNo, actor: { kind: 'client_user', id: user.id }, lineNo });
      } catch (e) { throw selectionToHttp(e); }
      return { ok: true, message: 'Product removed from shortlist' };
    }
    case 'confirmShortlist': {
      throw Object.assign(new Error('Confirm your selection in the Shortlist tab'), { status: 410, code: 'USE_SELECTION_CONFIRM' });
    }
    case 'confirmOrder':
      return confirmProjectOrder(db, user, { projectNo, scope, row, now: ts, items: body?.items });
    case 'completeProject':
      return completeProjectForClient(db, user, { scope, row, now: ts });
    default:
      throw Object.assign(new Error('Unknown action'), { status: 400 });
  }
}


const orderError = (status, code, message, extra = {}) => Object.assign(new Error(message), { status, code, ...extra });
const ORDER_LINE_COLS = `l.line_no, l.product_id, l.color_id, l.size, l.qty, p.sku, p.name, p.pricing_json, p.colors_json, COALESCE(p.hidden, 0) AS hidden,
  p.id AS found_id`;
export const ON_BEHALF_AUDIT_ACTION = 'order.create_on_behalf';
const MAX_UNIT_PRICE = 100000;
/**
 * The order step for a project, shared by the client's "Confirm Purchase Order" (confirmOrder) and Cyndi's "Create order for client"
 * (adminCreateOrderForClient). ONE code path builds the order: the checks of Gate 1, Gate 2 and the phase (checkOrderGates), the lines
 * from the confirmed selection sheet only (readOrderLines + buildOrderSnapshot) and the batch (placeProjectOrder) in which the gates are
 * checked again inside the INSERT ... WHERE. A project can have several orders: each one is a batch (some lines, some quantities) of the
 * confirmed Shortlist and can never take more than what is left (confirmed minus the non-cancelled orders; the same sum is checked in SQL
 * inside the INSERT). The request carries only the optional `items` ([{ lineNo, qty }]; none = everything that is left) and, for Cyndi, unit prices.
 * The project stays open (phase ORDER_CONFIRMED) until completeProject closes it by hand.
 * Errors (status code): 403 NO_CAPABILITY | CLIENT_SCOPE_REQUIRED; 404; 409 PROJECT_COMPLETED, GATE1_NOT_CONFIRMED, GATE2_NOT_APPROVED,
 * WRONG_PHASE, PRODUCT_UNAVAILABLE, PRICE_MISSING, EMPTY_SELECTION, NOTHING_TO_ORDER, OVER_ORDERED, STALE_VERSION, PROJECT_NO_CLIENT;
 * 400 BAD_PRICE | UNKNOWN_LINE | BAD_QUANTITY.
 */
/** Phase, Gate 1 and Gate 2 for the order step; throws the stable error, otherwise returns the confirmed revision and hash. */
async function checkOrderGates(db, projectNo, clientId) {
  await ensureSelectionSchema(db);
  await ensureOrderChannelSchema(db);
  // Re-read the phase here (the row the caller has may be a moment old).
  const phase = (await db.prepare('SELECT phase FROM client_projects WHERE project_no = ?1 AND client_id = ?2').bind(projectNo, clientId).first())?.phase;
  if (phase === 'COMPLETED') throw orderError(409, 'PROJECT_COMPLETED', 'This project is completed; no further orders can be placed', { phase });
  const g1 = await assertGate1(db, projectNo, { clientId });
  if (!g1.ok) throw orderError(409, g1.code, g1.message);
  const g2 = await assertGate2(db, projectNo, { clientId, revision: g1.revision, contentHash: g1.contentHash });
  if (!g2.ok) throw orderError(409, g2.code, g2.message);
  if (phase !== 'MOCKUP_APPROVED' && phase !== 'ORDER_CONFIRMED') throw orderError(409, 'WRONG_PHASE', 'The project is not at the order step', { phase });
  return { phase, revision: g1.revision, contentHash: g1.contentHash };
}
/** The lines of the confirmed selection sheet with their product (the only source of order lines). */
async function readOrderLines(db, projectNo, clientId) {
  const res = await db.prepare(`SELECT ${ORDER_LINE_COLS} FROM selection_sheet_lines l
    LEFT JOIN showcase_products p ON p.id = l.product_id AND p.client_id = ?2
    WHERE l.project_no = ?1 ORDER BY l.line_no ASC`).bind(projectNo, clientId).all();
  const lines = res.results || [];
  if (!lines.length) throw orderError(409, 'EMPTY_SELECTION', 'The confirmed selection has no lines');
  for (const l of lines) {
    if (l.found_id == null || Number(l.hidden) === 1) throw orderError(409, 'PRODUCT_UNAVAILABLE', 'A product of this selection is no longer available; ask Cyndi');
  }
  return lines;
}
const tierPriceOf = (l) => priceLine([{ sku: l.sku, pricing: arrayOf(parseJson(l.pricing_json, [])) }], l.sku, int(l.qty, 0));
/** Cyndi's unit prices: [{ lineNo, unitPrice }] into a Map(lineNo -> price). Anything else is a 400. */
function parseUnitPrices(raw, lines) {
  const out = new Map();
  if (raw == null) return out;
  if (!Array.isArray(raw)) throw orderError(400, 'BAD_PRICE', 'Unit prices must be a list');
  const known = new Set(lines.map((l) => Number(l.line_no)));
  for (const e of raw) {
    const lineNo = typeof e?.lineNo === 'number' ? e.lineNo : Number.NaN;
    if (!Number.isInteger(lineNo) || !known.has(lineNo) || out.has(lineNo)) throw orderError(400, 'UNKNOWN_LINE', 'A unit price names a line that is not in the confirmed selection');
    const v = e.unitPrice;
    const price = typeof v === 'number' ? v : (typeof v === 'string' && v.trim() !== '' ? Number(v) : Number.NaN);
    if (!Number.isFinite(price) || price <= 0 || price > MAX_UNIT_PRICE) throw orderError(400, 'BAD_PRICE', `A unit price must be a number above 0 and at most ${MAX_UNIT_PRICE}`);
    out.set(lineNo, round2(price));
  }
  return out;
}
/** The batch of an order: [{ lineNo, qty }] (none = everything that is left) against the allocation. Throws the stable errors. */
function resolveBatch(allocation, lines, rawItems) {
  const left = new Map(allocation.map((a) => [a.lineNo, a.remaining]));
  let picked;
  if (rawItems == null) {
    picked = allocation.filter((a) => a.remaining > 0).map((a) => ({ lineNo: a.lineNo, qty: a.remaining }));
    if (!picked.length) throw orderError(409, 'NOTHING_TO_ORDER', 'Every piece of the confirmed Shortlist is already on an order');
  } else {
    if (!Array.isArray(rawItems) || rawItems.length > 500) throw orderError(400, 'BAD_QUANTITY', 'Choose the lines and quantities of this order');
    const seen = new Set();
    picked = [];
    for (const e of rawItems) {
      const lineNo = typeof e?.lineNo === 'number' ? e.lineNo : Number.NaN;
      if (!Number.isInteger(lineNo) || !left.has(lineNo) || seen.has(lineNo)) throw orderError(400, 'UNKNOWN_LINE', 'An order line is not part of the confirmed selection');
      seen.add(lineNo);
      const qty = typeof e.qty === 'number' ? e.qty : Number.NaN;
      if (!Number.isInteger(qty) || qty < 0 || qty > 1000000) throw orderError(400, 'BAD_QUANTITY', 'A quantity must be a whole number of pieces');
      if (qty === 0) continue; // an unticked line
      if (qty > left.get(lineNo)) throw orderError(409, 'OVER_ORDERED', 'An order cannot take more pieces than are left on that line', { lineNo, remaining: left.get(lineNo) });
      picked.push({ lineNo, qty });
    }
    if (!picked.length) {
      if (![...left.values()].some((v) => v > 0)) throw orderError(409, 'NOTHING_TO_ORDER', 'Every piece of the confirmed Shortlist is already on an order');
      throw orderError(400, 'BAD_QUANTITY', 'Choose at least one line with a quantity');
    }
  }
  const qtyOf = new Map(picked.map((e) => [e.lineNo, e.qty]));
  // The price tier stays that of the confirmed quantity of the line (l.qty), so every batch of a line has the same unit price.
  return lines.filter((l) => qtyOf.has(Number(l.line_no))).map((l) => ({ ...l, orderQty: qtyOf.get(Number(l.line_no)) }));
}
function buildOrderSnapshot(lines, overrides = new Map()) {
  const snapshot = [];
  for (const l of lines) {
    const qty = int(l.orderQty ?? l.qty, 0);
    const tier = tierPriceOf(l);
    const given = overrides.get(Number(l.line_no));
    const unitPrice = given ?? tier.unitPrice;
    if (qty < 1 || !(unitPrice > 0)) throw orderError(409, 'PRICE_MISSING', 'A product of this selection has no price yet; ask Cyndi');
    const colour = l.color_id ? arrayOf(parseJson(l.colors_json, [])).find((c) => c && String(c.id) === String(l.color_id)) : null;
    snapshot.push({
      lineNo: Number(l.line_no), name: String(l.name || 'Product'), sku: String(l.sku || l.product_id), size: String(l.size || ''), quantity: qty,
      color: String(colour?.name || l.color_id || ''), colorId: String(l.color_id || ''), productId: String(l.product_id),
      unitPrice, lineTotal: round2(qty * unitPrice), setupFee: 0, printFee: 0, decoration: '',
    });
  }
  return snapshot;
}
/**
 * One batch: the gates are checked again inside the INSERT ... WHERE and in a guard statement, so a reopen (or another order that took the
 * pieces) between the read and the write rolls everything back. The allocation guard sums, in SQL, what the new order takes per product,
 * colour and size against the confirmed quantity minus the other non-cancelled orders, so two orders placed at the same time cannot
 * over-allocate a line. First order: phase MOCKUP_APPROVED -> ORDER_CONFIRMED (audit row); later orders leave the phase alone.
 * The project is never completed here; completeProject does that by hand. `actor` is { kind: 'client_user' | 'cyndi_admin', id },
 * `buyer` the customer columns of the row, `audit` the audit action name, `items` the optional [{ lineNo, qty }] of the batch.
 */
const NEW_ORDER_ATTEMPTS = 5;
async function placeProjectOrder(db, { projectNo, clientId, actor, buyer, audit, unitPrices, items, activity, now: ts }) {
  const meta = CHANNELS.M1;
  const onBehalf = audit === ON_BEHALF_AUDIT_ACTION;
  for (let attempt = 1; ; attempt++) {
    const gate = await checkOrderGates(db, projectNo, clientId);
    const lines = await readOrderLines(db, projectNo, clientId);
    const allocation = await loadAllocation(db, projectNo);
    const chosen = resolveBatch(allocation, lines, items);
    const snapshot = buildOrderSnapshot(chosen, parseUnitPrices(unitPrices, lines));
    const total = round2(snapshot.reduce((sum, it) => sum + it.lineTotal, 0));
    const pieces = snapshot.reduce((sum, it) => sum + it.quantity, 0);
    const orderNo = await orderNoForProject(db, projectNo);
    const itemsJson = JSON.stringify(snapshot);
    // ?1 project, ?2 client, ?3 revision, ?4 hash, ?9 the items of the new order. The same text is the guard and the WHERE of the INSERT.
    const gates = `EXISTS (SELECT 1 FROM client_projects cp WHERE cp.project_no = ?1 AND cp.client_id = ?2 AND cp.phase IN ('MOCKUP_APPROVED', 'ORDER_CONFIRMED'))
      AND ${gate2ConditionSql('?1', '?3', '?4')}
      AND NOT EXISTS (SELECT 1 FROM selection_sheet_lines l WHERE l.project_no = ?1 AND NOT EXISTS (
        SELECT 1 FROM showcase_products p WHERE p.id = l.product_id AND p.client_id = ?2 AND COALESCE(p.hidden, 0) = 0))
      AND NOT EXISTS (SELECT 1 FROM (SELECT json_extract(n.value, '$.productId') AS pid, COALESCE(json_extract(n.value, '$.colorId'), '') AS cid,
          COALESCE(json_extract(n.value, '$.size'), '') AS sz, SUM(json_extract(n.value, '$.quantity')) AS q FROM json_each(?9) n GROUP BY 1, 2, 3) w
        WHERE w.q > COALESCE((SELECT SUM(l.qty) FROM selection_sheet_lines l WHERE l.project_no = ?1 AND l.product_id = w.pid
            AND COALESCE(l.color_id, '') = w.cid AND COALESCE(l.size, '') = w.sz), 0)
          - COALESCE((SELECT SUM(json_extract(oi.value, '$.quantity')) FROM orders o, json_each(CASE WHEN json_valid(o.items_json) THEN o.items_json ELSE '[]' END) oi
            WHERE o.project_no = ?1 AND o.order_no LIKE 'ORD-%' AND LOWER(COALESCE(o.status, '')) <> 'cancelled'
              AND json_extract(oi.value, '$.productId') = w.pid AND COALESCE(json_extract(oi.value, '$.colorId'), '') = w.cid
              AND COALESCE(json_extract(oi.value, '$.size'), '') = w.sz), 0))`;
    const noBinds = [null, null, null, null];
    const guardBinds = [projectNo, clientId, gate.revision, gate.contentHash, ...noBinds, itemsJson];
    const statements = [
      guardStmt(db, gates, guardBinds),
      rdxBind(db, `INSERT INTO orders
        (order_no,customer_id,customer_name,customer_email,items_json,item_count,total,status,created_at,status_updated_at,project_no,
         source_type,approval_status,fulfilment_status,order_channel,origin_type,client_id)
        SELECT ?5,?6,?7,?8,?9,?10,?11,'confirmed',?12,?12,?1,?13,'NOT_REQUIRED','READY_FOR_DISPATCH',?14,?15,?2 WHERE ${gates}`,
      [projectNo, clientId, gate.revision, gate.contentHash, orderNo, buyer.customerId, buyer.name, buyer.email, itemsJson, pieces, total, ts,
        meta.sourceType, 'M1', meta.origin]),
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
          batch: snapshot.map((it) => ({ lineNo: it.lineNo, qty: it.quantity })),
          ...(onBehalf ? { onBehalf: true, pricedLines: unitPrices ? unitPrices.length : 0 } : {}) },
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
        // Learn why: re-run the checks on fresh data; they throw the precise error (completed, nothing left, over ordered).
        try { await checkOrderGates(db, projectNo, clientId); } catch (g) { if (g?.code === 'PROJECT_COMPLETED') throw g; }
        resolveBatch(await loadAllocation(db, projectNo), lines, items);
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
  const phase = (await db.prepare('SELECT phase FROM client_projects WHERE project_no = ?1 AND client_id = ?2').bind(projectNo, clientId).first())?.phase;
  if (!phase) throw orderError(404, 'NOT_FOUND', 'Project not found');
  if (phase === 'COMPLETED') throw orderError(409, 'ALREADY_COMPLETED', 'This project is already completed', { phase });
  const open = "EXISTS (SELECT 1 FROM orders WHERE project_no = ?1 AND order_no LIKE 'ORD-%' AND LOWER(COALESCE(status, '')) <> 'cancelled')";
  if (phase !== 'ORDER_CONFIRMED') throw orderError(409, 'WRONG_PHASE', 'Only a project with a purchase order can be marked as completed', { phase });
  const hasOrder = await db.prepare(`SELECT ${open} AS ok`).bind(projectNo).first();
  if (!Number(hasOrder?.ok)) throw orderError(409, 'NO_ORDERS', 'Place at least one purchase order before completing the project');
  try {
    await db.batch([
      guardStmt(db, `${open} AND EXISTS (SELECT 1 FROM client_projects WHERE project_no = ?1 AND client_id = ?2 AND phase = 'ORDER_CONFIRMED')`, [projectNo, clientId]),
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
      const again = (await db.prepare('SELECT phase FROM client_projects WHERE project_no = ?1').bind(projectNo).first())?.phase;
      if (again === 'COMPLETED') throw orderError(409, 'ALREADY_COMPLETED', 'This project is already completed', { phase: again });
      throw orderError(409, 'STALE_VERSION', 'The project changed meanwhile; reload and try again');
    }
    throw e;
  }
  const message = `Project marked as completed${activity.audience === 'admin' ? ' by Cyndi' : ''}`;
  await logActivity(db, projectNo, activity.by, 'project_completed', message, activity.audience);
  return { ok: true, message: 'Project marked as completed' };
}
/** "Confirm Purchase Order" (step 6) by the client, until the quote step (S4a) exists. Request items, prices and channel are never read. */
async function confirmProjectOrder(db, user, { projectNo, scope, row, now: ts, items }) {
  if (!scope || scope.clientId == null) throw orderError(403, 'CLIENT_SCOPE_REQUIRED', 'A company membership is required to confirm an order');
  if (!scope.caps?.has('order.confirm')) throw orderError(403, 'NO_CAPABILITY', 'You do not have permission to do this');
  const clientId = Number(scope.clientId);
  if (Number(row.client_id) !== clientId) throw orderError(404, 'NOT_FOUND', 'Project not found');
  return placeProjectOrder(db, {
    projectNo, clientId, now: ts, audit: 'order.confirm', unitPrices: null, items: items == null ? null : items,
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
  const row = await db.prepare('SELECT project_no, client_id, user_id, title FROM client_projects WHERE project_no = ?1').bind(String(projectNo || '')).first();
  if (!row) throw orderError(404, 'NOT_FOUND', 'Project not found');
  if (row.client_id == null) throw orderError(409, 'PROJECT_NO_CLIENT', 'This project is not assigned to a company yet');
  return row;
}
/**
 * Cyndi's "Create order for client": the same order, phase and side effects as the client's confirm, made on the client's behalf and
 * marked by an audit row (action order.create_on_behalf, actor = the admin id, at = the time). Same Gate 1, Gate 2 and phase; the lines come
 * only from the confirmed selection sheet. `unitPrices` ([{ lineNo, unitPrice }], optional) are the unit prices Cyndi enters; a line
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
/** What the admin dialog shows: whether the order can be created now (the same checks) and the lines with the tier price as a suggestion. */
export async function adminPreviewClientOrder(db, projectNo) {
  await ensureDashboardSchema(db);
  const row = await adminOrderProject(db, projectNo);
  const clientId = Number(row.client_id);
  try {
    await checkOrderGates(db, row.project_no, clientId);
    const lines = await readOrderLines(db, row.project_no, clientId);
    const allocation = new Map((await loadAllocation(db, row.project_no)).map((x) => [x.lineNo, x]));
    if (![...allocation.values()].some((x) => x.remaining > 0)) throw orderError(409, 'NOTHING_TO_ORDER', 'Every piece of the confirmed Shortlist is already on an order');
    return {
      ready: true, projectNo: row.project_no,
      lines: lines.map((l) => {
        const colour = l.color_id ? arrayOf(parseJson(l.colors_json, [])).find((c) => c && String(c.id) === String(l.color_id)) : null;
        const tier = tierPriceOf(l).unitPrice;
        return { lineNo: Number(l.line_no), name: String(l.name || 'Product'), sku: String(l.sku || ''), color: String(colour?.name || l.color_id || ''),
          size: String(l.size || ''), qty: int(l.qty, 0), tierUnitPrice: tier > 0 ? tier : null,
          confirmed: int(l.qty, 0), ordered: allocation.get(Number(l.line_no))?.ordered ?? 0, remaining: allocation.get(Number(l.line_no))?.remaining ?? 0 };
      }),
    };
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
    ORDER BY p.updated_at DESC, p.created_at DESC`).all();
  const rows = res.results || [];
  const orderRes = await db.prepare(
    'SELECT * FROM orders WHERE project_no IS NOT NULL ORDER BY created_at DESC LIMIT 200'
  ).all();
  const ordersByProject = new Map();
  const behalf = await onBehalfMarkers(db);
  for (const o of orderRes.results || []) {
    if (!ordersByProject.has(o.project_no)) ordersByProject.set(o.project_no, []);
    const channel = normalizeChannel(o.order_channel, o.source_type === 'REWARDS_STORE' ? 'M2' : 'M1');
    ordersByProject.get(o.project_no).push({
      id: o.order_no, total: Number(o.total || 0), status: o.status || 'confirmed',
      created: day(o.created_at), items: shapeOrderItems(o.items_json),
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
    title: text(data?.title, 160) || 'New SWAG Project',
    brief: text(data?.brief, 600),
    deliveryCity: text(data?.deliveryCity ?? data?.delivery_city, 120),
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
  const title = text(data?.title, 160);
  const brief = text(data?.brief, 600);
  const deliveryCity = text(data?.deliveryCity ?? data?.delivery_city, 120);
  if (!title && !brief && !deliveryCity) return { ok: true };
  const sets = [], binds = [];
  if (title) { sets.push('title=?'); binds.push(title); }
  if (brief) { sets.push('brief=?'); binds.push(brief); }
  if (deliveryCity) { sets.push('delivery_city=?'); binds.push(deliveryCity); }
  sets.push('updated_at=?'); binds.push(now());
  binds.push(projectNo);
  const res = await db.prepare(`UPDATE client_projects SET ${sets.join(',')} WHERE project_no=?`).bind(...binds).run();
  if (!res?.success && !res?.changes) throw Object.assign(new Error('Project not found'), { status: 404 });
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

/** Cyndi adds setup / per-piece decoration fees to an existing project order. */
export async function adminUpdateOrderPricing(db, orderNo, lines, adminName) {
  await ensureDashboardSchema(db);
  const row = await db.prepare('SELECT * FROM orders WHERE order_no = ?1').bind(orderNo).first();
  if (!row) throw Object.assign(new Error('Order not found'), { status: 404 });
  // Only project purchase orders (ORD-) can be repriced; SHOWCASE-/SW-/RDM- numbers belong to other flows.
  if (!/^ORD-/.test(String(row.order_no || ''))) {
    throw Object.assign(new Error('Only project purchase orders (ORD-) can be repriced'), { status: 403 });
  }
  if (['M3', 'M4'].includes(normalizeChannel(row.order_channel))) {
    throw Object.assign(new Error('Personal redemption prices are fixed; only company orders can be repriced'), { status: 403 });
  }
  const items = shapeOrderItems(row.items_json);
  const updates = Array.isArray(lines) ? lines : [];
  for (const update of updates) {
    const i = int(update?.index, -1);
    if (i < 0 || i >= items.length || !items[i]) continue;
    const setup = Math.max(0, Number(update?.setupFee) || 0);
    const print = Math.max(0, Number(update?.printFee) || 0);
    const unitPrice = Number(items[i][5]) || 0;
    const qty = Math.max(1, int(items[i][3], 1));
    items[i] = [
      items[i][0], items[i][1], items[i][2], qty, String(items[i][4] || ''),
      unitPrice, round2(qty * unitPrice + setup + qty * print),
      round2(setup), round2(print), String(text(update?.decoration || items[i][9], 40)),
    ];
  }
  const total = orderTotal(items);
  await db.prepare('UPDATE orders SET items_json=?1, total=?2, status_updated_at=?3 WHERE order_no=?4').bind(
    JSON.stringify(items.map((it) => ({
      name: it[0], sku: it[1], size: it[2], quantity: it[3], color: it[4],
      unitPrice: it[5], lineTotal: it[6], setupFee: it[7], printFee: it[8], decoration: it[9],
    }))), total, now(), orderNo
  ).run();
  if (row.project_no) {
    await logActivity(db, row.project_no, adminName, 'order_priced',
      `Cyndi priced ${orderNo} · $${total.toFixed(2)}`, 'admin');
  }
  return { ok: true, orderNo, total };
}

export async function adminDeleteProject(db, projectNo, adminName) {
  await ensureDashboardSchema(db);
  // Delete only when no order references the project; the check and the delete are one statement.
  const res = await db.prepare(
    'DELETE FROM client_projects WHERE project_no = ?1 AND NOT EXISTS (SELECT 1 FROM orders WHERE project_no = ?1)'
  ).bind(projectNo).run();
  if (!Number(res?.meta?.changes || 0)) {
    const still = await db.prepare('SELECT project_no FROM client_projects WHERE project_no = ?1').bind(projectNo).first();
    if (still) throw Object.assign(new Error('Project has orders and cannot be deleted'), { status: 409 });
    return { ok: true };
  }
  await logActivity(db, projectNo, adminName, 'project_deleted', 'Project deleted by Cyndi Global', 'admin');
  await db.prepare('DELETE FROM client_project_activity WHERE project_no = ?1').bind(projectNo).run();
  return { ok: true };
}

export { orderNoForProject };
