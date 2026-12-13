/*
 * One set of status colours for the whole client Portal. Five classes (styled in tabs.css, --st-* variables):
 *   st-action  orange  the client must act      st-cyndi  blue   Cyndi works / on the way     st-done  green  done or good
 *   st-idle    grey    waiting for someone else, not started, ended     st-error  red  failures only
 * statusClass(word) maps a status word to one class; toneClass(tone) maps the tone the server sends with some statuses.
 * Plain script: window.CyndiStatus. Load it before the other dashboard scripts.
 */
(function (global) {
  'use strict';
  var WORDS = {
    'st-action': ['action needed', 'final price ready', 'mockups to review', 'mockup to review', 'review mockups', 'to review', 'to approve', 'needs review',
      'shortlist to submit', 'submit shortlist', 'not sent', 'waiting for your approval'],
    'st-cyndi': ['pending cyndi', 'pricing pending', 'price questioned', 'in production', 'shipped', 'in transit', 'returned', 'new', 'partly received',
      'estimate', 'approved, preparing', 'preparing'],
    'st-done': ['delivered', 'completed', 'approved', 'price accepted', 'received', 'live', 'ordered', 'confirmed', 'published', 'active', 'picked'],
    'st-idle': ['waiting for recipient', 'not ordered yet', 'draft', 'test', 'paused', 'closed', 'cancelled', 'rejected', 'expired', 'revoked', 'removed',
      'superseded', 'deactivated', 'pending'],
    'st-error': ['not delivered', 'send failed', 'out of stock', 'failed', 'error', 'exception'],
  };
  var BY_WORD = {};
  Object.keys(WORDS).forEach(function (cls) { WORDS[cls].forEach(function (w) { BY_WORD[w] = cls; }); });
  var TONES = { action: 'st-action', cyndi: 'st-cyndi', wait: 'st-cyndi', ok: 'st-done', done: 'st-done', grey: 'st-idle', closed: 'st-idle', error: 'st-error' };
  // Counter tiles: the same colours; "Received" on a campaign counts requests that Cyndi is looking at.
  var TILES = { received: 'st-cyndi' };
  function key(word) { return String(word == null ? '' : word).trim().toLowerCase(); }
  function lookup(word) { return Object.prototype.hasOwnProperty.call(BY_WORD, key(word)) ? BY_WORD[key(word)] : ''; }
  function statusClass(word) { return lookup(word) || 'st-idle'; }
  function toneClass(tone) { return TONES[key(tone)] || 'st-idle'; }
  function tileClass(label) { var k = key(label); return Object.prototype.hasOwnProperty.call(TILES, k) ? TILES[k] : lookup(label); }
  global.CyndiStatus = { statusClass: statusClass, toneClass: toneClass, tileClass: tileClass, words: WORDS, tones: TONES };
})(typeof window !== 'undefined' ? window : globalThis);
