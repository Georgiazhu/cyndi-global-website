// Read-only project history shared by the client and staff project pages.
// The API filters prices, files and order details before sending a record.
(function (global) {
  'use strict';
  const doc = global.document;
  const qty = new Intl.NumberFormat('en-US');
  const day = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  const has = value => value !== undefined && value !== null && value !== '';
  const label = line => [line.name, line.variant].filter(Boolean).join(' · ');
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
    if (step !== 'invoice') addFile(files, record.designUrl, 'Mockups · PDF');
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

  function preview(line, record, root) {
    const src = fileUrl(line.previewUrl);
    if (!src) return null;
    const name = label(line);
    const button = el('button', 'picture');
    button.type = 'button';
    button.setAttribute('aria-label', 'Enlarge ' + name);
    button.setAttribute('aria-haspopup', 'dialog');
    const img = el('img');
    img.alt = name;
    img.loading = 'lazy';
    img.decoding = 'async';
    img.addEventListener('error', () => button.remove());
    img.src = src;
    button.append(img);
    button.addEventListener('click', function () {
      const dialog = el('dialog', 'zoom');
      dialog.setAttribute('aria-label', name);
      const bar = el('div', 'bar');
      const close = el('button', 'file', 'Close');
      close.type = 'button';
      close.addEventListener('click', () => dialog.close());
      bar.append(el('strong', 'name', name));
      designLink(bar, record, line);
      bar.append(close);
      const full = el('img');
      full.src = src;
      full.alt = name;
      dialog.append(bar, full);
      dialog.addEventListener('close', () => dialog.remove());
      dialog.addEventListener('click', event => {
        if (event.target === dialog) dialog.close();
      });
      root.append(dialog);
      dialog.showModal();
    });
    return button;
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
    const grid = el('div', 'grid');
    lines.forEach(line => {
      const item = el('article', 'product');
      const photo = preview(line, record, root);
      if (photo) item.append(photo);
      const caption = el('div', 'caption');
      caption.append(el('h3', 'name', line.name));
      if (line.variant) caption.append(el('p', 'variant', line.variant));
      const facts = el('dl', 'facts');
      if (mockups) {
        field(facts, 'Decoration', line.decoration);
        field(facts, 'Packaging', line.packaging);
      } else {
        field(facts, 'Specs', line.spec);
        if (has(line.qty)) field(facts, 'Quantity', qty.format(line.qty));
      }
      if (facts.childElementCount) caption.append(facts);
      designLink(caption, record, line);
      item.append(caption);
      grid.append(item);
    });
    root.append(grid);
  }

  function items(root, record, lines, money, step) {
    const order = step === 'order';
    const shortlist = step === 'shortlist';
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
    } else if (!shortlist) column('delivery', 'Est. warehouse arrival', arrival, 'detail');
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
      const shot = preview(line, record, root);
      if (shot) wrap.append(shot);
      const identity = el('div');
      identity.append(el('strong', 'name', line.name));
      if (line.variant) identity.append(el('span', 'variant', line.variant));
      if ((order || shortlist) && line.spec) identity.append(el('span', 'spec', line.spec));
      if (order && line.delivery) identity.append(el('span', 'spec', 'Est. warehouse arrival · ' + arrival(line.delivery)));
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
    if (step === 'mockups' && !fileUrl(record.designUrl) && !lines.some(line => fileUrl(line.previewUrl))) {
      root.append(el('p', 'note', 'No design files are available to view.'));
    } else if (lines.length) {
      if (step === 'showcase' || step === 'mockups') gallery(root, record, lines, step === 'mockups');
      else items(root, record, lines, money, step);
    }
    container.replaceChildren(root);
  }

  global.CyndiOffline = { render };
})(window);
