// Read-only project history shared by the client and staff project pages.
// The API filters prices, files and order details before sending a record.
(function (global) {
  'use strict';
  const doc = global.document;
  const qty = new Intl.NumberFormat('en-US');
  const day = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  const has = value => value !== undefined && value !== null && value !== '';
  const label = line => [line.name, line.variant || line.color].filter(Boolean).join(' · ');
  const arrival = text => String(text).replace(/^Estimated warehouse arrivals? (?:of|on) /i, '').replace(/\.$/, '');

  function el(tag, cls, text) {
    const n = doc.createElement(tag);
    if (cls) n.className = 'co-' + cls;
    if (has(text)) n.textContent = String(text);
    return n;
  }

  function fileUrl(value) {
    if (typeof value !== 'string' || !value) return '';
    try {
      const u = new URL(value, global.location.origin);
      if (u.origin === global.location.origin && u.pathname.startsWith('/api/')) return u.href;
    } catch { /* Invalid or unavailable attachment. */ }
    return '';
  }

  function addFile(parent, value, title, page) {
    const src = fileUrl(value);
    if (!src) return;
    const a = el('a', 'file', title);
    a.href = src + (page ? '#page=' + page : '');
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    parent.append(a);
  }

  function docs(record, step) {
    const files = el('div', 'files');
    addFile(files, record.designUrl, 'Mockups · PDF');
    if (step !== 'mockups' && step !== 'showcase') {
      addFile(files, record.quoteUrl, 'Quote · PDF');
      addFile(files, record.sheetUrl, 'Quote · Excel');
    }
    return files;
  }

  function designLink(parent, record, line) {
    const pages = String(line.pages || '').trim();
    const start = pages.match(/\d+/);
    if (start) addFile(parent, record.designUrl, 'PDF ' + (/^\d+$/.test(pages) ? 'page ' : 'pages ') + pages, Number(start[0]));
  }

  const kinds = { product: 'Product', packaging: 'Packaging', detail: 'Detail' };
  const proofName = page => page.label || kinds[page.kind];
  function pagesFor(line) {
    const pages = [];
    for (const proof of Array.isArray(line.proofs) ? line.proofs : []) {
      if (!proof || !Object.hasOwn(kinds, proof.kind) || !Number.isInteger(proof.page) || proof.page < 1) continue;
      const src = fileUrl(proof.url);
      if (src) pages.push({ kind: proof.kind, page: proof.page, crop: proof.crop, src,
        label: typeof proof.label === 'string' ? proof.label.trim() : '' });
    }
    const preview = fileUrl(line.previewUrl);
    if (preview && !pages.some(p => p.kind === 'product')) {
      pages.unshift({ kind: 'product', src: preview, page: Number(String(line.pages || '').match(/\d+/)?.[0]) || null });
    }
    return pages;
  }

  function action(cls, text, run) {
    const button = el('button', cls, text);
    button.type = 'button';
    button.addEventListener('click', run);
    return button;
  }

  // Only the small order thumbnails use the supplied focus box. Keep the aspect
  // ratio of the page and always show the entire original when enlarged.
  function focusBox(img, crop) {
    if (!Array.isArray(crop) || crop.length !== 4 || !crop.every(Number.isFinite)) return;
    const [x, y, w, h] = crop;
    if (x < 0 || y < 0 || w < 1 || h < 1 || x + w > 100.01 || y + h > 100.01) return;
    const ratio = img.naturalWidth / img.naturalHeight;
    if (!Number.isFinite(ratio) || !ratio) return;
    const scale = Math.min(100 / w, 100 * ratio / h);
    img.style.width = (scale * 100) + '%';
    img.style.height = (scale * 100 / ratio) + '%';
    img.style.left = (50 - (x + w / 2) * scale) + '%';
    img.style.top = (50 - (y + h / 2) * scale / ratio) + '%';
    img.style.clipPath = 'inset(' + [y, Math.max(0, 100 - x - w), Math.max(0, 100 - y - h), x].join('% ') + '%)';
  }

  function image(page, name, mode, fallback) {
    const img = el('img');
    img.alt = name;
    img.loading = mode === 'full' ? 'eager' : 'lazy';
    img.decoding = 'async';
    img.addEventListener('load', () => {
      if (mode === 'thumb') focusBox(img, page.crop);
    });
    img.addEventListener('error', () => {
      if (fallback && fallback !== img.src) {
        img.src = fallback;
        fallback = '';
      } else {
        img.replaceWith(el('span', 'unavailable', mode === 'full' ? 'Preview unavailable' : 'View design'));
      }
    });
    img.src = page.src;
    return img;
  }

  function enlarge(line, record, root, pages, selected) {
    const dialog = el('dialog', 'zoom');
    const name = label(line);
    dialog.setAttribute('aria-label', name + ' mockups');
    const bar = el('div', 'bar');
    const close = action('file', 'Close', () => dialog.close());
    bar.append(el('strong', 'name', name), close);
    const stage = el('div', 'stage');
    const controls = el('div', 'controls');
    const info = el('span', 'current');
    info.setAttribute('aria-live', 'polite');
    const pageFile = el('span', 'source');
    let index = pages.indexOf(selected);
    function show(delta) {
      index = (index + delta + pages.length) % pages.length;
      const page = pages[index];
      const title = proofName(page) + (page.page ? ' · p. ' + page.page : '');
      info.textContent = title + (pages.length > 1 ? ' (' + (index + 1) + ' of ' + pages.length + ')' : '');
      pageFile.replaceChildren();
      addFile(pageFile, record.designUrl, 'View PDF', page.page);
      stage.replaceChildren(image(page, name + ' · ' + title, 'full',
        page.kind === 'product' && page === pages.find(p => p.kind === 'product') ? fileUrl(line.previewUrl) : ''));
    }
    if (pages.length > 1) {
      controls.append(action('file', 'Previous', () => show(-1)), info, action('file', 'Next', () => show(1)));
      dialog.addEventListener('keydown', e => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        show(e.key === 'ArrowLeft' ? -1 : 1);
      });
    } else controls.append(info);
    controls.append(pageFile);
    dialog.append(bar, stage, controls);
    dialog.addEventListener('close', () => dialog.remove());
    dialog.addEventListener('click', e => { if (e.target === dialog) dialog.close(); });
    show(0);
    (root || doc.body).append(dialog);
    dialog.showModal();
  }

  function picture(line, record, root, pages, page, mode) {
    const button = action(mode, '', () => enlarge(line, record, root, pages, page));
    button.setAttribute('aria-haspopup', 'dialog');
    const name = label(line) + ' · ' + proofName(page) + (page.page ? ' · p. ' + page.page : '');
    button.setAttribute('aria-label', 'Enlarge ' + name);
    const frame = el('span', 'frame');
    frame.append(image(page, name, mode, page.kind === 'product' && page === pages.find(p => p.kind === 'product')
      ? fileUrl(line.previewUrl) : ''));
    button.append(frame);
    if (mode !== 'picture') {
      const tag = el('span', 'tag', proofName(page));
      if (mode !== 'thumb' && page.page) tag.append(el('span', 'page', 'p. ' + page.page));
      button.append(tag);
    }
    return button;
  }

  function pictures(line, record = {}, root, expanded = false) {
    const pages = pagesFor(line);
    if (!pages.length) return null;
    const covers = ['product', 'packaging'].map(kind => pages.find(page => page.kind === kind)).filter(Boolean);
    if (!covers.length) covers.push(pages[0]);
    const pair = el('span', expanded ? 'covers' : 'pictures');
    for (const page of covers) pair.append(picture(line, record, root, pages, page, expanded ? 'cover' : 'thumb'));
    if (!expanded) return pair;
    const designs = el('div', 'designs');
    designs.append(pair);
    const extras = el('div', 'extras');
    for (const page of pages) if (!covers.includes(page)) extras.append(picture(line, record, root, pages, page, 'extra'));
    if (extras.childElementCount) designs.append(extras);
    return designs;
  }

  function field(parent, title, value) {
    if (!has(value)) return;
    const item = el('div', 'field');
    item.append(el('dt', '', title), el('dd', '', value));
    parent.append(item);
  }

  function summary(root, record, money, step) {
    const stats = el('dl', 'stats');
    field(stats, 'Order number', record.orderNo);
    if (has(record.pieces)) field(stats, 'Units', qty.format(record.pieces));
    if (record.quoteDate && Number.isFinite(Date.parse(record.quoteDate))) field(stats, 'Quote date', day.format(new Date(record.quoteDate)));
    if (has(record.total)) field(stats, 'Order total (' + record.currency + ')', money.format(record.total));
    if (stats.childElementCount) root.append(stats);
    if (step === 'invoice') root.append(el('p', 'note', 'Your order is confirmed. Cyndi Global has not issued the invoice yet.'));
  }

  function gallery(root, record, lines, mockups) {
    const grid = el('div', mockups ? 'mockups' : 'grid');
    lines.forEach(line => {
      const item = el('article', 'product');
      const caption = el('div', 'caption');
      caption.append(el('h3', 'name', line.name));
      if (line.variant) caption.append(el('p', 'variant', line.variant));
      const facts = el('dl', 'facts');
      if (mockups) {
        designLink(caption, record, line);
        item.append(caption);
        const designs = pictures(line, record, root, true);
        if (designs) item.append(designs);
        field(facts, 'Decoration', line.decoration);
        field(facts, 'Packaging', line.packaging);
        if (facts.childElementCount) item.append(facts);
      } else {
        const pages = pagesFor(line);
        const first = pages.find(p => p.kind === 'product') || pages[0];
        if (first) item.append(picture(line, record, root, pages, first, 'picture'));
        field(facts, 'Specs', line.spec);
        if (has(line.qty)) field(facts, 'Quantity', qty.format(line.qty));
        if (facts.childElementCount) caption.append(facts);
        designLink(caption, record, line);
        item.append(caption);
      }
      grid.append(item);
    });
    root.append(grid);
  }

  function items(root, record, lines, money, step) {
    const order = step === 'order';
    const shortlist = step === 'shortlist';
    const direct = lines.length && lines.every(l => /^Delivery date · /.test(l.delivery));
    const dateLabel = direct ? 'Delivery date' : 'Est. warehouse arrival';
    const dateText = value => direct ? String(value).replace(/^Delivery date · /, '') : arrival(value);
    const table = el('table', 'items');
    table.setAttribute('aria-label', shortlist ? 'Approved selections' : 'Order items');
    const cols = [];
    function column(key, title, fmt, cls) {
      if (lines.some(line => has(line[key]))) cols.push({ key, title, fmt, cls });
    }
    if (shortlist) {
      column('decoration', 'Decoration', String, 'detail');
      column('packaging', 'Packaging', String, 'detail');
    }
    column('qty', 'Qty', qty.format, 'amount');
    if (order) {
      column('unit', 'Base / unit', money.format, 'amount');
      column('print', 'Customization / unit', money.format, 'amount');
      column('setup', 'One-time fee', money.format, 'amount');
    } else if (!shortlist) column('delivery', dateLabel, dateText, 'detail');
    if (!shortlist) column('amount', 'Total', money.format, 'amount');
    const head = el('thead');
    const headers = el('tr');
    for (const c of [{ title: 'Product', cls: 'identity' }, ...cols]) {
      const th = el('th', c.cls, c.title);
      th.scope = 'col';
      headers.append(th);
    }
    head.append(headers);
    const body = el('tbody');
    for (const line of lines) {
      const row = el('tr');
      const product = el('td', 'identity');
      const wrap = el('div', 'line');
      const shot = pictures(line, record, root);
      if (shot) wrap.append(shot);
      const identity = el('div');
      identity.append(el('strong', 'name', line.name));
      if (line.variant) identity.append(el('span', 'variant', line.variant));
      if ((order || shortlist) && line.spec) identity.append(el('span', 'spec', line.spec));
      if (order && line.delivery) identity.append(el('span', 'spec', dateLabel + ' · ' + dateText(line.delivery)));
      if (order && Array.isArray(line.parts) && line.parts.length > 1) {
        const breakdown = el('details', 'breakdown');
        breakdown.append(el('summary', '', 'Quantity breakdown'));
        const list = el('dl');
        line.parts.forEach(part => field(list, part.size, qty.format(part.qty)));
        breakdown.append(list);
        identity.append(breakdown);
      }
      wrap.append(identity);
      product.append(wrap);
      row.append(product);
      for (const c of cols) {
        const cell = el('td', c.cls, has(line[c.key]) ? c.fmt(line[c.key]) : '—');
        cell.setAttribute('data-title', c.title);
        row.append(cell);
      }
      body.append(row);
    }
    table.append(head, body);
    root.append(table);
    if (order && has(record.total)) {
      const totals = el('dl', 'totals');
      for (const [title, key] of [['Products', 'subtotal'], ['Customization', 'decorationTotal'], ['One-time fees', 'setupTotal'], ['Order total (' + record.currency + ')', 'total']]) {
        if (has(record[key])) field(totals, title, money.format(record[key]));
      }
      root.append(totals);
    }
  }

  function render(container, record, step) {
    const names = { showcase: 'Selected products', shortlist: 'Confirmed shortlist', mockups: 'Approved mockups', order: 'Purchase order', invoice: 'Awaiting invoice', summary: 'Order summary' };
    if (!Object.hasOwn(names, step)) step = 'summary';
    const currency = /^[A-Z]{3}$/.test(record.currency || '') ? record.currency : 'USD';
    const money = new Intl.NumberFormat('en-US', { style: 'currency', currency });
    const root = el('section', 'record');
    const heading = el('div', 'heading');
    heading.append(el('h2', 'title', names[step]), docs(record, step));
    root.append(heading);
    if (['summary', 'invoice', 'order'].includes(step)) summary(root, record, money, step);
    const lines = Array.isArray(record.lines) ? record.lines : [];
    if (step === 'mockups' && !fileUrl(record.designUrl) && !lines.some(line => pagesFor(line).length)) {
      root.append(el('p', 'note', 'No design files are available to view.'));
    } else if (lines.length) {
      if (step === 'showcase' || step === 'mockups') gallery(root, record, lines, step === 'mockups');
      else items(root, record, lines, money, step);
    }
    container.replaceChildren(root);
  }

  global.CyndiOffline = { render, pictures };
})(window);
