/*
 * SAMPLE DATA for ?preview=1 only. Loaded on demand by tabs-common.js / admin/project-tabs.js; nothing in the
 * normal pages loads this file. No network call is made; changes live in memory and vanish on reload.
 *
 *   ?preview=1&role=admin|designer|viewer   Portal role (client_admin / client_designer / client_viewer)
 *   ?preview=1&state=empty|slow|403|404|501|error   force a screen state for the list calls
 * The admin page (/admin/projects.html?preview=1) uses the Cyndi samples at the bottom.
 * Like the real server, price keys are removed from responses when the role has no price.view.
 * The Shortlist tab has no product picker (D41): "Add products" opens the Showcase page, which the preview never does.
 * The sample shapes are the real S3a endpoints' (functions/api/client/shortlist.js, selection.js, projects/:no/showcase.js; admin .../showcase, .../selection).
 */
(function (global) {
  'use strict';
  var qs = new URLSearchParams((global.location && global.location.search) || '');
  var role = (qs.get('role') || 'admin').toLowerCase();
  var forced = qs.get('state') || '';
  var CAPS = {
    admin: ['catalog.view', 'catalog.download', 'price.view', 'inventory.view', 'shortlist.view', 'project.create', 'selection.edit', 'selection.confirm', 'mockup.view', 'mockup.comment', 'asset.upload', 'mockup.approve', 'order.view', 'users.manage'],
    designer: ['mockup.view', 'mockup.comment', 'mockup.approve', 'asset.upload'],
    viewer: ['catalog.view', 'shortlist.view']
  };
  var caps = CAPS[role] || CAPS.admin;
  var has = function (c) { return caps.indexOf(c) >= 0; };
  var clone = function (x) { return JSON.parse(JSON.stringify(x)); };
  var NOW = function () { return new Date().toISOString().slice(0, 16); };
  var hashSeq = 0;
  var newHash = function () { hashSeq++; return ('0000000' + (0x1badc0de + hashSeq * 7919).toString(16)).slice(-8) + 'cafe'; };

  var COLORS = [{ id: 'black', name: 'Black', hex: '#111111' }, { id: 'navy', name: 'Navy', hex: '#1f2a44' }, { id: 'grey', name: 'Heather Grey', hex: '#9a9a9a' }], SIZES = ['S', 'M', 'L', 'XL'];
  // Shortlist lines are products and notes only; colour, size and quantity are chosen when an order is placed.
  function line(no, sku, name, note, notOffered) {
    var l = { lineNo: no, productId: 'p-' + sku, sku: sku, name: name, image: '', note: note };
    if (notOffered !== undefined) l.notOffered = notOffered;
    return l;
  }
  function sheetOf(revision, status, lines, extra) {
    var s = { revision: revision, status: status, contentHash: status === 'draft' ? newHash() : '5be0c7a1cafed00d' + '0000000000000000000000000000000000000000000000', confirmedAt: null, confirmedByName: null, lines: lines };
    return Object.assign(s, extra || {});
  }
  // ---------- client side sample ----------
  var DB = {
    shortlist: [
      { projectNo: 'PRJ-26-001', title: 'Q4 Onboarding Kit', phase: 'SHOWCASE', createdBy: 'Mia Chen', showcase: { status: 'published' }, sheet: sheetOf(1, 'draft', [
          line(1, 'CW-HOOD-01', 'Heavyweight Hoodie', 'Left chest logo', false),
          line(2, 'KP-CAP-02', 'Embroidered Cap', '', false)]) },
      { projectNo: 'PRJ-26-002', title: 'Global Sales Summit 2027', phase: 'SELECTION_CONFIRMED', createdBy: 'Daniel Wu', showcase: { status: 'published' }, sheet: sheetOf(2, 'confirmed', [
          line(1, 'BG-TP-12', 'Recycled Tote Bag', 'Pack flat'),
          line(2, 'BT-BTL-08', 'Insulated Bottle', 'Laser engraving')], { confirmedAt: '2026-11-18T14:30', confirmedByName: 'Fei Zhang', canReopen: true }) },
      { projectNo: 'PRJ-26-006', title: 'Spring Volunteer Day', phase: 'SHOWCASE', createdBy: 'Fei Zhang', showcase: { status: 'published' }, sheet: sheetOf(1, 'draft', [
          line(1, 'CW-HOOD-01', 'Heavyweight Hoodie', 'Back print', false),
          line(2, 'MG-ST-03', 'Steel Mug', '', true)]) },
      { projectNo: 'PRJ-26-007', title: 'Welcome Kit Refresh', phase: 'SHOWCASE', createdBy: 'Mia Chen', showcase: { status: 'published' }, sheet: sheetOf(1, 'draft', []) },
      { projectNo: 'PRJ-26-003', title: 'APAC Employee Care Package', phase: 'BRIEF', createdBy: 'Sofia Tan', showcase: null, sheet: null },
      { projectNo: 'PRJ-26-004', title: 'Brand Refresh Merch Drop', phase: 'BRIEF', createdBy: 'Mia Chen', showcase: null, sheet: null,
        legacyShortlist: [{ name: 'Organic Cotton Tee', sku: 'CW-TEE-04', image: '' }, { name: 'Recycled Tote Bag', sku: 'BG-TP-12', image: '' }] }
    ],
    // Mockups (one per product, D32). This is the SERVER view: todo items and files of a round in preparation (round null) exist here and are
    // removed by clientGroup() exactly like the real endpoint does. Rounds: a returned mockup keeps its files; a resubmit starts round + 1.
    mockups: [
      { projectNo: 'PRJ-26-002', name: 'Global Sales Summit 2027', phase: 'SELECTION_CONFIRMED', clientId: 1, selectionStatus: 'confirmed', selectionConfirmed: true, selectionOpen: false,
        items: [
          { id: 3001, productId: 'p1', productName: 'Recycled Tote Bag', sku: 'BG-TP-12', status: 'submitted', round: 2, submittedAt: '2026-11-24T10:05', note: '', contentHash: 'd00dfeed1234abcd', linesChanged: false,
            lines: [{ note: 'Pack flat' }], decision: null,
            files: [{ id: 30011, label: 'Tote front logo', contentType: 'image/png', size: 183400, round: 1, createdAt: '2026-11-20T08:00' }, { id: 30012, label: 'Tote front logo, bigger', contentType: 'image/png', size: 201000, round: 2, createdAt: '2026-11-24T10:00' }, { id: 30013, label: 'Tote back', contentType: 'image/webp', size: 98000, round: 2, createdAt: '2026-11-24T10:01' }],
            comments: [{ id: 1, author: 'Cyndi', side: 'cyndi', at: '2026-11-24T10:06', body: 'Logo enlarged by 15% as requested.' }, { id: 2, author: 'Fei Zhang', side: 'client', at: '2026-11-24T16:40', body: 'Looks good. Can we see the back in matte black?' }] },
          { id: 3002, productId: 'p2', productName: 'Insulated Bottle', sku: 'BT-BTL-08', status: 'returned', round: 1, submittedAt: '2026-11-20T08:00', note: '', contentHash: null, linesChanged: false,
            lines: [{ note: 'Laser engraving' }], decision: { by: 'Fei Zhang', at: '2026-11-21T09:00', reason: 'The engraving is too small. Please enlarge it.' },
            files: [{ id: 30021, label: 'Bottle engraving', contentType: 'image/png', size: 150000, round: 1, createdAt: '2026-11-20T07:50' }], comments: [] },
          { id: 3003, productId: 'p3', productName: 'Heavyweight Hoodie', sku: 'CW-HOOD-01', status: 'approved', round: 1, submittedAt: '2026-11-19T09:00', note: '', contentHash: 'a11ce0de5678abcd', linesChanged: false,
            lines: [{ note: 'Left chest logo' }], decision: { by: 'Fei Zhang', at: '2026-11-19T15:10', reason: null },
            // two design options in round 1; the client picked B
            options: [{ id: 601, label: 'A', description: 'White logo, left chest.', createdAt: '2026-11-19T08:50', files: [{ id: 30031, label: 'Hoodie chest logo', contentType: 'image/jpeg', size: 240000, round: 1, createdAt: '2026-11-19T08:50' }] },
              { id: 602, label: 'B', description: 'Tone-on-tone logo, left chest.', createdAt: '2026-11-19T08:55', files: [{ id: 30032, label: 'Hoodie chest logo, tone on tone', contentType: 'image/jpeg', size: 230000, round: 1, createdAt: '2026-11-19T08:55' }] }],
            pickedOptionId: 602, picked: { label: 'B', by: 'Fei Zhang', at: '2026-11-19T15:10' },
            files: [{ id: 30031, label: 'Hoodie chest logo', contentType: 'image/jpeg', size: 240000, round: 1, createdAt: '2026-11-19T08:50' }, { id: 30032, label: 'Hoodie chest logo, tone on tone', contentType: 'image/jpeg', size: 230000, round: 1, createdAt: '2026-11-19T08:55' }], comments: [] },
          { id: 3004, productId: 'p4', productName: 'Embroidered Cap', sku: 'KP-CAP-02', status: 'todo', round: 0, submittedAt: null, note: '', contentHash: null, linesChanged: false,
            lines: [{ note: '' }], decision: null, files: [{ id: 30041, label: 'Cap front (draft)', contentType: 'image/png', size: 90000, round: null, createdAt: '2026-11-25T09:00' }], comments: [] },
          { id: 3005, productId: 'p5', productName: 'Steel Mug', sku: 'MG-ST-03', status: 'void', round: 1, submittedAt: '2026-11-18T09:00', note: '', contentHash: null, linesChanged: false,
            lines: [], decision: null, files: [{ id: 30051, label: 'Mug wrap', contentType: 'image/png', size: 120000, round: 1, createdAt: '2026-11-18T08:50' }], comments: [] }],
        assets: [{ id: 901, name: 'hrt-logo-primary.png', contentType: 'image/png', by: 'Megan Fox', at: '2026-11-19T11:00', size: 183400 }, { id: 902, name: 'brand-guidelines.webp', contentType: 'image/webp', by: 'Mia Chen', at: '2026-11-19T11:05', size: 2410000 }] },
      { projectNo: 'PRJ-26-001', name: 'Q4 Onboarding Kit', phase: 'SELECTION_DRAFT', clientId: 1, selectionStatus: 'draft', selectionConfirmed: false, selectionOpen: false, items: [], assets: [] },
      { projectNo: 'PRJ-26-005', name: 'EMEA Client Gifts', phase: 'SELECTION_CONFIRMED', clientId: 1, selectionStatus: 'confirmed', selectionConfirmed: true, selectionOpen: false,
        items: [
          { id: 3101, productId: 'p6', productName: 'Insulated Bottle', sku: 'BT-BTL-08', status: 'todo', round: 0, submittedAt: null, note: '', contentHash: null, linesChanged: false, lines: [{ note: '' }], decision: null, files: [], comments: [] },
          { id: 3102, productId: 'p7', productName: 'Organic Cotton Tee', sku: 'CW-TEE-04', status: 'todo', round: 0, submittedAt: null, note: '', contentHash: null, linesChanged: false, lines: [{ note: '' }], decision: null, files: [], comments: [] }],
        assets: [] }
    ],
    // products of the sample Showcase (client colour / size options and the admin catalogue)
    showcase: [
      { sku: 'CW-HOOD-01', name: 'Heavyweight Hoodie', colors: COLORS, sizes: SIZES }, { sku: 'KP-CAP-02', name: 'Embroidered Cap', colors: COLORS.slice(0, 2), sizes: ['S', 'M'] },
      { sku: 'BT-BTL-08', name: 'Insulated Bottle', colors: COLORS.slice(0, 1), sizes: ['S'] }, { sku: 'BG-TP-12', name: 'Recycled Tote Bag', colors: COLORS.slice(0, 2), sizes: ['S'] }
    ]
  };

  // ---------- Cyndi (admin page) sample ----------
  var ADMIN = {
    // One Showcase list per project, no versions (D26): status draft | published.
    showcase: { status: 'published', publishedAt: '2026-11-08T12:00', items: [{ sku: 'CW-HOOD-01', name: 'Heavyweight Hoodie', note: 'Hero item' }, { sku: 'KP-CAP-02', name: 'Embroidered Cap', note: '' }, { sku: 'BT-BTL-08', name: 'Insulated Bottle', note: '' }] }
  };

  function strip(x) {
    if (has('price.view')) return x;
    if (Array.isArray(x)) return x.map(strip);
    if (x && typeof x === 'object') { var o = {}; Object.keys(x).forEach(function (k) { if (k !== 'unitPrice' && k !== 'lineTotal' && k !== 'total' && k !== 'priceSubtotal') o[k] = strip(x[k]); }); return o; }
    return x;
  }
  var forbid = function () { return { status: 403, data: { error: 'You do not have permission to do this', code: 'NO_CAPABILITY' } }; };
  var ok = function (d) { return { status: 200, data: d || { ok: true, preview: true } }; };
  function forcedList() {
    if (forced === 'empty') return { status: 200, data: { projects: [] } };
    if (forced === '403') return forbid();
    if (forced === '404') return { status: 404, data: {} };
    if (forced === '501') return { status: 501, data: {} };
    if (forced === 'error') return { status: 500, data: { error: 'Service error', code: 'SERVER_ERROR' } };
    return null;
  }
  function filterProjects(list, q) {
    var no = q.get('projectNo'), st = q.get('status');
    var out = clone(list).filter(function (p) { return !no || p.projectNo === no; });
    if (st) out.forEach(function (p) { if (p.sheet && p.sheet.status !== st) p.sheet = null; if (p.versions) p.versions = p.versions.filter(function (v) { return v.status === st; }); });
    if (st) out = out.filter(function (p) { return p.versions ? p.versions.length : !!p.sheet; });
    return out;
  }
  function findSheet(no) { var p = DB.shortlist.filter(function (x) { return x.projectNo === no; })[0]; return p; }
  // ---------- mockup store views: the same rules as functions/_lib/mockups.js (client never sees a todo or a file in preparation) ----------
  function findMockup(id) {
    for (var i = 0; i < DB.mockups.length; i++) for (var j = 0; j < DB.mockups[i].items.length; j++) if (String(DB.mockups[i].items[j].id) === String(id)) return [DB.mockups[i], DB.mockups[i].items[j]];
    return null;
  }
  function groupOf(g, admin, status) {
    var live = g.items.filter(function (m) { return m.status !== 'void'; });
    var view = function (m) {
      var v = clone(m);
      if (!admin) { v.files = v.files.filter(function (f) { return f.round != null; }); if (v.status !== 'submitted') v.contentHash = null; }
      return v;
    };
    var main = g.items.filter(function (m) { return m.status !== 'void' && (admin || m.status !== 'todo'); }).map(view);
    var removed = g.items.filter(function (m) { return m.status === 'void' && (admin || m.round >= 1); }).map(view);
    if (status) { main = main.filter(function (v) { return v.status === status; }); if (status !== 'void') removed = []; }
    var out = {
      project: { projectNo: g.projectNo, name: g.name, phase: g.phase }, selectionStatus: g.selectionStatus, selectionConfirmed: g.selectionConfirmed, selectionOpen: g.selectionOpen,
      progress: { ready: live.filter(function (m) { return m.status === 'submitted' || m.status === 'approved' || m.status === 'returned'; }).length, total: live.length },
      mockups: main, removed: removed, assets: clone(g.assets)
    };
    if (admin) out.project.clientId = g.clientId;
    return out;
  }
  function todoItems() {
    var out = [];
    DB.mockups.forEach(function (g) { g.items.forEach(function (m) { if (m.status === 'todo' || m.status === 'returned') out.push({ mockupId: m.id, projectNo: g.projectNo, projectName: g.name, clientId: g.clientId, clientName: 'HRT (sample)', productId: m.productId, productName: m.productName, sku: m.sku, status: m.status, round: m.round, waitingSince: m.status === 'returned' && m.decision ? m.decision.at : '2026-11-25T09:00', returnReason: m.status === 'returned' && m.decision ? m.decision.reason : null, selectionOpen: !g.selectionConfirmed }); }); });
    return out;
  }

  function route(method, url, body) {
    var u = new URL(url, 'http://preview.local'), path = u.pathname, q = u.searchParams, m;
    // --- portal reads ---
    if (path === '/api/client/me' && method === 'GET') {
      if (forced === '404' || forced === '501') return { status: forced === '404' ? 404 : 501, data: {} };
      return ok({ user: { displayName: 'Preview user', email: 'preview@example.test' }, role: 'client_' + role, roleLabel: 'Preview ' + role, capabilities: caps.slice().sort(), client: { code: 'HRT', name: 'HRT (sample)' }, shared: false, mustChangePassword: false });
    }
    if (path === '/api/client/inventory' && method === 'GET') {
      if (!has('inventory.view')) return forbid();
      if (forced === 'error') return { status: 500, data: { error: 'Could not load your inventory', code: 'SERVER_ERROR' } };
      // the real shape (functions/_lib/stock-receipts.js clientInventory): no damaged, short or over numbers, no history, no money
      return ok(forced === 'empty' ? { stock: [] } : {
        stock: [
          { productId: 'hoodie', sku: 'CW-HOOD-01-BLK-M', name: 'Heavyweight Hoodie', colour: 'Black', size: 'M', image: '', inStock: 480, reserved: 0, onTheWay: 0 },
          { productId: 'cap', sku: 'KP-CAP-02-OS', name: 'Embroidered Cap', colour: 'Navy', size: 'OS', image: '', inStock: 90, reserved: 12, onTheWay: 0 },
          { productId: 'tote', sku: null, name: 'Recycled Tote Bag', colour: 'Natural', size: 'OS', image: '', inStock: 0, reserved: 0, onTheWay: 320 },
        ],
      });
    }
    if (path === '/api/portal/portals/' || path === '/api/portal/portals') {
      // personal-links campaigns (sample data, in memory): the real shapes of functions/api/portal/portals.js
      if (!has('redemption.manage')) return forbid();
      var camp = { id: 'PT-sample01', customerId: '1', name: 'Spring thank-you gifts', type: 'PERSONAL_LINK', status: 'ACTIVE', customTitle: 'A gift for you', customDescription: '', requiresApproval: true,
        maxTotalOrders: null, endsAt: '2026-12-31T23:59:59.999Z', endsOn: '2026-12-31', ended: false, inviteNote: 'Thank you for a great year.', signoff: 'The HRT People Team', maxUnitsPerPerson: 3, countries: null,
        inviteCount: 5, redeemedCount: 3, pendingCount: 1, sentCount: 4, failedCount: 1, shippedCount: 2, deliveredCount: 0, created: '2026-11-20', items: [{ productId: 'hoodie', maxQty: 2, sortOrder: 0 }] };
      // public link campaign (sample data): the real shapes of listPortals / getPortal / campaignCounters / listRequestsPage
      var openCamp = { id: 'PT-sample02', customerId: '1', name: 'Open day swag', type: 'OPEN_PORTAL', status: 'ACTIVE', customTitle: 'Pick your gift', customDescription: '', requiresApproval: true,
        captchaRequired: true, maxTotalOrders: 200, maxTotalUnits: 500, maxUnitsPerOrder: 5, holdDays: 7, notifyOnRequest: true, endsAt: '2026-12-31T23:59:59.999Z', endsOn: '2026-12-31', ended: false,
        inviteNote: '', signoff: '', maxUnitsPerPerson: 5, countries: null, inviteCount: 0, redeemedCount: 0, pendingCount: 2, requestCount: 5, withCyndiCount: 1, shippedCount: 1, unitsUsed: 9, created: '2026-11-25', openLink: '/redeem/?open=sampletoken0001', items: [{ productId: 'hoodie', maxQty: 2, sortOrder: 0 }] };
      var oldCamp = Object.assign({}, camp, { id: 'PT-sample03', name: 'Summer pilot', status: 'CLOSED', endsAt: null, endsOn: '', requiresApproval: false, maxUnitsPerPerson: null, inviteCount: 8, sentCount: 8, redeemedCount: 6, pendingCount: 0, failedCount: 0, shippedCount: 6, created: '2026-06-01' });
      var oldOpen = Object.assign({}, openCamp, { id: 'PT-sample04', name: 'Launch event', status: 'CLOSED', endsAt: null, endsOn: '', maxTotalUnits: null, pendingCount: 0, requestCount: 12, withCyndiCount: 0, shippedCount: 11, unitsUsed: 30, created: '2026-05-10', openLink: undefined });
      var openCounters = { received: 5, actionNeeded: 2, pendingCyndi: 1, shipped: 1, delivered: 0, closed: 1, notApproved: 0, expired: 1, cancelled: 0, ordersUsed: 4, maxTotalOrders: 200, unitsUsed: 9, maxTotalUnits: 500, daysLeft: 30 };
      var openRequests = [
        { orderNo: 'RDM-00031', created: '2026-12-01', name: 'Eli Sample', email: 'eli@example.test', statusWord: 'Action needed', state: 'awaiting_approval', expiresAt: '2026-12-08T10:00:00Z', shipping: { address1: '2 Sample Road', city: 'Springfield', countryCode: 'US', postalCode: '12345' }, items: [{ name: 'Heavyweight Hoodie', color: 'Black', size: 'M', qty: 2 }] },
        { orderNo: 'RDM-00032', created: '2026-12-01', name: 'Fay Sample', email: 'fay@example.test', statusWord: 'Action needed', state: 'awaiting_approval', expiresAt: '2026-12-08T11:00:00Z', shipping: { address1: '3 Sample Road', city: 'Springfield', countryCode: 'US', postalCode: '12345' }, items: [{ name: 'Heavyweight Hoodie', color: 'Black', size: 'L', qty: 1 }] },
        { orderNo: 'RDM-00030', created: '2026-11-28', name: 'Gus Sample', email: 'gus@example.test', statusWord: 'Shipped', state: 'shipped', shipping: { city: 'Springfield', countryCode: 'US' }, items: [{ name: 'Heavyweight Hoodie', color: 'Black', size: 'M', qty: 1 }] },
      ];
      var people = [
        { id: 'IN-1', name: 'Ann Sample', email: 'ann@example.test', word: 'Action needed', linkState: 'redeemed', emailStatus: 'SENT', emailSentAt: '2026-11-21T09:00:00Z', sendCount: 1, remindCount: 0, redeemed: true, redeemedAt: '2026-11-22T10:00:00Z', orderId: 'RDM-00021', order: { orderNo: 'RDM-00021', status: 'pending', approvalStatus: 'PENDING', units: 2, carrier: '', trackingNo: '', trackingUrl: '' }, isTest: false },
        { id: 'IN-2', name: 'Bob Sample', email: 'bob@example.test', word: 'Shipped', linkState: 'redeemed', emailStatus: 'SENT', emailSentAt: '2026-11-21T09:00:00Z', sendCount: 1, remindCount: 0, redeemed: true, redeemedAt: '2026-11-22T11:00:00Z', orderId: 'RDM-00022', order: { orderNo: 'RDM-00022', status: 'shipped', approvalStatus: 'APPROVED', units: 1, carrier: 'SampleCarrier', trackingNo: 'TRK100', trackingUrl: 'https://track.example.test/TRK100' }, isTest: false },
        { id: 'IN-3', name: 'Cy Sample', email: 'cy@example.test', word: 'Waiting for recipient', linkState: 'sent', emailStatus: 'SENT', emailSentAt: '2026-11-21T09:00:00Z', sendCount: 1, remindCount: 0, redeemed: false, orderId: '', order: null, isTest: false },
        { id: 'IN-4', name: 'Di Sample', email: 'di@example.test', word: 'Not sent', linkState: 'not_sent', emailStatus: 'PENDING', emailSentAt: null, sendCount: 0, remindCount: 0, redeemed: false, orderId: '', order: null, isTest: false },
      ];
      if (method === 'GET') {
        var qp = q.get('portalId');
        var out = { portals: [oldCamp, camp, oldOpen, openCamp], products: [{ id: 'hoodie', sku: 'CW-HOOD-01', name: 'Heavyweight Hoodie', image: '', category: 'Apparel' }], countries: [{ code: 'US', name: 'United States' }, { code: 'GB', name: 'United Kingdom' }],
          pending: has('redemption.approve') ? [{ orderNo: 'RDM-00021', portalId: camp.id, name: 'Ann Sample', created: '2026-11-22', expiresAt: '2026-12-06T10:00:00Z', shipping: { city: 'Springfield', countryCode: 'US', address1: '1 Sample Street' }, items: [{ name: 'Heavyweight Hoodie', color: 'Black', size: 'M', qty: 2 }] }] : [],
          canApprove: has('redemption.approve'), mailConfigured: true, memberEmail: 'preview@example.test', captchaConfigured: false, invites: null, invitesTotal: 0, summary: null, portal: null };
        var orderedSample = { approvalRequired: true, totals: { waiting: 1, approved: 3, shipped: 2, total: 6 }, products: [{ productId: 'hoodie', name: 'Heavyweight Hoodie', sku: 'CW-HOOD-01', image: '', totals: { waiting: 1, approved: 3, shipped: 2, total: 6 }, rows: [{ colorName: 'Black', colorHex: '#000000', size: 'M', waiting: 1, approved: 2, shipped: 2, total: 5 }, { colorName: 'Black', colorHex: '#000000', size: 'L', waiting: 0, approved: 1, shipped: 0, total: 1 }] }] };
        if (qp === openCamp.id) { out.portal = openCamp; out.counters = openCounters; out.orderedItems = orderedSample; return ok(out); }
        if (qp) { out.portal = camp; var fl = q.get('filter') || ''; var shown = people.filter(function (x) { return !fl || (fl === 'notsent' && x.word === 'Not sent') || (fl === 'notordered' && (x.word === 'Not sent' || x.word === 'Waiting for recipient')) || (fl === 'needs' && x.word === 'Action needed') || (fl === 'ordered' && x.redeemed); }); out.invites = shown; out.invitesTotal = shown.length; out.orderedItems = orderedSample; out.summary = { people: 4, notSent: 1, waiting: 1, actionNeeded: 1, pendingCyndi: 0, shipped: 1, delivered: 0, closed: 0, ordered: 2, notOrdered: 2, canRemind: 0 };
          out.stockCheck = has('inventory.view') ? [{ productId: 'hoodie', name: 'Heavyweight Hoodie', variants: 3, withStockRow: 3, inStock: 2, units: 480 }] : null; }
        return ok(out);
      }
      if (method === 'POST' && body && body.action === 'listRequests') {
        if (!has('redemption.approve')) return forbid();
        return ok({ requests: openRequests, total: openRequests.length, offset: 0, limit: 25 });
      }
      if (method === 'POST' && body && body.action === 'reviewBulk') {
        if (!has('redemption.approve')) return forbid();
        var nos = body.orderNos || [];
        return ok({ ok: true, approved: body.decision === 'APPROVE' ? nos.length : 0, rejected: body.decision === 'REJECT' ? nos.length : 0, failed: [], results: nos.map(function (o) { return { orderNo: o, ok: true }; }) });
      }
      if (method === 'POST' && body && body.action === 'createPortal') return ok({ ok: true, portalId: openCamp.id, type: 'OPEN_PORTAL', status: 'DRAFT' });
      if (method === 'POST' && body && body.action === 'importInvites') return ok({ ok: true, dryRun: !!body.dryRun, total: (body.invites || []).length, ready: (body.invites || []).length, invalid: 0, duplicates: 0, skipped: 0, problems: [], added: body.dryRun ? 0 : (body.invites || []).length });
      if (method === 'POST' && body && body.action === 'issuePreview') return ok({ ok: true, previewLink: '/redeem/?preview=' + new Array(65).join('a'), expiresAt: '2027-01-01T00:00:00.000Z' });
      if (method === 'POST' && body && body.action === 'sendPreview') return ok({ ok: true, sent: true, sentTo: 'preview@example.test' });
      if (method === 'POST') return ok({ ok: true, sent: 0, failed: 0, remaining: 0, rejected: 0, status: 'ACTIVE', portalId: camp.id });
      return { status: 404, data: {} };
    }
    if (path === '/api/portal/shipping-orders') {
      if (!has('inventory.view')) return forbid();
      if (method === 'GET' && q.get('orderNo')) {
        return ok({ order: { orderNo: q.get('orderNo'), created: '2026-11-20', status: 'processing', statusWord: 'Pending Cyndi', units: 12, to: { name: 'Sample Recipient', city: 'Springfield', country: 'US' }, reference: '', shipment: null,
          destination: { name: 'Sample Recipient', phone: '+1 555 0100', countryCode: 'US', state: '', city: 'Springfield', postalCode: '', address1: '1 Sample Street', address2: '', reference: '', note: '' },
          lines: [{ name: 'Heavyweight Hoodie', sku: 'CW-HOOD-01', colorName: 'Black', colorHex: '#000', image: '', size: 'M', quantity: 12 }], editedByCyndi: false } });
      }
      if (method === 'GET') {
        return ok({ stock: [{ productId: 'hoodie', name: 'Heavyweight Hoodie', sku: 'CW-HOOD-01', image: '', variants: [{ colorId: 'blk', colorName: 'Black', colorHex: '#000', image: '', size: 'M', available: 480 }, { colorId: 'blk', colorName: 'Black', colorHex: '#000', image: '', size: 'L', available: 120 }] }, { productId: 'cap', name: 'Embroidered Cap', sku: 'KP-CAP-02', image: '', variants: [{ colorId: 'nvy', colorName: 'Navy', colorHex: '#1E3A5F', image: '', size: 'OS', available: 90 }] }],
          orders: [{ orderNo: 'RDM-00007', created: '2026-11-20', status: 'processing', statusWord: 'Pending Cyndi', units: 12, to: { name: 'Sample Recipient', city: 'Springfield', country: 'US' }, reference: '', shipment: null },
            { orderNo: 'RDM-00006', created: '2026-11-18', status: 'shipped', statusWord: 'Shipped', units: 6, to: { name: 'Sample Recipient', city: 'Springfield', country: 'US' }, reference: '', shipment: { carrier: 'Sample Carrier', trackingNo: 'TRK0006', trackingUrl: '' } },
            { orderNo: 'RDM-00005', created: '2026-11-10', status: 'delivered', statusWord: 'Delivered', units: 3, to: { name: 'Sample Recipient', city: 'Springfield', country: 'US' }, reference: '', shipment: { carrier: 'Sample Carrier', trackingNo: 'TRK0005', trackingUrl: '' } }],
          countries: [{ code: 'US', name: 'United States' }, { code: 'GB', name: 'United Kingdom' }], limits: { maxLines: 300, maxUnits: 200000 }, canCancel: true });
      }
      if (method === 'POST' && body && body.action === 'preview') return ok({ ok: true, lines: (body.lines || []).map(function (l, i) { return { n: i + 1, productId: l.productId, colorId: l.colorId, size: l.size, name: 'Heavyweight Hoodie', colorName: 'Black', colorHex: '#000', image: '', quantity: l.quantity, available: 480, status: 'ok' }; }), units: (body.lines || []).reduce(function (a, l) { return a + l.quantity; }, 0), lineCount: (body.lines || []).length, warnings: [], shortages: [] });
      if (method === 'POST' && body && body.action === 'create') return ok({ ok: true, replayed: false, orderNo: 'RDM-00008', status: 'processing', statusWord: 'Pending Cyndi', units: 1 });
      if (method === 'POST' && body && body.action === 'cancel') return ok({ ok: true, orderNo: body.orderNo, status: 'cancelled', statusWord: 'Closed' });
      return { status: 404, data: {} };
    }
    if (path === '/api/client/shortlist' && method === 'GET') { if (!has('shortlist.view')) return forbid(); return forcedList() || ok(strip({ projects: filterProjects(DB.shortlist, q) })); }
    if (path === '/api/client/mockups' && method === 'GET') {
      if (!has('mockup.view')) return forbid();
      var f = forcedList(); if (f) return f.status === 200 ? ok({ groups: [], truncated: false }) : f;
      var noQ = q.get('projectNo'), stQ = q.get('status');
      var groups = DB.mockups.filter(function (g) { return !noQ || g.projectNo === noQ; }).map(function (g) { return groupOf(g, false, stQ); });
      if (noQ && !groups.length) return { status: 404, data: { error: 'Project not found', code: 'NOT_FOUND' } };
      var data = { groups: groups, truncated: false };
      if (has('mockup.approve')) { var pend = 0; DB.mockups.forEach(function (g) { g.items.forEach(function (m) { if (m.status === 'submitted') pend++; }); }); data.counts = { toReview: pend }; }
      return ok(data);
    }
    // --- portal writes (in memory) ---
    if ((m = path.match(/^\/api\/client\/projects\/([^/]+)\/showcase$/)) && method === 'GET') {
      // options for the colour / size selects (real answer: items of the published Showcase list)
      if (!has('shortlist.view') || !has('catalog.view')) return forbid();
      var sp0 = findSheet(decodeURIComponent(m[1]));
      if (!sp0) return { status: 404, data: { error: 'Not found', code: 'NOT_FOUND' } };
      if (!sp0.showcase) return { status: 404, data: { error: 'Cyndi has not published a Showcase for this project yet', code: 'NO_PUBLISHED_SHOWCASE' } };
      return ok({ project: { projectNo: sp0.projectNo, title: sp0.title, phase: sp0.phase }, showcase: { status: 'published' }, sheet: sp0.sheet ? { status: sp0.sheet.status, revision: sp0.sheet.revision } : null,
        items: DB.showcase.map(function (x, i) { return { productId: 'p-' + x.sku, sku: x.sku, name: x.name, image: '', note: '', sort: i, colors: clone(x.colors), sizes: x.sizes.slice() }; }) });
    }
    if ((m = path.match(/^\/api\/client\/projects\/([^/]+)\/selection(\/confirm|\/reopen)?$/))) {
      var p = findSheet(decodeURIComponent(m[1]));
      if (!p) return { status: 404, data: { error: 'Not found', code: 'NOT_FOUND' } };
      var cur = p.sheet; // ONE sheet per project (D27)
      var stale = function () { return { status: 409, data: { error: 'The selection sheet changed, please reload', code: 'STALE_VERSION', currentRevision: cur ? cur.revision : 1 } }; };
      if (m[2] === '/confirm') {
        if (!has('selection.confirm')) return forbid();
        if (!cur || cur.status !== 'draft') return { status: 409, data: { error: 'The selection is not a draft', code: 'NOT_DRAFT' } };
        if (body.revision !== cur.revision || body.contentHash !== cur.contentHash) return stale();
        if (!cur.lines.length) return { status: 409, data: { error: 'The selection is empty', code: 'EMPTY_SHEET' } };
        var off = cur.lines.filter(function (l) { return l.notOffered; });
        if (off.length) return { status: 409, data: { error: 'Some products are no longer in the Showcase', code: 'LINE_NOT_OFFERED', lineNos: off.map(function (l) { return l.lineNo; }) } };
        cur.status = 'confirmed'; cur.revision += 1; cur.confirmedAt = NOW(); cur.confirmedByName = 'You (preview)'; cur.canReopen = true;
        cur.lines.forEach(function (l) { delete l.notOffered; }); p.phase = 'SELECTION_CONFIRMED'; return ok();
      }
      if (m[2] === '/reopen') {
        if (!has('selection.edit')) return forbid();
        if (!cur || cur.status !== 'confirmed') return { status: 409, data: { error: 'The selection is already a draft', code: 'DRAFT_EXISTS' } };
        if (body.revision !== cur.revision) return stale();
        cur.status = 'draft'; cur.revision += 1; cur.confirmedAt = null; cur.confirmedByName = null; cur.contentHash = newHash();
        cur.lines.forEach(function (l) { l.notOffered = false; }); p.phase = 'SHOWCASE'; return ok();
      }
      if (method === 'PUT') {
        if (!has('selection.edit')) return forbid();
        if (!cur || cur.status !== 'draft') return { status: 409, data: { error: 'The selection is confirmed; reopen it to change it', code: 'NOT_DRAFT' } };
        if (body.revision !== cur.revision) return stale();
        var applied = 0;
        for (var k = 0; k < (body.lines || []).length; k++) {
          var op = body.lines[k], at = -1;
          for (var q = 0; q < cur.lines.length; q++) if (cur.lines[q].lineNo === op.lineNo) at = q;
          if (at < 0) return { status: 404, data: { error: 'Line not found', code: 'NOT_FOUND', applied: applied, failedIndex: k } };
          if (op.op === 'remove') cur.lines.splice(at, 1);
          else {
            if (op.note !== undefined) cur.lines[at].note = op.note;
          }
          applied++;
        }
        cur.contentHash = newHash(); return ok({ ok: true, applied: applied, sheet: clone(cur) });
      }
    }
    if ((m = path.match(/^\/api\/client\/mockups\/([^/]+)\/(approve|pick|unapprove|return|comments)$/)) && method === 'POST') {
      var hit = findMockup(decodeURIComponent(m[1]));
      if (!hit || hit[1].status === 'todo') return { status: 404, data: { error: 'Not found', code: 'NOT_FOUND' } };
      var g = hit[0], v = hit[1];
      if (m[2] === 'comments') {
        if (!has('mockup.comment')) return forbid();
        if (!String(body.body || '').trim()) return { status: 400, data: { error: 'Comment is empty', code: 'INVALID_INPUT', field: 'body' } };
        v.comments.push({ id: Date.now(), author: 'You (preview)', side: 'client', at: NOW(), body: body.body }); return ok();
      }
      if (!has('mockup.approve')) return forbid();
      if (!g.selectionConfirmed) return { status: 409, data: { error: 'The selection is not confirmed', code: 'GATE1_NOT_CONFIRMED' } };
      var opts = v.options || [];
      if (m[2] === 'unapprove') {
        if (v.status !== 'approved') return { status: 409, data: { error: 'Only an approved design can be taken back', code: 'WRONG_STATUS' } };
        v.status = 'submitted'; v.decision = null; g.phase = 'SELECTION_CONFIRMED';
        return ok({ ok: true, gate2: { ok: false }, project: { phase: g.phase } });
      }
      if (m[2] === 'pick') {
        if (v.status !== 'submitted' && v.status !== 'approved') return { status: 409, data: { error: 'Only a submitted design can be picked', code: 'WRONG_STATUS' } };
        var chosen1 = opts.filter(function (o) { return String(o.id) === String(body.optionId); })[0];
        if (!chosen1) return { status: 400, data: { error: 'Pick one of the design options', code: 'INVALID_INPUT', field: 'optionId' } };
        v.pickedOptionId = chosen1.id; v.picked = { label: chosen1.label, by: 'You (preview)', at: NOW() };
        v.status = 'submitted'; v.decision = null; g.phase = 'SELECTION_CONFIRMED';
        return ok({ ok: true, gate2: { ok: false }, project: { phase: g.phase }, mockup: { status: 'submitted', pickedOptionId: chosen1.id } });
      }
      if (v.status !== 'submitted') return { status: 409, data: { error: 'Only a submitted design can be decided', code: 'WRONG_STATUS' } };
      if (body.round !== v.round || (m[2] === 'approve' && body.contentHash !== v.contentHash)) return { status: 409, data: { error: 'Content changed', code: 'STALE_VERSION', currentRound: v.round } };
      if (m[2] === 'return' && !String(body.reason || '').trim()) return { status: 400, data: { error: 'A reason is required', code: 'INVALID_INPUT', field: 'reason' } };
      if (m[2] === 'approve' && opts.length > 1 && v.pickedOptionId == null) return { status: 400, data: { error: 'Pick an option first', code: 'OPTION_REQUIRED' } };
      v.status = m[2] === 'approve' ? 'approved' : 'returned';
      v.decision = { by: 'You (preview)', at: NOW(), reason: m[2] === 'return' ? String(body.reason).trim() : null };
      var allDone = g.items.filter(function (x) { return x.status !== 'void'; }).every(function (x) { return x.status === 'approved'; });
      if (allDone) g.phase = 'MOCKUP_APPROVED';
      return ok({ ok: true, gate2: { ok: allDone }, project: { phase: g.phase } });
    }
    if ((m = path.match(/^\/api\/client\/projects\/([^/]+)\/assets$/)) && method === 'POST') {
      if (!has('asset.upload')) return forbid();
      var pr = DB.mockups.filter(function (x) { return x.projectNo === decodeURIComponent(m[1]); })[0];
      if (!pr) return { status: 404, data: { error: 'Not found', code: 'NOT_FOUND' } };
      var file = body && body.get ? body.get('file') : null;
      pr.assets.push({ id: Date.now(), name: (file && file.name) || 'upload.png', contentType: (file && file.type) || 'image/png', by: 'You (preview)', at: NOW(), size: (file && file.size) || 0 }); return ok();
    }
    // --- Cyndi (admin page) ---
    if ((m = path.match(/^\/api\/admin\/projects\/([^/]+)\/(showcase|selection|mockups)$/)) && method === 'GET') {
      var no = decodeURIComponent(m[1]);
      var fl = forcedList(); if (fl) return fl;
      if (m[2] === 'showcase') return ok({ project: { projectNo: no, title: 'Sample project', phase: 'SHOWCASE' }, hasLegacyShortlist: true, sheet: null, showcase: { status: ADMIN.showcase.status, publishedAt: ADMIN.showcase.publishedAt, updatedAt: ADMIN.showcase.publishedAt }, items: clone(ADMIN.showcase.items).map(function (x, i) { x.productId = 'p-' + x.sku; x.sort = i; return x; }) });
      if (m[2] === 'selection') { var sp = findSheet(no) || findSheet('PRJ-26-002'); return ok({ project: { projectNo: no, title: sp.title, phase: sp.phase }, showcase: sp.showcase, sheet: clone(sp.sheet) }); }
      return { status: 404, data: {} }; // mockups: see GET /api/admin/mockups?projectNo=
    }
    if (path === '/api/admin/shortlists' && method === 'GET') { return forcedList() || ok({ projects: clone(DB.shortlist) }); }
    // Cyndi side of the mockup step (real paths): list of one project, to do list, ensure, upload, remove, submit. There is no approve or return.
    if (path === '/api/admin/mockups' && method === 'GET') {
      var fa = forcedList(); if (fa) return fa.status === 200 ? ok({ groups: [], truncated: false }) : fa;
      var ag = DB.mockups.filter(function (x) { return x.projectNo === q.get('projectNo'); })[0];
      if (!ag) return { status: 404, data: { error: 'Project not found', code: 'NOT_FOUND' } };
      return ok({ groups: [groupOf(ag, true, q.get('status'))], truncated: false, counts: { toReview: ag.items.filter(function (x) { return x.status === 'submitted'; }).length } });
    }
    if (path === '/api/admin/mockup-todos' && method === 'GET') {
      var ft = forcedList(); if (ft) return ft.status === 200 ? ok({ items: [], counts: { mockups: 0, projects: 0 } }) : ft;
      var items = todoItems();
      var counts = { mockups: items.length, projects: items.reduce(function (a, x) { return a.indexOf(x.projectNo) < 0 ? a.concat(x.projectNo) : a; }, []).length };
      return ok(q.get('countOnly') === '1' ? { counts: counts } : { items: items, counts: counts });
    }
    if (path === '/api/admin/mockups/ensure' && method === 'POST') {
      var eg = DB.mockups.filter(function (x) { return x.projectNo === (body && body.projectNo); })[0];
      if (!eg) return { status: 404, data: { error: 'Project not found', code: 'NOT_FOUND' } };
      if (!eg.selectionConfirmed) return { status: 409, data: { error: 'The selection is not confirmed', code: 'GATE1_NOT_CONFIRMED' } };
      return ok({ ok: true, created: 0, revived: 0, voided: 0, kept: eg.items.length, phase: eg.phase });
    }
    if ((m = path.match(/^\/api\/admin\/mockups\/(\d+)\/(files|submit)$/))) {
      var ah = findMockup(m[1]);
      if (!ah) return { status: 404, data: { error: 'Not found', code: 'NOT_FOUND' } };
      var ag2 = ah[0], am = ah[1];
      if (!ag2.selectionConfirmed) return { status: 409, data: { error: 'The selection is not confirmed', code: 'GATE1_NOT_CONFIRMED' } };
      if (am.status === 'void') return { status: 409, data: { error: 'This product is no longer in the selection', code: 'MOCKUP_VOID' } };
      if (am.status !== 'todo' && am.status !== 'returned') return { status: 409, data: { error: 'Only a new or returned mockup can change', code: 'WRONG_STATUS' } };
      if (m[2] === 'files' && method === 'POST') {
        var fo = body && body.get ? body.get('file') : null;
        am.files.push({ id: Date.now(), label: (body && body.get && body.get('label')) || (fo && fo.name) || 'file', contentType: (fo && fo.type) || 'image/png', size: (fo && fo.size) || 0, round: null, createdAt: NOW() }); return ok();
      }
      if (m[2] === 'files' && method === 'DELETE') { var fid = q.get('fileId'); am.files = am.files.filter(function (x) { return String(x.id) !== String(fid) || x.round != null; }); return ok({ ok: true, deleted: true }); }
      if (m[2] === 'submit' && method === 'POST') {
        if (!am.files.some(function (x) { return x.round == null; })) return { status: 409, data: { error: 'Upload at least one file first', code: 'NO_FILES' } };
        am.round += 1; am.files.forEach(function (x) { if (x.round == null) x.round = am.round; });
        am.status = 'submitted'; am.submittedAt = NOW(); am.decision = null; am.contentHash = newHash(); return ok();
      }
    }
    if ((m = path.match(/^\/api\/admin\/projects\/([^/]+)\/showcase\/(publish|unpublish|items|from-legacy)(?:\/([^/]+))?$/)) && method !== 'GET') {
      var sc = ADMIN.showcase;
      if (m[2] === 'publish') { if (!sc.items.length) return { status: 409, data: { error: 'Add at least one product before publishing', code: 'EMPTY_SHOWCASE' } }; sc.status = 'published'; sc.publishedAt = NOW(); return ok(); }
      if (m[2] === 'unpublish') { sc.status = 'draft'; return ok(); }
      if (m[2] === 'from-legacy') { return ok(); }
      if (method === 'DELETE') { var gone = decodeURIComponent(m[3] || ''); sc.items = sc.items.filter(function (x) { return x.sku !== gone; }); return ok(); }
      sc.items = (body && body.items || []).map(function (x) { var known = DB.showcase.filter(function (p) { return p.sku === x.sku; })[0]; return { sku: x.sku, name: known ? known.name : x.sku, note: x.note || '' }; }); return ok();
    }
    return { status: 404, data: {} };
  }

  global.CyndiPreview = {
    role: role,
    handle: function (method, url, body) {
      var r = route(method, url, body);
      if (forced !== 'slow') return r;
      return new Promise(function (resolve) { setTimeout(function () { resolve(r); }, 1500); });
    }
  };
})(window);
