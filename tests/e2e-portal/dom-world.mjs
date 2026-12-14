// Shared helpers for the *.dom.test.mjs files of the Portal test plan: mounts the real Requisitions tab scripts
// (shipping, personal links, public link) in node:vm on the DOM stub, with a scripted fetch, a simulated page scroll and call recorders.
// All data here is made up. No network, no real service.
import vm from 'node:vm';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { boot, Node, src, flush, click, fire, allNodes, buttonsWithText } from '../helpers/tabs-dom-stub.mjs';
export { boot, Node, src, flush, click, fire, allNodes, buttonsWithText };
export const PORTAL_DIR = new URL('../../product-showcase/public/portal/', import.meta.url);
export const read = (rel) => readFileSync(new URL(rel, PORTAL_DIR), 'utf8');
export const J = (json, status = 200, headers) => ({ status, json, headers });
export const text = (n) => n.textContent.replace(/\s+/g, ' ').trim();
export const stripComments = (c) => c.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/[^\n]*/g, '$1');
export const EVIL = '<img src=x onerror=alert(1)>';
// every file under the Portal folder with one of the extensions
export function portalFiles(exts = ['.html', '.js']) {
  const out = [];
  const walkDir = (rel) => {
    for (const name of readdirSync(new URL(rel, PORTAL_DIR))) {
      const r = rel + name;
      if (statSync(new URL(r, PORTAL_DIR)).isDirectory()) walkDir(r + '/');
      else if (exts.some((e) => name.endsWith(e))) out.push(r);
    }
  };
  walkDir('');
  return out;
}
const TABS = {
  shipping: { root: 'shipRoot', head: 'shipHead', btn: 'shipNewBtn', file: 'shipping-tab.js', api: '/api/portal/shipping-orders', pre: [] },
  personal: { root: 'plRoot', head: 'plHead', btn: 'plNewBtn', file: 'personal-links-tab.js', api: '/api/portal/portals', pre: ['campaign-form.js', 'ordered-items.js', 'campaign-preview.js'] },
  public: { root: 'puRoot', head: 'puHead', btn: 'puNewBtn', file: 'public-link-tab.js', api: '/api/portal/portals', pre: ['campaign-form.js', 'ordered-items.js', 'campaign-preview.js', 'vendor/qrcode.js'] },
};
// Mounts one tab. routes(url, method, body) -> {status,json,headers}|{network:true}|undefined. Returns the boot context plus recorders.
// scroll: the simulated page scroll (pageYOffset starts at 700; scrollTo and scrollIntoView are recorded; the page "shrinks" to 0 when
// the tab root is emptied without the min-height guard, which is what a browser does).
export async function mountTab(kind, { routes, active = true, search = '', confirmAnswer = true } = {}) {
  const T = TABS[kind];
  const calls = [];
  const route = (url, method, body) => {
    if (!url.startsWith(T.api)) return undefined;
    calls.push({ url, method, body });
    return routes ? routes(url, method, body) : undefined;
  };
  const replaced = [];
  const scroll = { y: 700, to: [], into: 0 };
  const history = { pushed: [], pushState(_s, _t, u) { history.pushed.push(u); } };
  const popHandlers = [];
  const b = boot({ page: 'portal', files: [], routes: route, globals: {
    confirm: () => confirmAnswer, history,
    navigator: { clipboard: { writeText: async () => {} } },
    location: { search, hash: '', pathname: '/portal/dashboard/', href: 'https://app.example.com/portal/dashboard/' + search, origin: 'https://app.example.com', replace: (u) => replaced.push(u) },
    scrollTo: (_x, y) => { scroll.to.push(y); b.sandbox.pageYOffset = y; scroll.y = y; },
    addEventListener: (t, f) => { if (t === 'popstate') popHandlers.push(f); },
  } });
  b.sandbox.pageYOffset = scroll.y;
  b.sandbox.AbortSignal = AbortSignal;
  const section = b.doc.createElement('section'); section.setAttribute('id', 'view-portals'); section.className = 'view' + (active ? ' active' : '');
  const root = b.doc.createElement('div'); root.setAttribute('id', T.root); section.appendChild(root);
  const head = b.doc.createElement('div'); head.setAttribute('id', T.head); section.appendChild(head);
  const newBtn = b.doc.createElement('button'); newBtn.setAttribute('id', T.btn); newBtn.setAttribute('type', 'button'); newBtn.textContent = '+ New'; head.appendChild(newBtn);
  b.doc.body.appendChild(section);
  root.offsetHeight = 1200;
  root.style = {};
  const origRemove = root.removeChild.bind(root);
  root.removeChild = (c) => {
    const r = origRemove(c);
    if (!root.children.length && !root.style.minHeight) { b.sandbox.pageYOffset = 0; scroll.y = 0; }
    return r;
  };
  Node.prototype.scrollIntoView = () => { scroll.into++; };
  for (const f of [...T.pre, T.file]) vm.runInContext(src('portal/dashboard/' + f), b.sandbox, { filename: f });
  Object.assign(b, { section, root, head, newBtn, api: calls, replaced, scroll, history, popHandlers, kind });
  await flush();
  return b;
}
export const posts = (b, action) => b.api.filter((c) => c.method === 'POST' && (!action || (c.body && c.body.action === action)));
export const setValue = (el, v) => { el.value = v; fire(el, 'input'); fire(el, 'change'); };
export const headHidden = (b) => b.head.hasClass('hidden');
// ---------- made-up payloads (same shapes the real endpoints return) ----------
export const SHIP_LIST = {
  stock: [{ productId: 'p1', name: 'Hoodie', sku: 'HD-01', image: '', variants: [{ colorId: 'blk', colorName: 'Black', colorHex: '#000', size: 'S', available: 50 }, { colorId: 'blk', colorName: 'Black', colorHex: '#000', size: 'M', available: 0 }] }],
  orders: [{ orderNo: 'RDM-00007', created: '2026-12-01', status: 'processing', statusWord: 'Pending', units: 12, to: { name: 'Rita Example', city: 'Springfield', country: 'US' }, reference: '', shipment: null }],
  countries: [{ code: 'US', name: 'United States' }], limits: { maxLines: 300, maxUnits: 200000 }, canCancel: true,
};
const PEOPLE = Array.from({ length: 4 }, (_, k) => ({ id: 'IN-' + k, name: 'Person ' + k, email: `p${k}@example.invalid`, word: 'Waiting for recipient', linkState: 'sent', emailStatus: 'SENT', emailSentAt: '2026-12-01T09:00:00Z', sendCount: 1, remindCount: 0, redeemed: false, orderId: '', order: null, isTest: false }));
export const PL_CAMP = { id: 'PT-1', name: 'Spring gifts', type: 'PERSONAL_LINK', status: 'ACTIVE', customTitle: 'A gift', requiresApproval: true, maxTotalOrders: null, endsAt: '2099-01-31T23:59:59.999Z', endsOn: '2099-01-31', ended: false, inviteNote: '', maxUnitsPerPerson: 3, countries: ['US'], inviteCount: 5, redeemedCount: 3, pendingCount: 1, sentCount: 4, failedCount: 0, shippedCount: 2, created: '2026-12-01', items: [{ productId: 'p1', maxQty: 2, sortOrder: 0 }] };
export const PU_CAMP = { id: 'PT-9', name: 'Open day swag', type: 'OPEN_PORTAL', status: 'ACTIVE', customTitle: 'Pick', requiresApproval: true, maxTotalOrders: 200, maxTotalUnits: 500, maxUnitsPerOrder: 4, holdDays: 7, notifyOnRequest: true, endsAt: '2099-01-31T23:59:59.999Z', endsOn: '2099-01-31', ended: false, countries: ['US'], pendingCount: 2, requestCount: 6, withCyndiCount: 1, shippedCount: 1, unitsUsed: 9, created: '2026-12-01', openLink: '/redeem/?open=tok123', items: [{ productId: 'p1', maxQty: 2, sortOrder: 0 }] };
const PRODUCTS = [{ id: 'p1', sku: 'HD-01', name: 'Hoodie', image: '', category: '' }];
const COUNTRIES = [{ code: 'US', name: 'United States' }];
export const PL_LIST = { portals: [PL_CAMP, PU_CAMP], products: PRODUCTS, countries: COUNTRIES, pending: [], canApprove: true, mailConfigured: true, invites: null, invitesTotal: 0, summary: null, portal: null };
export const PL_DETAIL = { ...PL_LIST, portal: PL_CAMP, invites: PEOPLE, invitesTotal: 4, summary: { people: 4, notSent: 0, waiting: 4, actionNeeded: 0, pendingCyndi: 0, shipped: 0, delivered: 0, closed: 0, ordered: 0, notOrdered: 4, canRemind: 4 }, stockCheck: [] };
export const PU_LIST = { portals: [PL_CAMP, PU_CAMP], products: PRODUCTS, countries: COUNTRIES, pending: [], canApprove: true, captchaConfigured: true, portal: null, counters: null };
export const PU_DETAIL = { ...PU_LIST, portal: PU_CAMP, counters: { requests: 6, pending: 2, approved: 3, rejected: 1, withCyndi: 1, shipped: 1, units: 9 } };
export const SHIP_PREVIEW = { ok: true, units: 2, lines: [{ name: 'Hoodie', colorName: 'Black', colorHex: '#000', size: 'S', quantity: 2, status: 'ok', available: 50, image: '' }], warnings: [] };
// Walks the shipping wizard to its review step (needs a route that answers action "preview" with SHIP_PREVIEW).
export async function shippingToReview(b) {
  click(b.newBtn); await flush();
  setValue(b.root.querySelector('input.ship-qty'), '2');
  click(buttonsWithText(b.root, /^Next/)[0]); await flush();
  const dest = { name: 'Rita Example', phone: '+1 555 0100', countryCode: 'US', city: 'Springfield', address1: '1 Example Street' };
  for (const [k, v] of Object.entries(dest)) setValue(b.root.querySelector('#ship-f-' + k), v);
  click(buttonsWithText(b.root, /^Next/)[0]); await flush();
  return buttonsWithText(b.root, /Generate shipping order|Creating/)[0];
}
