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
import { legacyAddToDraft, removeLine, syncLegacyStage } from './selection.js';
import { ensureSelectionSchema } from './selection-schema.js';
import { schemaPresent } from './schema-probe.js';
import { clientIdOfMember, hasPrice, hasStock, loadClientCatalog, priceOnly, tagClient } from './client-scope.js';
import {
  CHANNELS, ensureOrderChannelSchema, normalizeChannel, channelLabel, orderKind,
} from './order-channels.js';

// Per-binding cache: previews and tests use several D1 bindings in one isolate.
const schemaDone = new WeakSet();
/** A finished, archived or cancelled project belongs under Past Projects. */
function projectIsClosed(r) {
  return r.status === 'completed' || r.status === 'archived' || r.status === 'cancelled'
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

// First visit only: if BOTH tables are empty for this customer, seed the demo program into D1.
// If the account already has real orders we never inject fake ones.
async function seedIfEmpty(db, user) {
  const id = uid(user);
  const projects = await db.prepare(
    'SELECT project_no FROM client_projects WHERE user_id = ?1 LIMIT 1'
  ).bind(id).first();
  const orders = await db.prepare(
    'SELECT order_no FROM orders WHERE customer_id = ?1 LIMIT 1'
  ).bind(Number(id)).first();
  if (projects || orders) return;

  const ts = now();
  const seeds = [
    ['PRJ-26-001', 'Q4 Onboarding Kit', 1, 'active',
      [['Heavyweight Hoodie', 'CW-HOOD-01', 38], ['Embroidered Cap', 'KP-CAP-02', 14], ['Insulated Bottle', 'BT-BTL-08', 22]],
      ['Left chest embroidery · Hoodie', 'Centre print · Tote']],
    ['PRJ-26-002', 'Global Sales Summit 2027', 2, 'active',
      [['Recycled Tote Bag', 'BG-TP-12', 18]],
      ['Front logo · Tote', 'Sleeve print · Tote']],
    ['PRJ-26-003', 'APAC Employee Care Package', 3, 'active',
      [['Insulated Bottle', 'BT-BTL-08', 22]],
      ['Laser engraving · Bottle']],
    ['PRJ-26-004', 'Brand Refresh Merch Drop', 3, 'completed',
      [['Organic Cotton Tee', 'CW-TEE-04', 26], ['Recycled Tote Bag', 'BG-TP-12', 18]],
      ['Front print · Tee']],
    ['PRJ-26-005', 'EMEA Client Gifts', 3, 'completed',
      [['Insulated Bottle', 'BT-BTL-08', 22]],
      ['Deboss · Bottle']],
  ];
  for (const [no, title, stage, status, shortlist, mockups] of seeds) {
    await db.prepare(`INSERT OR IGNORE INTO client_projects
      (project_no,user_id,title,created_by,created_at,stage,status,shortlist_json,mockups_json,updated_at)
      VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)`).bind(
      no, id, title, uname(user), ts, stage, status,
      JSON.stringify(shortlist), JSON.stringify(mockups), ts
    ).run();
  }
  const realOrders = [
    ['ORD-26-004-01', 'PRJ-26-004', '2026-10-18',
      [['Organic Cotton Tee', 'CW-TEE-04', 'M', 600], ['Recycled Tote Bag', 'BG-TP-12', 'OS', 320]]],
    ['ORD-26-005-01', 'PRJ-26-005', '2026-09-02',
      [['Insulated Bottle', 'BT-BTL-08', 'OS', 280]]],
  ];
  for (const [no, project, createdAt, items] of realOrders) {
    const stamp = `${createdAt}T09:00:00.000Z`;
    await db.prepare(`INSERT OR IGNORE INTO orders
      (order_no,customer_id,customer_name,customer_email,items_json,item_count,total,status,created_at,status_updated_at,project_no)
      VALUES (?1,?2,?3,?4,?5,?6,0,'confirmed',?7,?7,?8)`).bind(
      no, Number(id), uname(user), user.email,
      JSON.stringify(items.map((it) => ({ name: it[0], sku: it[1], size: it[2], quantity: it[3] }))),
      units(items), stamp, project
    ).run();
  }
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
  createProject: 'project.create',
  addShortlist: 'selection.edit',
  removeShortlist: 'selection.edit',
  confirmShortlist: 'selection.confirm',
  uploadMockup: 'asset.upload',
  confirmMockup: 'mockup.approve',
  returnMockup: 'mockup.approve',
  removeMockup: 'mockup.approve',
  confirmOrder: 'order.confirm',
});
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
  // Client tier: the capability for this action, checked here as well as at the endpoint (default deny).
  if (scope) {
    const need = DASHBOARD_ACTION_CAPS[action];
    if (!need) throw Object.assign(new Error('Unknown action'), { status: 400 });
    if (!scope.caps.has(need)) throw Object.assign(new Error('You do not have permission to do this'), { status: 403, code: 'NO_CAPABILITY' });
  }
  // Clients can start a project themselves; it starts empty and the first step
  // is picking products from the project's Showcase (Cyndi publishes it).
  if (action === 'createProject') {
    const title = text(body?.title, 160) || 'New SWAG Project';
    const brief = text(body?.brief, 600);
    const deliveryCity = text(body?.deliveryCity ?? body?.delivery_city, 120);
    const no = await nextProjectNo(db);
    const at = now();
    await db.prepare(`INSERT INTO client_projects
      (project_no,user_id,title,created_by,created_at,stage,status,shortlist_json,mockups_json,brief,delivery_city,updated_at${scope ? ',client_id' : ''})
      VALUES (?1,?2,?3,?4,?5,1,'active','[]','[]',?6,?7,?8${scope ? ',?9' : ''})`).bind(
      no, uid(user), title, uname(user), at, brief, deliveryCity, at, ...(scope ? [Number(scope.clientId)] : [])
    ).run();
    await logActivity(db, no, uname(user), 'project_created', `Client created project ${title}`, 'client');
    return { ok: true, projectNo: no, message: `${no} created · pick products from your showcase` };
  }

  const projectNo = text(body?.projectNo, 40);
  const row = await getProject(db, user, projectNo, scope);
  const ts = now();

  const save = (patch) => {
    const shortlist = patch.shortlist !== undefined ? patch.shortlist : parseJson(row.shortlist_json, []);
    const mockups = patch.mockups !== undefined ? patch.mockups : parseJson(row.mockups_json, []);
    return db.prepare(`UPDATE client_projects SET stage=?1,status=?2,shortlist_json=?3,mockups_json=?4,updated_at=?5
      WHERE project_no=?6 AND ${scope ? 'client_id' : 'user_id'}=?7`).bind(
      patch.stage ?? int(row.stage, 1), patch.status ?? row.status,
      JSON.stringify(shortlist), JSON.stringify(mockups), ts, projectNo, scope ? Number(scope.clientId) : uid(user)
    ).run();
  };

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
    case 'removeMockup': {
      const list = arrayOf(parseJson(row.mockups_json, []));
      const i = int(body?.index, -1);
      if (i < 0 || i >= list.length) throw Object.assign(new Error('Invalid index'), { status: 400 });
      const reason = text(body?.reason, 200) || 'no reason given';
      const removed = list[i];
      const label = typeof removed === 'string' ? removed : (removed?.label || 'Design mockup');
      list.splice(i, 1);
      await save({ mockups: list });
      await logActivity(db, projectNo, uname(user), 'mockup_rejected', `Client rejected "${label}" · ${reason}`, 'client');
      return { ok: true, message: `Design removed · reason: ${reason}` };
    }
    case 'uploadMockup': {
      const list = arrayOf(parseJson(row.mockups_json, []));
      const fileName = text(body?.fileName, 120);
      const imageUrl = text(body?.imageUrl, 500);
      // Only URLs handed out by /api/portal/mockup-upload are stored; anything else (javascript:, foreign hosts) is refused.
      if (imageUrl && !/^\/api\/media\?(?:key|id)=/.test(imageUrl)) {
        throw Object.assign(new Error('Invalid image URL'), { status: 400 });
      }
      if (!imageUrl && !fileName) throw Object.assign(new Error('Choose a file first'), { status: 400 });
      list.push({ label: fileName || 'Client design', image: imageUrl, by: uname(user), role: 'client' });
      await save({ mockups: list });
      await logActivity(db, projectNo, uname(user), 'mockup_uploaded', `Client uploaded ${fileName || 'a design'} for review`, 'client');
      return { ok: true, message: 'Design uploaded for Cyndi to review' };
    }
    case 'returnMockup': {
      const reason = text(body?.reason, 600);
      if (!reason) throw Object.assign(new Error('Add a note for Cyndi'), { status: 400 });
      await save({ stage: 2 });
      await logActivity(db, projectNo, uname(user), 'mockup_returned', `Client returned mockups · ${reason}`, 'client');
      return { ok: true, message: 'Mockups returned to Cyndi with your notes' };
    }
    case 'confirmMockup': {
      const list = arrayOf(parseJson(row.mockups_json, []));
      if (!list.length) throw Object.assign(new Error('Cyndi has not uploaded any mockups yet'), { status: 409 });
      await save({ stage: 3 });
      await logActivity(db, projectNo, uname(user), 'mockup_confirmed', 'Client approved the mockup · ready for order', 'client');
      return { ok: true, message: 'Mockup confirmed · choose colors, sizes and quantities' };
    }
    case 'confirmOrder': {
      if (int(row.stage, 1) < 3) throw Object.assign(new Error('Mockup is not confirmed yet'), { status: 409 });
      const selections = Array.isArray(body?.items) ? body.items : [];
      if (!selections.length) throw Object.assign(new Error('No items to order'), { status: 400 });
      const shortlist = arrayOf(parseJson(row.shortlist_json, []));
      const catalogue = await showcaseForDashboard(db, uid(user), scope);
      const items = selections.map((sel, i) => {
        // A line can duplicate a shortlist product (different colour/size), so
        // the client sends productIndex explicitly. Legacy clients fall back to
        // the old one-line-per-shortlist-item mapping.
        const requested = sel?.productIndex !== undefined ? int(sel.productIndex, -1) : i;
        const index = requested >= 0 && requested < shortlist.length ? requested : i;
        const src = shortlist[index] || ['Product', 'ITEM', 0];
        const sku = String(src[1] || 'ITEM');
        const qty = Math.max(1, int(sel?.qty, 1));
        const color = String(text(sel?.color, 40));
        const size = String(text(sel?.size, 20) || 'OS');
        const priced = priceLine(catalogue, sku, qty);
        return [String(src[0] || 'Product'), sku, size, qty, color,
          priced.unitPrice, priced.lineTotal, priced.setupFee, priced.printFee, priced.decoration];
      });
      const orderNo = await orderNoForProject(db, projectNo);
      const channel = normalizeChannel(body?.channel, 'M1');
      if (!['M1', 'M2'].includes(channel)) {
        throw Object.assign(new Error('Only M1/M2 orders can be created from a project'), { status: 400 });
      }
      const meta = CHANNELS[channel];
      const snapshot = items.map((it) => ({
        name: it[0], sku: it[1], size: it[2], quantity: it[3], color: it[4],
        unitPrice: it[5], lineTotal: it[6], setupFee: it[7], printFee: it[8], decoration: it[9],
      }));
      await db.prepare(`INSERT INTO orders
        (order_no,customer_id,customer_name,customer_email,items_json,item_count,total,status,created_at,status_updated_at,project_no,
         source_type,approval_status,fulfilment_status,order_channel,origin_type${scope ? ',client_id' : ''})
        VALUES (?1,?2,?3,?4,?5,?6,?7,'confirmed',?8,?8,?9,?10,'NOT_REQUIRED','READY_FOR_DISPATCH',?11,?12${scope ? ',?13' : ''})`).bind(
        orderNo, Number(uid(user)), uname(user), user.email,
        JSON.stringify(snapshot), units(items), orderTotal(items), ts, projectNo,
        meta.sourceType, channel, meta.origin, ...(scope ? [Number(scope.clientId)] : [])
      ).run();
      await save({ status: 'completed' });
      await logActivity(db, projectNo, uname(user), 'order_created',
        `${orderNo} created · $${orderTotal(items).toFixed(2)} · ${units(items)} pcs`, 'client');
      return { ok: true, orderNo, total: orderTotal(items), message: `${orderNo} created · $${orderTotal(items).toFixed(2)} · ${units(items)} pcs` };
    }
    default:
      throw Object.assign(new Error('Unknown action'), { status: 400 });
  }
}

// ---------------------------------------------------------------------------
// Admin-side project management. These write the SAME client_projects rows the
// customer dashboard reads, so anything published here appears in the client's
// portal immediately (with an activity entry as the "latest action").
// ---------------------------------------------------------------------------

function nextProjectNo(db) {
  return (async () => {
    const rows = await db.prepare("SELECT project_no FROM client_projects WHERE project_no LIKE 'PRJ-%'").all();
    let max = 0;
    for (const r of rows.results || []) {
      const n = int(String(r.project_no || '').split('-').pop(), 0);
      if (n > max) max = n;
    }
    return `PRJ-26-${String(max + 1).padStart(3, '0')}`;
  })();
}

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
  for (const o of orderRes.results || []) {
    if (!ordersByProject.has(o.project_no)) ordersByProject.set(o.project_no, []);
    const channel = normalizeChannel(o.order_channel, o.source_type === 'REWARDS_STORE' ? 'M2' : 'M1');
    ordersByProject.get(o.project_no).push({
      id: o.order_no, total: Number(o.total || 0), status: o.status || 'confirmed',
      created: day(o.created_at), items: shapeOrderItems(o.items_json),
      channel, channelLabel: channelLabel(channel),
      approvalStatus: o.approval_status || 'NOT_REQUIRED',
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

export async function adminCreateProject(db, customer, data, adminName) {
  await ensureDashboardSchema(db);
  const title = text(data?.title, 160) || 'New SWAG Project';
  const brief = text(data?.brief, 600);
  const deliveryCity = text(data?.deliveryCity ?? data?.delivery_city, 120);
  const projectNo = await nextProjectNo(db);
  const ts = now();
  await db.prepare(`INSERT INTO client_projects
    (project_no,user_id,title,created_by,created_at,stage,status,shortlist_json,mockups_json,brief,delivery_city,updated_at)
    VALUES (?1,?2,?3,?4,?5,1,'active','[]','[]',?6,?7,?8)`).bind(
    projectNo, String(customer.id), title, adminName, ts, brief, deliveryCity, ts
  ).run();
  // The project belongs to the company of the account it is created for (membership row); without one it
  // stays unassigned and no client sees it until Cyndi assigns it.
  await tagClient(db, 'client_projects', projectNo, await clientIdOfMember(db, customer.id));
  await logActivity(db, projectNo, adminName, 'project_created', `Project created for ${customer.email || 'customer'}`, 'admin');
  return { ok: true, projectNo };
}

/** Admin uploads design mockups (label + optional image URL) for the client to review. */
export async function adminPublishMockups(db, projectNo, mockups, adminName, confirm = false) {
  await ensureDashboardSchema(db);
  const list = (Array.isArray(mockups) ? mockups : []).slice(0, 100).map((m) => {
    if (typeof m === 'string') return text(m, 300);
    return {
      label: text(m?.label, 200) || 'Design mockup',
      sku: text(m?.sku, 60),
      image: text(m?.image, 500),
      kind: text(m?.kind, 20),
      pdfUrl: text(m?.pdfUrl, 500),
      by: adminName,
      role: 'admin',
    };
  });
  const current = await db.prepare('SELECT stage, status, shortlist_json, brief FROM client_projects WHERE project_no = ?1').bind(projectNo).first();
  if (!current) throw Object.assign(new Error('Project not found'), { status: 404 });
  const ts = now();
  await db.prepare(`UPDATE client_projects SET mockups_json=?1, stage=?2, updated_at=?3 WHERE project_no=?4`).bind(
    JSON.stringify(list), confirm ? 3 : int(current.stage, 1), ts, projectNo
  ).run();
  await logActivity(db, projectNo, adminName, confirm ? 'mockup_confirmed' : 'mockups_published',
    confirm ? 'Cyndi confirmed the mockups — ready for order' : `Cyndi uploaded ${list.length} design mockup${list.length === 1 ? '' : 's'} for review`, 'admin');
  return { ok: true, count: list.length };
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

/** Admin creates a production order for a project from its shortlist. */
export async function adminCreateOrder(db, projectNo, items, adminName, channelInput) {
  await ensureDashboardSchema(db);
  const row = await db.prepare('SELECT * FROM client_projects WHERE project_no = ?1').bind(projectNo).first();
  if (!row) throw Object.assign(new Error('Project not found'), { status: 404 });
  const channel = normalizeChannel(channelInput, 'M1');
  if (!['M1', 'M2'].includes(channel)) {
    throw Object.assign(new Error('Only M1/M2 orders can be created from a project'), { status: 400 });
  }
  const meta = CHANNELS[channel];
  const selections = Array.isArray(items) ? items : [];
  if (!selections.length) throw Object.assign(new Error('No items to order'), { status: 400 });
  const shortlist = arrayOf(parseJson(row.shortlist_json, []));
  const catalogue = await showcaseForDashboard(db, row.user_id);
  const mapped = selections.map((sel, i) => {
    const requested = sel?.productIndex !== undefined ? int(sel.productIndex, -1) : i;
    const index = requested >= 0 && requested < shortlist.length ? requested : i;
    const src = shortlist[index] || ['Product', 'ITEM', 0];
    const sku = String(src[1] || 'ITEM');
    const qty = Math.max(1, int(sel?.qty, 1));
    const priced = priceLine(catalogue, sku, qty, sel?.setupFee, sel?.printFee, sel?.decoration);
    return [
      String(src[0] || 'Product'), sku, String(text(sel?.size, 20) || 'OS'), qty,
      String(text(sel?.color, 40)), priced.unitPrice, priced.lineTotal,
      priced.setupFee, priced.printFee, priced.decoration,
    ];
  });
  const orderNo = await orderNoForProject(db, projectNo);
  const snapshot = mapped.map((it) => ({
    name: it[0], sku: it[1], size: it[2], quantity: it[3], color: it[4],
    unitPrice: it[5], lineTotal: it[6], setupFee: it[7], printFee: it[8], decoration: it[9],
  }));
  const ts = now();
  const customerId = Number(uid({ id: row.user_id })) || 0;
  await db.prepare(`INSERT INTO orders
    (order_no,customer_id,customer_name,customer_email,items_json,item_count,total,status,created_at,status_updated_at,project_no,
     source_type,approval_status,fulfilment_status,order_channel,origin_type)
    VALUES (?1,?2,?3,?4,?5,?6,?7,'confirmed',?8,?8,?9,?10,'NOT_REQUIRED','READY_FOR_DISPATCH',?11,?12)`).bind(
    orderNo, customerId, row.creator || 'Cyndi Global', '',
    JSON.stringify(snapshot), units(mapped), orderTotal(mapped), ts, projectNo,
    meta.sourceType, channel, meta.origin
  ).run();
  await db.prepare("UPDATE client_projects SET stage=3, status='completed', updated_at=?1 WHERE project_no=?2").bind(ts, projectNo).run();
  await tagClient(db, 'orders', orderNo, row.client_id ?? null);
  await logActivity(db, projectNo, adminName, 'order_created',
    `Cyndi created order ${orderNo} · $${orderTotal(mapped).toFixed(2)} · ${units(mapped)} pcs`, 'admin');
  return { ok: true, orderNo, total: orderTotal(mapped), units: units(mapped) };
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
