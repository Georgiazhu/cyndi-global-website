/*
 * Small picture for a line of a shipping order (admin page and printable page): window.AdminThumb.thumb(url)
 * Only http(s) or same-origin paths are used. A missing or failing picture leaves a plain grey box, so nothing breaks offline or when printed.
 * DOM API only, no innerHTML. The picture has an empty alt (decorative).
 */
(function () {
  'use strict';
  var doc = document;
  function safe(u) { return typeof u === 'string' && /^(\/[^/\\]|https?:\/\/)/.test(u) ? u : ''; }
  function thumb(url) {
    var wrap = doc.createElement('span');
    wrap.className = 'line-thumb';
    wrap.setAttribute('aria-hidden', 'true');
    var u = safe(url);
    if (!u) { wrap.className = 'line-thumb line-thumb-empty'; return wrap; }
    var img = doc.createElement('img');
    img.setAttribute('src', u); img.setAttribute('alt', ''); img.setAttribute('loading', 'lazy');
    img.addEventListener('error', function () { if (img.parentNode) img.parentNode.removeChild(img); wrap.className = 'line-thumb line-thumb-empty'; });
    wrap.appendChild(img);
    return wrap;
  }
  window.AdminThumb = { thumb: thumb };
})();
