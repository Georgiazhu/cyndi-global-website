/*
 * Shared picture helpers of the Portal tabs (loaded before the tabs that use them): window.CyndiThumb
 *   safeImg(url)                  the url when it is http(s) or a same-origin path, else ''
 *   thumb(urls, cls)              a small picture (first usable url; a url that fails falls through to the next, then to a plain placeholder)
 *   swatch(hex, image)            a round colour dot (hex first, else the swatch picture, else neutral grey)
 *   colour(name, hex, image)      the dot and the colour name
 * DOM API and textContent only, no innerHTML. A missing or broken picture never leaves a broken icon.
 */
(function () {
  'use strict';
  var doc = document;
  function el(tag, cls) { var e = doc.createElement(tag); if (cls) e.className = cls; return e; }
  function safeImg(u) { return typeof u === 'string' && /^(\/[^/\\]|https?:\/\/)/.test(u) ? u : ''; }
  function thumb(urls, cls) {
    var list = (Array.isArray(urls) ? urls : [urls]).map(safeImg).filter(Boolean);
    var wrap = el('span', 'cy-thumb ' + (cls || ''));
    wrap.setAttribute('aria-hidden', 'true');
    function show(i) {
      while (wrap.firstChild) wrap.removeChild(wrap.firstChild);
      if (i >= list.length) { wrap.className = 'cy-thumb cy-thumb-empty ' + (cls || ''); return; }
      var img = el('img');
      img.setAttribute('src', list[i]); img.setAttribute('alt', ''); img.setAttribute('loading', 'lazy');
      img.addEventListener('error', function () { show(i + 1); });
      wrap.appendChild(img);
    }
    show(0);
    return wrap;
  }
  function lightHex(hex) {
    var m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex);
    var v = m ? (m[1].length === 3 ? m[1].replace(/./g, '$&$&') : m[1]) : '';
    if (!v) return true;
    return (0.299 * parseInt(v.slice(0, 2), 16) + 0.587 * parseInt(v.slice(2, 4), 16) + 0.114 * parseInt(v.slice(4, 6), 16)) > 200;
  }
  function swatch(hex, image) {
    var t = String(hex || '').trim();
    var ok = /^#?[0-9a-f]{3}([0-9a-f]{3})?$/i.test(t);
    var h = ok ? (t.charAt(0) === '#' ? t : '#' + t) : '';
    var dot = el('span', 'ps-swatch' + (!h || lightHex(h) ? ' ps-swatch-light' : ''));
    dot.setAttribute('aria-hidden', 'true');
    var img = !h ? safeImg(image) : '';
    if (h) dot.style.backgroundColor = h;
    else if (img) dot.style.backgroundImage = 'url("' + img.replace(/["\\\n\r]/g, '') + '")';
    return dot;
  }
  function colour(name, hex, image) {
    var wrap = el('span', 'ps-colour');
    wrap.appendChild(swatch(hex, image));
    var t = el('span'); t.textContent = name || '\u2014';
    wrap.appendChild(t);
    return wrap;
  }
  window.CyndiThumb = { safeImg: safeImg, thumb: thumb, swatch: swatch, colour: colour };
})();
