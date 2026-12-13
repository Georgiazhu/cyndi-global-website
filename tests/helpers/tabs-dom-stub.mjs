// Tiny DOM for tests/tabs-shell.test.mjs: just enough for the Shortlist / Mockups / admin tab scripts.
// Text goes in as text nodes and is escaped when serialised, so html(el) shows what a browser would parse.
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const escText = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escAttr = (s) => escText(s).replace(/"/g, '&quot;');

export class Node {
  constructor(tag, doc) {
    this.tag = tag; this.doc = doc; this.attrs = {}; this.children = []; this.parentNode = null;
    this.listeners = []; this.className = ''; this.disabled = false; this.value = ''; this.checked = false; this.selected = false;
    this.files = []; this.isText = false; this.style = {};
    this.classList = {
      add: (c) => { if (!this.hasClass(c)) this.className = (this.className + ' ' + c).trim(); },
      remove: (c) => { this.className = this.className.split(/\s+/).filter((x) => x && x !== c).join(' '); },
      toggle: (c, on) => { if (on === undefined ? !this.hasClass(c) : on) this.classList.add(c); else this.classList.remove(c); },
      contains: (c) => this.hasClass(c),
    };
  }
  hasClass(c) { return this.className.split(/\s+/).includes(c); }
  get firstChild() { return this.children[0] || null; }
  get lastChild() { return this.children[this.children.length - 1] || null; }
  get id() { return this.attrs.id || ''; }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'class') this.className = String(v); }
  getAttribute(k) { return k === 'class' ? this.className : (k in this.attrs ? this.attrs[k] : null); }
  hasAttribute(k) { return k in this.attrs; }
  removeAttribute(k) { delete this.attrs[k]; }
  appendChild(c) { if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.children.push(c); return c; }
  removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parentNode = null; return c; }
  insertBefore(c, ref) { if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; const i = ref ? this.children.indexOf(ref) : -1; if (i < 0) this.children.push(c); else this.children.splice(i, 0, c); return c; }
  replaceChild(n, o) { const i = this.children.indexOf(o); if (n.parentNode) n.parentNode.removeChild(n); n.parentNode = this; this.children[this.children.indexOf(o)] = n; o.parentNode = null; return o; }
  get textContent() { return this.isText ? this.text : this.children.map((c) => c.textContent).join(''); }
  set textContent(v) { this.children.forEach((c) => { c.parentNode = null; }); this.children = []; if (v !== '' && v != null) this.appendChild(this.doc.createTextNode(String(v))); }
  addEventListener(type, fn, capture) { this.listeners.push({ type, fn, capture: capture === true }); }
  removeEventListener(type, fn) { this.listeners = this.listeners.filter((l) => !(l.type === type && l.fn === fn)); }
  focus() { this.doc.activeElement = this; }
  scrollIntoView() {}
  contains(n) { for (let x = n; x; x = x.parentNode) if (x === this) return true; return false; }
  closest(sel) { for (let x = this; x && !x.isText; x = x.parentNode) if (matches(x, sel)) return x; return null; }
  querySelectorAll(sel) {
    // Descendant combinator (space) is supported; no child combinator.
    const parts = sel.trim().split(/\s+(?![^\[]*\])/);
    if (parts.length > 1 && !sel.includes(',')) {
      let cur = [this];
      for (const part of parts) { const next = []; cur.forEach((r) => r.querySelectorAll(part).forEach((n) => { if (!next.includes(n)) next.push(n); })); cur = next; }
      return cur;
    }
    const out = []; walk(this, (n) => { if (n !== this && !n.isText && matches(n, sel)) out.push(n); }); return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}
function walk(n, fn) { fn(n); n.children.forEach((c) => walk(c, fn)); }
function matches(n, sel) {
  return sel.split(',').map((s) => s.trim()).some((s) => {
    const m = s.match(/^([a-z0-9]*)((?:[.#][\w-]+|\[[^\]]+\])*)$/i);
    if (!m) return false;
    if (m[1] && m[1].toLowerCase() !== n.tag) return false;
    const parts = m[2].match(/[.#][\w-]+|\[[^\]]+\]/g) || [];
    return parts.every((p) => {
      if (p[0] === '.') return n.hasClass(p.slice(1));
      if (p[0] === '#') return n.attrs.id === p.slice(1);
      const a = p.slice(1, -1).match(/^([\w-]+)(?:=["']?(.*?)["']?)?$/);
      return a && n.hasAttribute(a[1]) && (a[2] === undefined || n.attrs[a[1]] === a[2]);
    });
  });
}

export function fire(el, type, extra = {}) {
  const path = []; for (let x = el; x; x = x.parentNode) path.unshift(x);
  const ev = Object.assign({ type, target: el, preventDefault() {}, stopPropagation() {} }, extra);
  const call = (n, capture) => n.listeners.filter((l) => l.type === type && (n === el || l.capture === capture)).forEach((l) => l.fn(ev));
  path.slice(0, -1).forEach((n) => call(n, true));
  el.listeners.filter((l) => l.type === type).forEach((l) => l.fn(ev));
  path.slice(0, -1).reverse().forEach((n) => call(n, false));
}
export const click = (el) => fire(el, 'click');
export const flush = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };

export function html(n) {
  if (n.isText) return escText(n.text);
  const attrs = Object.entries(n.attrs).filter(([k]) => k !== 'class').map(([k, v]) => ` ${k}="${escAttr(v)}"`).join('');
  const cls = n.className ? ` class="${escAttr(n.className)}"` : '';
  const val = n.tag === 'input' && n.value !== '' && !('value' in n.attrs) ? ` value="${escAttr(n.value)}"` : '';
  return `<${n.tag}${cls}${attrs}${val}${n.disabled ? ' disabled' : ''}>${n.children.map(html).join('')}</${n.tag}>`;
}
export const allNodes = (root) => { const out = []; walk(root, (n) => { if (!n.isText) out.push(n); }); return out; };
export const buttonsWithText = (root, re) => allNodes(root).filter((n) => n.tag === 'button' && re.test(n.textContent));

class FakeFormData {
  constructor() { this.m = new Map(); }
  append(k, v) { this.m.set(k, [...(this.m.get(k) || []), v]); }
  get(k) { return (this.m.get(k) || [])[0]; }
  getAll(k) { return [...(this.m.get(k) || [])]; }
  keys() { return [...this.m.keys()]; }
}

const root = new URL('../../product-showcase/public/', import.meta.url);
export const src = (rel) => readFileSync(new URL(rel, root), 'utf8');

// Builds a page skeleton plus a vm context that runs the real scripts against it.
// opts: { search, hash, routes(url, method, body) -> {status,json}|{status,html:true}|{network:true}|undefined, page: 'portal'|'admin', files: [...] }
export function boot(opts = {}) {
  const doc = {
    readyState: 'loading', activeElement: null, listeners: [],
    createElement(tag) { return new Node(tag.toLowerCase(), doc); },
    createTextNode(t) { const n = new Node('#text', doc); n.isText = true; n.text = String(t); return n; },
    addEventListener(type, fn) { doc.listeners.push({ type, fn }); },
    removeEventListener(type, fn) { doc.listeners = doc.listeners.filter((l) => !(l.type === type && l.fn === fn)); },
    getElementById(id) { return doc.body.querySelector('#' + id) || (doc.head.querySelector('#' + id)); },
    querySelector(sel) { return doc.body.querySelector(sel); },
    querySelectorAll(sel) { return doc.body.querySelectorAll(sel); },
  };
  doc.body = new Node('body', doc); doc.head = new Node('head', doc);
  const mk = (tag, attrs = {}, cls = '') => { const n = doc.createElement(tag); Object.entries(attrs).forEach(([k, v]) => n.setAttribute(k, v)); n.className = cls; return n; };
  const nodes = {};
  if ((opts.page || 'portal') === 'portal') {
    const nav = mk('nav');
    nodes.navShort = mk('button', { id: 'navTabShortlist', 'data-view': 'tab-shortlist' }, 'hidden');
    nodes.navMock = mk('button', { id: 'navTabMockups', 'data-view': 'tab-mockups' }, 'hidden');
    nav.appendChild(nodes.navShort); nav.appendChild(nodes.navMock);
    nodes.wrap = mk('div', {}, 'wrap');
    nodes.secShort = mk('section', { id: 'view-tab-shortlist' }, 'view');
    nodes.secMock = mk('section', { id: 'view-tab-mockups' }, 'view');
    nodes.wrap.appendChild(nodes.secShort); nodes.wrap.appendChild(nodes.secMock);
    doc.body.appendChild(nav); doc.body.appendChild(nodes.wrap);
  } else {
    const main = mk('main');
    nodes.detail = mk('div', { id: 'detail' });
    nodes.tabs = mk('div', {}, 'tabs');
    ['1', '2', '3'].forEach((n) => nodes.tabs.appendChild(mk('button', { 'data-tab': n })));
    nodes.tabBody = mk('div', { id: 'tabBody' });
    nodes.detail.appendChild(nodes.tabs); nodes.detail.appendChild(nodes.tabBody);
    main.appendChild(nodes.detail); doc.body.appendChild(main);
  }
  const calls = [], replaced = [];
  const fetchFn = (url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase();
    let body = init.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch { /* keep */ } }
    calls.push({ url, method, body });
    return Promise.resolve(opts.routes ? opts.routes(url, method, body) : undefined).then((spec) => {
      if (spec && spec.network) throw new TypeError('network down');
      const s = spec || { status: 200, html: true };
      const ct = s.html ? 'text/html; charset=utf-8' : 'application/json';
      return {
        ok: s.status >= 200 && s.status < 300, status: s.status,
        headers: { get: (n) => (String(n).toLowerCase() === 'content-type' ? ct : (s.headers && s.headers[n]) ?? null) },
        blob: () => Promise.resolve(s.blob),
        json: () => (s.html ? Promise.reject(new SyntaxError('not json')) : Promise.resolve(s.json)),
      };
    });
  };
  const sandbox = {
    document: doc, console, URLSearchParams, URL, FormData: FakeFormData,
    fetch: fetchFn, setTimeout, clearTimeout, setInterval() {}, encodeURIComponent,
    location: { search: opts.search || '', hash: opts.hash || '', pathname: '/portal/dashboard/', replace: (u) => replaced.push(u) },
    addEventListener() {},
  };
  sandbox.window = sandbox;
  if (opts.state) sandbox.state = opts.state;
  Object.assign(sandbox, opts.globals || {});
  vm.createContext(sandbox);
  const origAppend = doc.head.appendChild.bind(doc.head);
  doc.head.appendChild = (c) => {
    origAppend(c);
    if (c.tag === 'script' && c.src) { vm.runInContext(src(c.src.replace(/^\//, '')), sandbox, { filename: c.src }); if (c.onload) c.onload(); }
    return c;
  };
  // The shared next-target helper is a separate script on the real pages; the Portal tabs use it for the 401 redirect.
  if (opts.page !== 'admin') vm.runInContext(src('portal/portal-next.js'), sandbox, { filename: 'portal/portal-next.js' });
  const files = opts.files || ['portal/dashboard/tabs-common.js', 'portal/dashboard/item-views.js', 'portal/dashboard/shortlist-tab.js', 'portal/dashboard/mockups-tab.js'];
  if (opts.page !== 'admin') vm.runInContext(src('portal/dashboard/status-colours.js'), sandbox, { filename: 'status-colours.js' });
  files.forEach((f) => vm.runInContext(src(f), sandbox, { filename: f }));
  return { sandbox, doc, nodes, calls, replaced, T: sandbox.CyndiTabs, fire, click, flush };
}
