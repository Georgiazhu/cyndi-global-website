/*
 * Portal "next" helper, shared by the standalone pages (sign-in, create account, first password, dashboard and its tabs).
 *   PortalNext.safe(raw)   a ?next= value if it is a same-site relative path, else '/portal/dashboard/'
 *   PortalNext.here()      the current path + query + hash
 *   PortalNext.loginUrl()  '/portal/login/?next=<here>' (a 401 returns the person to the screen they were on)
 * A path is accepted only when it starts with exactly one '/', has no backslash, no whitespace or control character,
 * stays the same after one decoding, and resolves to this site's own origin. Plain script, no bundler.
 */
(function (g) {
  'use strict';
  var DEFAULT_NEXT = '/portal/dashboard/';
  // True when s holds a control character, a line or paragraph separator and, with noSpace, a space as well.
  function hasBadChar(s, noSpace) {
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      if (c < 0x20 || (c >= 0x7f && c <= 0x9f) || c === 0x2028 || c === 0x2029 || (noSpace && c === 0x20)) return true;
    }
    return false;
  }
  function shape(s, noSpace) {
    return s.charAt(0) === '/' && s.charAt(1) !== '/' && s.indexOf('\\') < 0 && !hasBadChar(s, noSpace);
  }
  function safe(raw) {
    if (typeof raw !== 'string' || !raw || raw.length > 2000) return DEFAULT_NEXT;
    if (!shape(raw, true)) return DEFAULT_NEXT;
    var once;
    try { once = decodeURIComponent(raw); } catch { return DEFAULT_NEXT; }
    if (!shape(once, false)) return DEFAULT_NEXT;
    var loc = g.location;
    if (typeof URL === 'function' && loc && loc.origin) {
      try { if (new URL(raw, loc.origin + '/').origin !== loc.origin) return DEFAULT_NEXT; } catch { return DEFAULT_NEXT; }
    }
    return raw;
  }
  function here() {
    var l = g.location || {};
    return String(l.pathname || '/') + String(l.search || '') + String(l.hash || '');
  }
  function loginUrl() { return '/portal/login/?next=' + encodeURIComponent(safe(here())); }
  g.PortalNext = { DEFAULT_NEXT: DEFAULT_NEXT, safe: safe, here: here, loginUrl: loginUrl };
})(typeof window !== 'undefined' ? window : globalThis);
