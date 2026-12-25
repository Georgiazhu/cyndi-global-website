/* The session endpoints select the company and fields. No user-supplied URL, mutation,
   recipient data, arbitrary history text, or persisted answer is used here. */
(function (global) {
  'use strict';
  const projects = '/api/client/projects', inventory = '/api/client/inventory';
  const shipping = '/api/portal/shipping-orders', dashboard = '/api/portal/dashboard/';
  const root = '/portal/dashboard/';
  const list = value => Array.isArray(value) ? value : [];
  const value = n => n !== null && n !== '' && Number.isFinite(Number(n));
  const fmt = n => value(n) ? Number(n).toLocaleString('en-US') : '—';
  const safe = s => typeof s === 'string' && !/@|https?:|[<>]/i.test(s) ? s.replace(/[\x00-\x1f]+/g, ' ').slice(0, 95).trim() : '';
  const date = s => typeof s === 'string' && /^\d{4}-\d\d-\d\d/.test(s) ? s.slice(0, 10) : '';
  const join = a => a.filter(Boolean).join(' · ');
  const link = (label, search) => ({ label, href: root + search });
  const projectLink = (id, step) => link(id, '?project=' + encodeURIComponent(id) + (step ? '&step=' + step : ''));
  const pNo = /^PRJ-\d{2}-\d{3,12}$/, oNo = /^ORD-\d{2}-\d{3,12}-\d{2,12}$/, rNo = /^RDM-\d{4,16}$/;
  const code = /\b(?:PRJ-\d{2}-\d{3,12}|ORD-\d{2}-\d{3,12}-\d{2,12}|RDM-\d{4,16}|(?:SHOWCASE|SC)-[A-Z0-9-]{2,40})\b/ig;
  const words = s => String(s || '').toLowerCase().replace(/['’]s\b/g, '').replace(/t[ -]?shirts?\b/g, 'tshirt')
    .replace(/\bgrey\b/g, 'gray').replace(/\bxxl\b/g, '2xl').match(/[a-z0-9]+/g) || [];
  const skip = new Set(words('a an the for from about all and or but is am are be as at that this these those our my we me their your i us there can could would you what whats where how which when why who has have had did does do it its to with of on in by yet still already out today right now current currently left remaining any available availability my stock stocked inventory reserved incoming on hand way sell warehouse item items product products piece pieces unit units pcs total show tell list check give get find need want like please help see sizes size color colour colors colours sku many much quantity quantities qty number count detail details update updates status order orders ordered latest recent purchase project projects cost price pricing amount quote payment paid delivery delivered arrive arrival expected due eta shipping shipments shipment shipped ship track tracking progress received production transit pending status action attention tasks needs next step steps submitted approved review mockup mockups invoice include including used send sent have been has going doing doing soon catalog catalogue stock levels enough ready more also still there another other about of how any do now full remaining waiting for us from usable hold holds capacity records held current to arrive'));
  for (const w of words('active open overdue newer newest recent pay payments has been so far package packages parcel parcels shipping dispatch dispatched manufacturing goods yet sent complete completed outstanding requests company total summary get take look up was were expected information quickly please again also those both would like now wants show display will clarify update numbers records latest needed need info quantities due dates date forecast right remaining low levels whats find tell options available variants when will reach location receive receiving only list me placed')) skip.add(w);
  const aliases = [
    [/T恤|短袖|体恤/i, 'tshirt'], [/卫衣/, 'hoodie'], [/键盘/, 'keyboard'], [/仓鼠/, 'hamster'],
    [/帆布袋|托特包/, 'tote'], [/斜挎包|胸包/, 'sling'], [/旅行包/, 'duffel'], [/双肩包|背包/, 'backpack'],
    [/水杯|随行杯/, 'tumbler'], [/水瓶/, 'bottle'], [/收纳包/, 'organizer'], [/抓绒/, 'fleece'],
    [/黑色/, 'black'], [/白色/, 'white'], [/灰色/, 'gray'], [/深蓝|藏青/, 'navy'], [/杏色/, 'apricot'],
  ];
  function terms(q) {
    const raw = q.replace(code, '').replace(/T恤/ig, ' tshirt ').replace(/\b(hoodies|shirts|sweaters|backpacks|bags|bottles|tumblers|keyboards)\b/ig, m => m.slice(0, -1));
    const out = words(raw).filter(w => !skip.has(w));
    for (const [pattern, term] of aliases) if (pattern.test(q)) out.push(term);
    return [...new Set(out)];
  }
  function matches(fields, tokens) {
    const bag = words(fields.filter(Boolean).join(' '));
    return tokens.every(k => bag.includes(k) || (k.length >= 3 && bag.some(w => w.includes(k))));
  }
  function productMatches(line, tokens) {
    return matches([line.name, line.sku, line.size, line.color, line.colour, line.variant, line.colorName], tokens);
  }
  const chinese = {
    'In production':'生产中', 'Price accepted':'已确认价格', 'Pricing pending':'待报价', 'Final price ready':'待确认最终报价', 'Price questioned':'价格待复核',
    Shipped:'已发出', Delivered:'已送达', 'In transit':'运输中', Cancelled:'已取消', Completed:'已完成', Closed:'已关闭',
    'Action needed':'待操作', 'Pending Cyndi':'待 Cyndi 处理', 'Awaiting invoice':'等待开票', 'Orders in progress':'订单处理中',
    'Cyndi is preparing your invoice.':'Cyndi 正在准备发票。', 'Pick products':'选品', 'Confirm Shortlist':'确认选品清单',
    'Purchase order':'采购订单', Invoice:'发票', Mockups:'设计稿', Shortlist:'选品清单', Showcase:'选品展示',
  };
  global.CyndiOrderAnswers = async function (question, zh, can, context) {
    const tr = (en, cn) => zh ? cn : en;
    const label = s => (zh && Object.prototype.hasOwnProperty.call(chinese, s) ? chinese[s] : safe(s));
    const q = String(question || '').normalize('NFKC').trim().slice(0, 500).replace(/[–—‑]/g, '-');
    if (!q || typeof can !== 'function' || !context || !context.get) return null;
    const refs = (q.match(code) || []).map(x => x.toUpperCase());
    const result = (text, links = [], focus = '') => ({ text, links: links.slice(0, 4), focus });
    const noAccess = () => result(tr('This account does not have access to those details. Please ask your company admin.', '当前账号没有查看这些信息的权限，请联系公司管理员。'));
    const notFound = () => result(tr('I couldn’t find a matching record for this account. Check the project or order number.', '当前账号可见的记录中没有匹配项，请核对项目号或订单号。'));
    const projectHome = link(tr('Projects','项目'), '?view=projects');
    const shipHome = link(tr('Shipping orders','出库单'), '?view=requisitions&sub=shipping');
    const task = /action needed|pending actions?|(?:my|open|pending) tasks?|to[ -]?do|attention|waiting (?:on|for) (?:me|us)|what (?:do|should|can) (?:i|we) do next|待办|待我|待处理|我.*要做什么|需要我|下一步/i.test(q);
    const stock = /inventory|\bstock\b|in[ -]?stock|on hand|reserved|on the way|how many .*left|how many .*do we have|库存|存货|余量|还(?:有|剩)多少|可用数量|入库数量|在途|预留/i.test(q);
    const dispatch = /shipping orders?|outbound|出库单|发货单|寄送单/i.test(q);
    const track = /track|shipping|shipment|\bship(?:ped)?\b|where is (?:my |our |the )?(?:order|parcel|package)|deliver|arriv|\beta\b|logistics|transit|运单|物流|发货|快递|派送|签收|到货|送达|出库|交期|寄出|运输/i.test(q);
    const price = /price|pricing|cost|quote|amount|how much|报价|金额|价格|费用|单价|多少钱/i.test(q);
    const pay = /payment|\b(?:pay|paid)\b|已付|付款|支付|结清/i.test(q);
    const items = /\b(?:products?|items?|sizes?|colou?rs?|sku|pieces?|units?|quantit(?:y|ies)|qty|details?)\b|产品|商品|尺码|颜色|数量|明细|几件|多少件|款式|型号/i.test(q);
    const project = /\bprojects?\b|\bbatch\b|mockups?|invoice|shortlist|项目|发票|开票|设计稿|选品清单|批次/i.test(q);
    const order = /\borders?\b|\bordered\b|production|采购单|订单|订了|下单|生产|入库/i.test(q);
    const status = /status|progress|update|how many|how much|pending|进度|状态|进展|情况|怎么样|多少|到哪/i.test(q);
    const tokens = terms(q);
    const knownProduct = /hoodies?|t[ -]?shirts?|backpacks?|bottles?|tumblers?|owala|patagonia|duffel|sling|keyboards?|fleece|organizer|hamster|sweater|\bsku\b/i.test(q) || aliases.some(([re]) => re.test(q));
    if (!refs.length && /how (?:do|can|should|to)|where (?:can|do)|what is (?:a |an )|教程|怎么(?:查|看|做|建|用|下|开|申|发|改)|如何/i.test(q) && !task) return null;
    if (!refs.length && !task && !stock && !dispatch && !track && !price && !pay && !items && !project && !order && !status && !knownProduct && !/catalog(?:ue)?|产品目录/i.test(q)) return null;
    if (refs.length > 1) return result(tr('Please send one project or order number at a time.', '请一次查询一个项目号或订单号。'));
    if (!refs.length && /\b(?:ORD|PRJ|RDM|SC|SHOWCASE)-[\w-]+/i.test(q)) return notFound();
    const general = /\b(?:projects|orders|shipments|inventory|in stock)\b|全部|所有|我的订单|我的项目|我的物流|库存总量/i.test(q);
    const focus = !refs.length && !general && !task && !dispatch && !tokens.length ? String(context.focus || '') : '';
    const ref = refs[0] || focus;
    const prj = pNo.test(ref) ? ref : '';
    const ord = oNo.test(ref) ? ref : '';
    const rdm = rNo.test(ref) ? ref : '';
    const allowOrder = can('order.view');
    const allowPrice = can('price.view');
    const allowProjects = can('shortlist.view');
    const allowShip = can('redemption.manage') && can('inventory.view');
    const scoped = !ref && !general && !task && !tokens.length && pNo.test(context.project) ? context.project : '';
    const fmtUnits = n => value(n) ? fmt(n) + tr(Number(n) === 1 ? ' unit' : ' units',' 件') : '';
    const money = n => value(n) ? 'USD ' + Number(n).toFixed(2) : '';
    const beyond = (n, seen) => n > seen ? tr('Showing '+seen+' of '+fmt(n)+'. Open the list for more.', '已显示 '+seen+' 条，共 '+fmt(n)+' 条，完整记录请查看列表。') : '';
    const get = url => context.get(url);
    const answer = (lines, links, id) => result(lines.filter(Boolean).join('\n'), links, id);
    function tracking(s) {
      if (!s) return '';
      const eta = date(s.eta), arrived = date(s.deliveredAt);
      return join([safe(s.carrier), safe(s.trackingNo), label(s.statusLabel),
        arrived ? tr('Delivered ','送达 ')+arrived : eta ? tr('Expected ','预计 ')+eta : '']);
    }
    function lineText(l) {
      return join([safe(l.name), safe(l.color || l.colour || l.variant || l.colorName), safe(l.size), fmtUnits(l.qty ?? l.quantity)]);
    }
    async function stockAnswer() {
      if (!can('inventory.view')) return noAccess();
      const filter = ord ? '?order='+encodeURIComponent(ord) : '';
      const target = link(tr('Inventory','库存'), '?view=inventory'+(ord ? '&order='+encodeURIComponent(ord) : ''));
      const d = await get(inventory + filter);
      if (!Array.isArray(d.stock)) throw new Error('Inventory unavailable');
      const rows = d.stock.filter(l => productMatches(l, tokens));
      if (!rows.length) return result(tr('No matching stock record. Try the product name, SKU, colour or size.', '未找到匹配的库存记录，可按产品英文名、SKU、颜色或尺码再查。'), [target]);
      const totals = key => rows.every(row => value(row[key])) ? fmt(rows.reduce((n,row) => n+Number(row[key]),0)) : '—';
      return answer([
        tr('Available '+totals('inStock')+' · Reserved '+totals('reserved')+' · On the way '+totals('onTheWay'),
           '可用 '+totals('inStock')+' 件 · 预留 '+totals('reserved')+' 件 · 在途 '+totals('onTheWay')+' 件'),
        ...rows.slice(0,5).map(l => join([safe(l.name), safe(l.colour), safe(l.size), fmt(l.inStock)+tr(' available',' 件可用')])),
        beyond(rows.length,5),
      ], [target], ord);
    }
    async function shipAnswer() {
      if (!allowShip) return noAccess();
      const d = await get(shipping + (rdm ? '?orderNo='+rdm : '?offset=0&limit=50'));
      if (rdm && (!d.order || d.order.orderNo !== rdm)) return notFound();
      const rows = rdm ? [d.order] : list(d.orders);
      if (!rows.length) return result(tr('No shipping orders found for this account.', '当前账号暂无出库单。'), [shipHome]);
      const lines = rows.slice(0,5).map(o => join([safe(o.orderNo), label(o.statusWord), fmtUnits(o.units), tracking(o.shipment) || (rdm ? tr('No tracking recorded','暂无运单信息') : '')]));
      if (rdm && items) lines.push(...list(d.order.lines).slice(0,5).map(lineText),beyond(list(d.order.lines).length,5));
      if (!rdm) lines.push(beyond(d.ordersTotal ?? rows.length,5));
      return answer(lines,[shipHome],rows.length === 1 ? safe(rows[0].orderNo) : '');
    }
    function orderText(o, access, filter) {
      const details = allowOrder && access?.lines === true;
      const priced = details && allowPrice && access?.money === true;
      const rows = [join([safe(o.orderNo), label(o.stage?.label || o.statusLabel || o.status), fmtUnits(o.pieces),
        o.receipt === 'received' ? tr('Received into stock','已入库') : o.receipt === 'partly' ? tr('Partly received','部分入库') : ''])];
      if (details && (filter.length || items || ord || price)) {
        const lines = list(o.lines).filter(l => productMatches(l,filter));
        if (lines.length) {
          if (filter.length && lines.every(l => value(l.qty))) rows.push(tr('Matching items · ','匹配商品 · ')+fmtUnits(lines.reduce((n,l)=>n+Number(l.qty),0)));
          rows.push(...lines.slice(0,4).map(l => join([lineText(l), price && priced && value(l.unitPrice) ? money(l.unitPrice)+tr(' each',' / 件') : ''])), beyond(lines.length,4));
        } else if (filter.length) rows.push(tr('No matching variant on this order.', '订单中没有匹配的款式。'));
      }
      if (price && priced && o.status !== 'cancelled') {
        const offer = can('order.confirm') && o.quote?.state === 'offered' ? money(o.quote?.offer?.total) : '';
        const amount = money(o.totals?.total);
        rows.push(offer ? tr('Final price awaiting approval · ','待确认的最终报价 · ')+offer :
          amount ? (o.quote?.estimate ? tr('Estimated goods only · ','商品预估价 · ') : tr('Order total · ','订单总额 · '))+amount : tr('No price recorded.', '暂无价格记录。'));
      }
      if (track || ord) {
        const records = details ? list(o.shipments).slice(-3).map(tracking).filter(Boolean) : [];
        const brief = join([safe(o.shipment?.carrier),label(o.shipment?.statusLabel)]);
        if (records.length || brief) rows.push(tr('To warehouse · ','发往仓库 · ')+(records.join('\n') || brief));
        else if (track) rows.push(tr('No warehouse tracking shown yet.', '暂无可见的入仓物流信息。'));
      }
      return rows.filter(Boolean).join('\n');
    }
    async function projectOrders(p, filter = []) {
      const id = p.projectNo;
      if (!allowProjects || !pNo.test(id)) return noAccess();
      const target = projectLink(id,'order');
      const path = projects+'/'+id+'/orders';
      let data = await get(path);
      let rows = list(data.orders);
      for (let page=1; ord && data.page?.more && !rows.some(o=>o.orderNo===ord) && page<4; page++) {
        data = await get(path+'?offset='+rows.length);
        rows = rows.concat(list(data.orders));
      }
      if (ord) rows = rows.filter(o => o.orderNo === ord);
      if (items || filter.length || price) {
        if (!allowOrder || !data.access?.lines || (price && !(allowPrice && data.access?.money))) return noAccess();
      }
      if (filter.length && !ord) rows=rows.filter(o => list(o.lines).some(l=>productMatches(l,filter)));
      if (!rows.length && p.offline && allowOrder) {
        const d = await get(projects+'/'+id);
        const record = d.offlineRecord;
        if (record && (!ord || record.orderNo === ord)) {
          const lines = list(record.lines).filter(l => productMatches(l,filter));
          if (filter.length && !lines.length) return notFound();
          return answer([join([safe(record.orderNo),label(d.project?.badge?.text),fmtUnits(record.pieces)]),
            ...lines.slice(0,5).map(lineText),beyond(lines.length,5),
            price && allowPrice && value(record.total) ? join([safe(record.currency),fmt(record.total)]) : '',
            track && tr('This record does not show shipment tracking.', '这条历史记录未提供物流信息。')], [target],id);
        }
      }
      if (!rows.length) return ord || filter.length ? notFound() : answer([join([id,safe(p.title),label(p.stage)]),label(p.waitingText || p.nextAction?.label),tr('No purchase orders listed here yet.', '该项目暂未列出采购订单。')], [projectLink(id)],id);
      const count = !ord && !filter.length ? data.page?.count ?? rows.length : rows.length;
      const header = join([id, safe(data.project?.title || p.title)]);
      const lines = [header, ...rows.slice(0,4).map(o=>orderText(o,data.access,filter)), beyond(count,4)];
      if (pay) lines.push(tr('The portal does not confirm payment. Please check with Cyndi.', '站内没有到账确认信息，请联系 Cyndi 核实。'));
      const links = [target];
      if (rows.length===1 && rows[0].receipt && can('inventory.view')) links.push(link(tr('Inventory','库存'),'?view=inventory&order='+encodeURIComponent(rows[0].orderNo)));
      return answer(lines,links,rows.length===1 ? safe(rows[0].orderNo) : id);
    }
    function projectLine(p) {
      const next = p.nextAction;
      return join([safe(p.projectNo),safe(p.title),label(p.stage),label(p.orderProgress?.label || p.badge?.text),
        next ? label(next.canAct ? next.label : next.reason) : label(p.waitingText),
        track && date(p.neededBy) ? tr('Target date ','目标日期 ')+date(p.neededBy) : '']);
    }
    function projectList(rows, truncated) {
      if (!rows.length) return result(tr('There are no visible projects yet.', '当前账号暂无可见项目。'),[projectHome]);
      return answer([tr('Projects · ','项目 · ')+fmt(rows.length)+(truncated?'+':''),
        ...rows.slice(0,5).map(projectLine),beyond(rows.length,5)],
        rows.slice(0,3).map(p=>projectLink(p.projectNo)).concat(projectHome),rows.length===1?rows[0].projectNo:'');
    }
    function catalog(d, search) {
      if (!can('catalog.view')) return noAccess();
      if (price && !allowPrice) return noAccess();
      const rows = list(d.showcase).filter(p=>matches([p.name,p.sku,p.category],search));
      if (!rows.length) return null;
      const variants = arr => list(arr).map(x=>safe(typeof x==='string'?x:x?.name || x?.label)).filter(Boolean).slice(0,8).join(', ');
      return answer([tr('Catalog · ','产品目录 · ')+fmt(rows.length),...rows.slice(0,4).map(p=>join([safe(p.name), safe(p.sku),
        variants(p.colors), variants(p.sizes),price && p.price>0 ? tr('Base price ','基础价 ')+money(p.price):''])),beyond(rows.length,4)],[]);
    }
    try {
      if (stock && !rdm) {
        if (prj) return result(tr('For inventory by order, please send the purchase order number (ORD-).','如需按订单查看库存，请提供 ORD- 开头的采购订单号。'));
        return await stockAnswer();
      }
      if (rdm || (!prj && !ord && (dispatch || (track && !order && !project && !scoped && !knownProduct)))) return await shipAnswer();
      if (pay && !ord && !prj && !scoped) return result(tr('Payment confirmation is not shown in this portal. Please check with Cyndi.', '站内没有到账确认信息，请联系 Cyndi 核实。'));
      if (task && allowProjects) {
        const data=await get(projects), tasks=list(data.tasks).filter(x=>pNo.test(x.projectNo) && (!prj || x.projectNo===prj));
        return answer([tasks.length ? tr('Your tasks · ','你的待办 · ')+fmt(tasks.length) : tr('No project tasks are waiting for you.', '暂无需要你处理的项目任务。'),
          ...tasks.slice(0,5).map(x=>join([x.projectNo,safe(x.title),label(x.label)])),beyond(tasks.length,5)],
          tasks.slice(0,3).map(x=>projectLink(x.projectNo,['order','shortlist','showcase','mockups'].includes(x.step)?x.step:'')).concat(projectHome));
      }
      const needOrders = ord || order || track || pay || price || items;
      if (!allowProjects && (prj || ord || order || project || task)) return noAccess();
      if (price && !allowPrice) return noAccess();
      if ((ord || order || prj) && (price || items) && !allowOrder) return noAccess();
      const lookup = prj || scoped;
      const data = allowProjects ? await get(projects) : {};
      const all = list(data.projects).filter(p=>pNo.test(p.projectNo));
      if (ord) {
        const parts = ord.split('-');
        const id = 'PRJ-'+parts[1]+'-'+parts[2];
        const candidates = all.filter(p=>p.projectNo.endsWith('-'+parts[2]));
        const p = all.find(p=>p.projectNo===id) || (candidates.length===1?candidates[0]:{projectNo:id});
        return await projectOrders(p,knownProduct ? tokens : []);
      }
      let named = tokens.length ? all.filter(p=>matches([p.title,p.projectNo],tokens)) : [];
      if (lookup || named.length===1) {
        let p = lookup ? all.find(x=>x.projectNo===lookup) : named[0];
        if (!p && lookup) p = (await get(projects+'/'+lookup)).project;
        if (!p || !pNo.test(p.projectNo)) return notFound();
        if (needOrders) return await projectOrders(p,lookup && knownProduct ? tokens : []);
        const lines = [projectLine(p)];
        if (/mockup|设计稿/i.test(q) && can('mockup.view') && p.mockups) lines.push(tr('Approved ','已通过 ')+fmt(p.mockups.approved)+tr(' · Submitted ',' · 已提交 ')+fmt(p.mockups.submitted));
        if (/invoice|发票|开票/i.test(q) && !p.offline) lines.push(label(list(p.steps).find(s=>s.key==='invoice')?.reason));
        return answer(lines,[projectLink(p.projectNo)],p.projectNo);
      }
      if (named.length) return projectList(named,data.truncated);
      const catalogId = /^(?:SC|SHOWCASE)-/.test(ref);
      if (catalogId || tokens.length || (!order && !project && (items || knownProduct || /catalog/i.test(q)))) {
        if (catalogId && !(allowOrder && allowPrice)) return noAccess();
        if (!can('catalog.view') && !(allowOrder && allowPrice)) return noAccess();
        const d = await get(dashboard);
        if (allowOrder && allowPrice && (catalogId || tokens.length)) {
          const matched = list(d.orders).filter(o=>!o.isTest && (catalogId ? o.id===ref :
            list(o.items).some(l=>Array.isArray(l) && matches([l[0],l[1],l[2],l[4]],tokens))));
          const ids=[...new Set(matched.map(o=>o.project).filter(id=>pNo.test(id) && allowProjects))];
          if (ids.length===1 && !catalogId) return await projectOrders(all.find(p=>p.projectNo===ids[0]) || {projectNo:ids[0]},tokens);
          if (ids.length>1 && !catalogId) return answer([tr('Matching orders in these projects. Send a project number for details.', '以下项目中有匹配订单，请输入项目编号查看明细。'),
            ...ids.slice(0,4).map(id=>join([id,safe(all.find(p=>p.projectNo===id)?.title)]))],ids.slice(0,4).map(id=>projectLink(id,'order')));
          if (matched.length) return answer(matched.slice(0,5).map(o=>join([safe(o.id),label(o.status),date(o.created)])),allowProjects?[projectHome]:[]);
        }
        if (catalogId) return notFound();
        if (!order && !project && !track && !pay) {
          const found = catalog(d,tokens);
          if (found) return found;
        }
        if (tokens.length) return result(tr('No match in the current list. Try a project number, order number or product SKU.', '当前列表中没有匹配项，请试试项目号、订单号或产品 SKU。'),allowProjects?[projectHome]:[]);
      }
      if (!allowProjects) return noAccess();
      if (needOrders) {
        const active=all.filter(p=>p.offline || p.orderProgress);
        if (active.length===1 || all.length===1) return await projectOrders(active[0] || all[0]);
        if (!active.length) return result(tr('No purchase orders listed in these projects yet.', '这些项目中尚未列出采购订单。'),[projectHome]);
        // A small number of projects can be summarized exactly using the same
        // stage and quantity fields as the order cards. Bound request fan-out.
        if (active.length<=3) {
          const groups=await Promise.all(active.map(async p=>({p,d:await get(projects+'/'+p.projectNo+'/orders')})));
          const count=groups.reduce((total,g)=>total+Number(g.d.page?.count ?? list(g.d.orders).length),0);
          const complete=groups.every(g=>!g.d.page?.more && (!g.p.offline || list(g.d.orders).length));
          const filter=/in production|生产中|生产的/i.test(q) && /which|list|how many|哪些|几|多少/i.test(q);
          const found=groups.flatMap(g=>list(g.d.orders).filter(o=>!filter || o.stage?.key==='in_production').map(o=>({o,p:g.p})));
          if (complete && count) {
            const heading=filter?tr('In production','生产中'):tr('Purchase orders','采购订单');
            const lines=[heading+' · '+fmt(found.length)+(data.truncated?'+':''),
              ...found.slice(0,5).map(({o,p})=>join([safe(o.orderNo),safe(p.title),label(o.stage?.label || o.statusLabel || o.status),fmtUnits(o.pieces)])),
              beyond(found.length,5),tr('Send an order number for details.', '请发订单号查看明细。')];
            return answer(lines,active.map(p=>projectLink(p.projectNo,'order')).concat(projectHome));
          }
        }
        const lines = [tr('Purchase orders by project','各项目采购订单'),...active.slice(0,5).map(projectLine),beyond(active.length,5),
          tr('Send a project or order number for details.', '请发项目号或订单号查看明细。')];
        return answer(lines,active.slice(0,3).map(p=>projectLink(p.projectNo,'order')).concat(projectHome));
      }
      return projectList(all,data.truncated);
    } catch (error) { return handle(error); }
    function handle(error) {
      if (error?.status===404 || error?.code==='NOT_FOUND') return notFound();
      if (error?.status===403 || error?.code==='NO_CAPABILITY') return noAccess();
      throw error;
    }
  };
})(window);
