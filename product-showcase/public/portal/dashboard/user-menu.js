/*
 * Portal user menu (top right: avatar, name, e-mail; entry Logout). Opens and closes the list; Logout itself is a plain link in index.html.
 * Plain script, no bundler.
 */
(function (global) {
  'use strict';
  var doc = global.document;
  if (!doc) return;
  var btn = doc.getElementById('umBtn');
  var list = doc.getElementById('umList');
  function setOpen(open) {
    if (!btn || !list) return;
    list.classList.toggle('hidden', !open);
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  }
  function isOpen() { return !!list && !list.classList.contains('hidden'); }
  if (btn && list) {
    btn.addEventListener('click', function (e) { e.stopPropagation(); setOpen(!isOpen()); });
    doc.addEventListener('click', function (e) { if (isOpen() && !(e.target && list.contains(e.target))) setOpen(false); });
    doc.addEventListener('keydown', function (e) { if (e.key === 'Escape' && isOpen()) { setOpen(false); btn.focus(); } });
    list.addEventListener('click', function () { setOpen(false); });
  }
})(typeof window !== 'undefined' ? window : globalThis);
