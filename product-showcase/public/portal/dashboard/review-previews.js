// Read-only artwork shared by the client and staff Shortlist views.
(function (global) {
  'use strict';
  const rendered = new WeakMap();
  function element(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = 'rp-' + cls;
    if (text) el.textContent = text;
    return el;
  }
  function button(title, onClick) {
    const el = element('button', 'action', title);
    el.type = 'button';
    el.addEventListener('click', onClick);
    return el;
  }
  function source(url) {
    try {
      const u = new URL(url, global.location.origin);
      if (u.origin === global.location.origin && u.pathname.startsWith('/api/')) return u.href;
    } catch { /* Ignore invalid file references. */ }
    return '';
  }
  function picture(page, full) {
    const img = element('img');
    img.alt = page.name + ' / ' + page.label;
    img.decoding = 'async';
    if (!full) img.loading = 'lazy';
    img.addEventListener('error', () => {
      img.replaceWith(element('span', 'error', full ? 'Preview unavailable' : 'Open preview'));
    });
    img.src = page.src;
    return img;
  }
  function enlarge(root, pages, start) {
    const dialog = element('dialog', 'viewer');
    dialog.setAttribute('aria-label', 'Product mockups');
    const bar = element('div', 'bar');
    const title = element('strong', 'title');
    const close = button('Close', () => dialog.close());
    bar.append(title, close);
    const stage = element('div', 'stage');
    const controls = element('div', 'controls');
    const caption = element('span', 'caption');
    caption.setAttribute('aria-live', 'polite');
    let index = start;
    function show(delta) {
      index = (index + delta + pages.length) % pages.length;
      const page = pages[index];
      title.textContent = [page.name, page.sku].filter(Boolean).join(' / ');
      caption.textContent = page.label + ' (' + (index + 1) + ' of ' + pages.length + ')';
      stage.replaceChildren(picture(page, true));
    }
    if (pages.length > 1) {
      controls.append(button('Previous', () => show(-1)), caption, button('Next', () => show(1)));
      dialog.addEventListener('keydown', e => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        show(e.key === 'ArrowLeft' ? -1 : 1);
      });
    } else controls.append(caption);
    dialog.append(bar, stage, controls);
    dialog.addEventListener('close', () => dialog.remove());
    dialog.addEventListener('click', e => { if (e.target === dialog) dialog.close(); });
    show(0);
    root.append(dialog);
    dialog.showModal();
  }
  function render(container, rows, admin) {
    if (!container) return;
    const data = Array.isArray(rows) ? rows : [];
    const key = JSON.stringify([!!admin, data]);
    const old = rendered.get(container);
    if (old && old.key === key && old.root.parentNode === container) return;
    if (old) {
      const dialog = old.root.querySelector('dialog[open]');
      if (dialog) dialog.close();
      rendered.delete(container);
    }
    container.replaceChildren();
    if (!data.length) return;
    const root = element('section', 'gallery');
    root.setAttribute('aria-label', 'Product mockups');
    const groups = element('div', 'groups');
    const pages = [];
    for (const row of data) {
      if (!Array.isArray(row?.images)) continue;
      const name = row.name || row.sku || 'Product';
      const group = element('section', 'group');
      group.setAttribute('aria-label', name);
      const strip = element('div', 'strip');
      for (const item of row.images) {
        const src = source(item?.url);
        if (!src) continue;
        const page = { name, sku: row.sku, label: item.label || 'Mockup', src };
        const index = pages.push(page) - 1;
        const thumb = button('', () => enlarge(root, pages, index));
        thumb.className = 'rp-thumb';
        thumb.setAttribute('aria-haspopup', 'dialog');
        thumb.setAttribute('aria-label', 'Enlarge ' + name + ' / ' + page.label);
        const frame = element('span', 'frame');
        frame.append(picture(page, false));
        thumb.append(frame, element('span', 'label', page.label));
        strip.append(thumb);
      }
      if (!strip.childElementCount) continue;
      group.style.setProperty('--views', strip.childElementCount);
      group.append(strip, element('h3', 'name', name));
      groups.append(group);
    }
    if (!pages.length) return;
    root.append(element('h2', 'title', 'Product mockups'), element('p', 'hint', admin
      ? 'Once the client confirms the shortlist, they can review these designs in Mockups.'
      : 'Select an image to enlarge it. Confirm your shortlist to review the designs in Mockups.'), groups);
    container.append(root);
    rendered.set(container, { key, root });
  }
  global.CyndiPreviews = { render };
})(window);
