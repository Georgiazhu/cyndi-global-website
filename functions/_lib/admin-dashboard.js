// The "Needs Cyndi" Dashboard: ten standard cards and an invoice card for imported orders.
//
//   getAdminDashboard(db, { now?, countOnly? }) -> { counts, cards[10], waiting, truncated, unavailable }
//
// Totals come from the per-project needs of admin-project-steps.js (the same facts as the Projects list, so the Dashboard, the stepper and
// the list cannot disagree). The preview rows (at most 5 per card) come from SIX item statements, one db.batch after the loader's eight:
// 1 product requests, 2 mockups todo + returned (window function, top 5 per status), 3 client comments, 4 prices to set + questioned,
// 5 orders to ship, 6 tracking to update. The counts of statements do not depend on the number of projects. countOnly runs the loader only.
// Every project query uses OPEN_PROJECT_SQL and client_id IS NOT NULL: closed, completed and client-less projects are in no card.
import { GENERIC_NEEDS, OPEN_PROJECT_SQL } from './admin-project-steps.js';
import { loadAdminOverview, runStatements, SHIP_COND, TRACK_COND, TRACKING_STALE_DAYS } from './admin-project-overview.js';

export const ROWS_PER_CARD = 5;
const OPEN = `${OPEN_PROJECT_SQL} AND p.client_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM offline_orders oi WHERE oi.project_no = p.project_no AND oi.client_id = p.client_id)`;
const EXCERPT = 120;

export const CARDS = Object.freeze([
  { key: 'product_requests', title: 'Product requests', hint: 'Products clients asked you to add to a project Showcase.', href: '/admin/product-requests.html', needs: ['product_requests'] },
  { key: 'showcase_missing', title: 'Projects waiting for a Showcase list', hint: 'The client sees "Cyndi is preparing your showcase".', needs: ['showcase_missing'] },
  { key: 'mockups_todo', title: 'Shortlists submitted, mockups to prepare', hint: 'Products of a submitted Shortlist that have no design yet.', needs: ['mockups_todo'] },
  { key: 'mockups_returned', title: 'Mockups returned, changes requested', hint: 'The client asked for changes.', needs: ['mockups_returned'] },
  { key: 'client_comments', title: 'New client comments', hint: 'The newest comment on a mockup is from the client.', needs: ['client_comments'] },
  { key: 'orders_to_price', title: 'Orders to price', hint: 'Purchase orders that have an estimate only.', needs: ['orders_to_price'] },
  { key: 'price_questioned', title: 'Questioned prices', hint: 'The client did not accept the final price.', needs: ['price_questioned'] },
  { key: 'orders_to_ship', title: 'Orders to ship', hint: 'Production under way without a shipment, or price settled and production to start.', needs: ['orders_to_ship'] },
  { key: 'tracking_gap', title: 'Tracking to update', hint: `Shipped without a tracking number, or no update for ${TRACKING_STALE_DAYS} days.`, needs: ['tracking_gap'] },
  { key: 'other_cyndi', title: 'Other Cyndi work', hint: 'Projects where Cyndi is next but no card above applies.', needs: GENERIC_NEEDS },
]);
const INVOICES = { key: 'invoice_pending', title: 'Orders awaiting invoices', hint: 'Orders placed offline that still need an invoice.',
  href: '/admin/projects.html?step=invoice', needs: ['invoice_pending'] };
const CARD_OF_NEED = new Map([...CARDS, INVOICES].flatMap((c) => c.needs.map((k) => [k, c.key])));
const NEED_STEP_OF_CARD = Object.freeze({ product_requests: 'showcase', showcase_missing: 'showcase', mockups_todo: 'mockups', mockups_returned: 'mockups', client_comments: 'mockups',
  orders_to_price: 'order', price_questioned: 'order', orders_to_ship: 'order', tracking_gap: 'order' });

const cut = (v) => String(v == null ? '' : v).slice(0, EXCERPT);

/** The six item statements as [name, sql, binds]. Exported for the tests. */
export function itemStatements(now = new Date()) {
  const cutoff = new Date(now.getTime() - TRACKING_STALE_DAYS * 86400000).toISOString();
  const ordersFrom = `FROM orders o JOIN client_projects p ON p.project_no = o.project_no JOIN clients cl ON cl.id = p.client_id
    WHERE o.order_no LIKE 'ORD-%' AND LOWER(COALESCE(o.status, '')) NOT IN ('cancelled', 'delivered') AND ${OPEN}`;
  const mockAt = "CASE WHEN m.status = 'returned' THEN m.decided_at ELSE m.updated_at END";
  return [
    ['requests', `SELECT r.id, r.project_no, r.client_id, r.product_id, r.product_name, r.requester, r.note, r.status, r.created_at,
        p.title AS project_title, cl.name AS client_name, sp.sku AS sku
      FROM project_product_requests r JOIN client_projects p ON p.project_no = r.project_no LEFT JOIN clients cl ON cl.id = p.client_id
      LEFT JOIN showcase_products sp ON sp.id = r.product_id AND sp.client_id = r.client_id
      WHERE r.status = 'pending' AND ${OPEN} ORDER BY r.id DESC LIMIT ${ROWS_PER_CARD}`, []],
    ['mockups', `SELECT * FROM (SELECT m.id, m.project_no, m.status, p.title AS project_title, cl.name AS client_name, sp.name AS product_name,
        SUBSTR(m.decision_note, 1, ${EXCERPT}) AS note, ${mockAt} AS at,
        ROW_NUMBER() OVER (PARTITION BY m.status ORDER BY ${mockAt} ASC, m.id ASC) AS rn
      FROM mockups m JOIN client_projects p ON p.project_no = m.project_no JOIN clients cl ON cl.id = p.client_id
      JOIN selection_sheets s ON s.project_no = m.project_no AND s.status = 'confirmed'
      LEFT JOIN showcase_products sp ON sp.id = m.product_id AND sp.client_id = m.client_id
      WHERE m.status IN ('todo', 'returned') AND ${OPEN}) WHERE rn <= ${ROWS_PER_CARD} ORDER BY status, rn`, []],
    ['comments', `SELECT m.id, m.project_no, p.title AS project_title, cl.name AS client_name, sp.name AS product_name, SUBSTR(c.body, 1, ${EXCERPT}) AS body, c.created_at AS at
      FROM mockups m JOIN client_projects p ON p.project_no = m.project_no JOIN clients cl ON cl.id = p.client_id
      JOIN mockup_comments c ON c.id = (SELECT MAX(id) FROM mockup_comments WHERE mockup_id = m.id) AND c.author_kind = 'client_user' AND c.kind = 'comment'
      LEFT JOIN showcase_products sp ON sp.id = m.product_id AND sp.client_id = m.client_id
      WHERE m.status <> 'void' AND ${OPEN} ORDER BY c.created_at ASC, m.id ASC LIMIT ${ROWS_PER_CARD}`, []],
    ['prices', `SELECT * FROM (SELECT o.order_no, o.project_no, p.title AS project_title, cl.name AS client_name, o.price_state, o.total,
        SUBSTR((SELECT q.reason FROM order_price_offers q WHERE q.order_no = o.order_no AND q.status = 'questioned' ORDER BY q.version DESC LIMIT 1), 1, ${EXCERPT}) AS reason,
        o.status_updated_at AS at,
        ROW_NUMBER() OVER (PARTITION BY o.price_state ORDER BY o.status_updated_at ASC, o.order_no ASC) AS rn
      ${ordersFrom} AND o.price_state IN ('estimate', 'questioned')) WHERE rn <= ${ROWS_PER_CARD} ORDER BY price_state, rn`, []],
    ['ship', `SELECT o.order_no, o.project_no, p.title AS project_title, cl.name AS client_name, LOWER(o.status) AS status, o.status_updated_at AS at
      ${ordersFrom} AND (${SHIP_COND} OR (LOWER(o.status) IN ('confirmed', 'pending') AND o.price_state IN ('accepted', 'fixed')))
      ORDER BY o.status_updated_at ASC, o.order_no ASC LIMIT ${ROWS_PER_CARD}`, []],
    ['tracking', `SELECT o.order_no, o.project_no, p.title AS project_title, cl.name AS client_name, LOWER(o.status) AS status,
        (SELECT s.tracking_no FROM shipments s WHERE s.order_no = o.order_no ORDER BY s.id DESC LIMIT 1) AS tracking,
        MAX(o.status_updated_at, COALESCE((SELECT MAX(x) FROM (SELECT s.updated_at AS x FROM shipments s WHERE s.order_no = o.order_no
          UNION ALL SELECT e.event_time FROM shipment_events e JOIN shipments s ON s.id = e.shipment_id WHERE s.order_no = o.order_no)), '')) AS at
      ${ordersFrom} AND ${TRACK_COND} ORDER BY at ASC, o.order_no ASC LIMIT ${ROWS_PER_CARD}`, [cutoff]],
  ];
}

const row = (r, label, at, link, extra = {}) => ({ projectNo: r.project_no, projectTitle: r.project_title || r.project_no, clientName: r.client_name || '', label, at: at || null, link, ...extra });

function previewRows(results) {
  const [reqs, mocks, comments, prices, ship, tracking] = results;
  const out = Object.fromEntries(CARDS.map((c) => [c.key, []]));
  out.product_requests = reqs.map((r) => ({
    id: Number(r.id), projectNo: r.project_no, projectTitle: r.project_title || r.project_no, clientId: Number(r.client_id), clientName: r.client_name || '',
    productId: r.product_id, productName: r.product_name || '', sku: r.sku || r.product_id, requester: r.requester || '', note: r.note || '',
    status: r.status, createdAt: r.created_at, link: { step: 'showcase', panel: 'requests' },
  }));
  for (const r of mocks) {
    const key = r.status === 'returned' ? 'mockups_returned' : 'mockups_todo';
    out[key].push(row(r, `${r.product_name || 'Product'}${r.status === 'returned' && r.note ? `: ${cut(r.note)}` : ''}`, r.at, { step: 'mockups', mockup: Number(r.id) }));
  }
  out.client_comments = comments.map((r) => row(r, `${r.product_name || 'Product'}: ${cut(r.body)}`, r.at, { step: 'mockups', mockup: Number(r.id), anchor: 'thread' }));
  for (const r of prices) {
    const questioned = r.price_state === 'questioned';
    out[questioned ? 'price_questioned' : 'orders_to_price'].push(row(r, questioned ? `${r.order_no}: ${cut(r.reason) || 'price questioned'}` : `${r.order_no}: estimate only`, r.at, { step: 'order', order: r.order_no }));
  }
  out.orders_to_ship = ship.map((r) => row(r, `${r.order_no}: ${r.status === 'processing' ? 'in production, no shipment yet' : 'price settled, production to start'}`, r.at, { step: 'order', order: r.order_no }));
  out.tracking_gap = tracking.map((r) => row(r, `${r.order_no}: ${r.tracking ? 'no update lately' : 'no tracking number'}`, r.at, { step: 'order', order: r.order_no }));
  return out;
}

/** The Dashboard payload. countOnly: just the counts for the nav badges (the loader only). */
export async function getAdminDashboard(db, { now = new Date(), countOnly = false } = {}) {
  const overview = await loadAdminOverview(db, { now });
  const { projects } = overview;
  const invoiceProjects = projects.filter(({ row }) => row.offline);
  const definitions = invoiceProjects.length ? [...CARDS, INVOICES] : CARDS;
  const cards = definitions.map((c) => ({ key: c.key, title: c.title, hint: c.hint, href: c.href || `/admin/projects.html?needs=${c.needs.join(',')}`, items: 0, projects: 0, rows: [], available: true }));
  const cardOf = new Map(cards.map((c) => [c.key, c]));
  const projectSets = new Map(cards.map((c) => [c.key, new Map()])); // card -> project_no -> step
  const waiting = { shortlistToSubmit: 0, designsToApprove: 0, pricesToAccept: 0, ordersToPlace: 0 };
  let actionProjects = 0, withNeeds = 0;
  const generic = [];
  for (const { row: r, facts, view } of projects) {
    if (view.waitingOn === 'cyndi') actionProjects += 1;
    if (view.needs.length) withNeeds += 1;
    for (const need of view.needs) {
      const key = CARD_OF_NEED.get(need.key);
      const card = cardOf.get(key);
      card.items += key === 'other_cyndi' ? 1 : need.count;
      projectSets.get(key).set(r.project_no, need.step);
    }
    if (view.needs.some((x) => GENERIC_NEEDS.includes(x.key))) {
      const need = view.needs.find((x) => GENERIC_NEEDS.includes(x.key));
      generic.push({ projectNo: r.project_no, projectTitle: r.title, clientName: r.client_name || '', label: need.text, at: r.updated_at, link: { step: need.step } });
    }
    if (r.offline || view.waitingOn === 'closed' || view.waitingOn === 'completed' || facts.clientId === null) continue;
    const m = facts.mockups;
    if (facts.sheet && facts.sheet.status === 'draft' && facts.sheet.lines > 0) waiting.shortlistToSubmit += 1;
    waiting.designsToApprove += m.submitted;
    waiting.pricesToAccept += facts.priceAction;
    const live = m.todo + m.submitted + m.returned + m.approved;
    if (facts.phase === 'MOCKUP_APPROVED' && !facts.order && facts.sheet && facts.sheet.status === 'confirmed' && live > 0 && m.approved === live) waiting.ordersToPlace += 1;
  }
  for (const c of cards) {
    const set = projectSets.get(c.key);
    c.projects = set.size;
    if (set.size === 1) { const [[projectNo, step]] = [...set.entries()]; c.single = { projectNo, step: NEED_STEP_OF_CARD[c.key] || step }; }
  }
  const counts = {
    total: cards.reduce((s, c) => s + c.items, 0), projects: withNeeds, actionProjects,
    requests: cardOf.get('product_requests').items,
  };
  const base = { counts, truncated: overview.truncated, unavailable: [...overview.unavailable] };
  if (countOnly) return base;
  const showcaseRows = projects.filter(({ view, facts }) => facts.clientId !== null && view.needs.some((x) => x.key === 'showcase_missing'))
    .sort((a, b) => String(a.row.updated_at).localeCompare(String(b.row.updated_at)))
    .slice(0, ROWS_PER_CARD)
    .map(({ row: r }) => ({ projectNo: r.project_no, projectTitle: r.title, clientName: r.client_name || '', label: 'No published Showcase list', at: r.updated_at, link: { step: 'showcase' } }));
  const items = await runStatements(db, itemStatements(now));
  const rows = previewRows(items.results);
  rows.showcase_missing = showcaseRows;
  rows.invoice_pending = invoiceProjects.slice().reverse().slice(0, ROWS_PER_CARD)
    .map(({ row: r }) => row({ ...r, project_title: r.title }, 'Awaiting invoice', r.updated_at, { step: 'invoice' }));
  rows.other_cyndi = generic.sort((a, b) => String(a.at).localeCompare(String(b.at))).slice(0, ROWS_PER_CARD);
  for (const c of cards) c.rows = rows[c.key] || [];
  // a card whose item query could not run (missing table) says so instead of failing the page
  if (items.unavailable.length) {
    const byStatement = { requests: ['product_requests'], mockups: ['mockups_todo', 'mockups_returned'], comments: ['client_comments'], prices: ['orders_to_price', 'price_questioned'], ship: ['orders_to_ship'], tracking: ['tracking_gap'] };
    for (const name of items.unavailable) for (const k of byStatement[name] || []) cardOf.get(k).available = false;
    base.unavailable.push(...items.unavailable);
  }
  return { ...base, cards, waiting };
}
