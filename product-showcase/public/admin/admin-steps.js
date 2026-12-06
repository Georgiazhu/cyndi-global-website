/*
 * Drawing helpers shared by the Dashboard and the Projects list: the mini stepper, the Waiting-on pill and ages.
 * Plain script. Every server value goes in with textContent or an attribute, never innerHTML.
 *   CyndiAdminSteps.mini(steps)        -> <span class="as-mini"> with one dot per step (done | current | waiting | locked | unavailable)
 *   CyndiAdminSteps.pill(badge)        -> <span class="as-pill action|wait|done|closed">Action needed | Pending client | Completed | Closed</span>
 *   CyndiAdminSteps.ago(iso, nowMs)    -> "today", "1d", "12d" ...
 *   CyndiAdminSteps.el(tag, attrs, kids)
 */
(function (global) {
  'use strict';
  var doc = global.document;
  var STATE_TEXT = { done: 'done', current: 'action needed', waiting: 'pending client', locked: 'not yet', unavailable: 'not available yet' };
  var TONES = { action: 'action', wait: 'wait', done: 'done', closed: 'closed' };
  function el(tag, attrs, kids) {
    var n = doc.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) { if (attrs[k] !== null && attrs[k] !== undefined) n.setAttribute(k, attrs[k]); });
    (kids === undefined ? [] : Array.isArray(kids) ? kids : [kids]).forEach(function (c) { if (c !== null && c !== undefined) n.appendChild(typeof c === 'string' ? doc.createTextNode(c) : c); });
    return n;
  }
  function mini(steps) {
    var wrap = el('span', { class: 'as-mini', role: 'img' });
    var parts = [];
    (steps || []).forEach(function (s, i) {
      var st = STATE_TEXT[s.state] ? s.state : 'locked';
      wrap.appendChild(el('span', { class: 'as-mdot ' + st, 'data-step': String(s.key || i) }));
      parts.push(String(s.label || s.key || '') + ': ' + STATE_TEXT[st]);
    });
    wrap.setAttribute('aria-label', parts.join(', '));
    return wrap;
  }
  function pill(badge) {
    var b = badge || {};
    return el('span', { class: 'as-pill ' + (TONES[b.tone] || 'closed') }, String(b.text || ''));
  }
  function ago(iso, nowMs) {
    var t = Date.parse(String(iso || ''));
    if (!Number.isFinite(t)) return '';
    var days = Math.floor(((nowMs === undefined ? Date.now() : nowMs) - t) / 86400000);
    return days <= 0 ? 'today' : days + 'd';
  }
  function dateOnly(iso) { var s = String(iso || ''); return s ? s.slice(0, 10) : ''; }
  global.CyndiAdminSteps = { mini: mini, pill: pill, ago: ago, dateOnly: dateOnly, el: el, STATE_TEXT: STATE_TEXT };
})(typeof window !== 'undefined' ? window : globalThis);
