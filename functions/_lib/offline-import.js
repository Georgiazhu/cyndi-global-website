// Import one previously placed order. No customer signature or acceptance event is synthesized.
// An immutable offline record holds the actual documents. The order is a regular fixed-price M1.
import { guardStmt } from './batch-guard.js';
import { auditStatement } from './audit.js';
import { verifyFiles } from './offline-files.js';
import { ensureOffline } from './offline-schema.js';

function check(ok,message,status=400){
  if(!ok)throw Object.assign(new Error(message),{status,show:true});
}
function label(s,n=160){
  check(typeof s==='string'&&s.trim().length>0&&s.length<=n&&!/[\x00-\x08\x0b-\x1f]/.test(s),'Check the order text.');
  return s.trim();
}
function cents(v){
  const c=Math.round(v*100);
  check(Number.isFinite(v)&&v>=0&&v<=1e8&&Math.abs(v*100-c)<0.00001,'Check the USD amounts.');
  return c;
}
const quantity=n=>Number.isSafeInteger(n)&&n>0&&n<=1000000;
export function validateOrder(r){
  check(r?.currency==='USD'&&/^\d{4}-\d\d-\d\d$/.test(r.quoteDate)&&Number.isFinite(Date.parse(r.quoteDate))&&new Date(r.quoteDate).toISOString().slice(0,10)===r.quoteDate,'Check quotation date and currency.');
  check(Array.isArray(r.lines)&&r.lines.length>0&&r.lines.length<=99,'Provide 1 to 99 order lines.');
  let pieces=0,subtotal=0,decorationTotal=0,setupTotal=0,variants=0;
  const lines=r.lines.map((v,i)=>{
    const qty=v?.qty;
    check(quantity(qty)&&Array.isArray(v.parts)&&v.parts.length,'Check quantities on line '+(i+1));
    const parts=v.parts.map(p=>{check(quantity(p?.qty),'Check size breakdown.');return {size:label(p.size,160),qty:p.qty};});
    check(parts.reduce((s,p)=>s+p.qty,0)===qty,'Check the size totals.');
    const unit=cents(v.unit),print=cents(v.print),setup=cents(v.setup);
    check((unit+print)*qty+setup===cents(v.amount)&&unit>0,'Check the total on line '+(i+1));
    subtotal+=unit*qty;decorationTotal+=print*qty;setupTotal+=setup;pieces+=qty;variants+=parts.length;
    return {sku:label(v.sku,80),name:label(v.name),variant:label(v.variant,80),spec:label(v.spec,1200),decoration:label(v.decoration,1200),
      packaging:label(v.packaging,1200),pages:label(v.pages,80),delivery:label(v.delivery,320),qty,parts,
      unit:v.unit,print:v.print,setup:v.setup,amount:v.amount};
  });
  check(quantity(pieces)&&variants<=200&&pieces===r.pieces&&subtotal===cents(r.subtotal)&&decorationTotal===cents(r.decorationTotal)&&
    setupTotal===cents(r.setupTotal)&&subtotal+decorationTotal+setupTotal===cents(r.total),'The order breakdown does not match its totals.');
  return {lines,pieces,quoteDate:r.quoteDate,currency:'USD',subtotal:r.subtotal,decorationTotal:r.decorationTotal,setupTotal:r.setupTotal,total:r.total};
}
const arr=s=>{try{const a=JSON.parse(s);return Array.isArray(a)?a:[];}catch{return [];}};
const norm=s=>String(s||'').trim().toLowerCase();
async function customColor(pid,name){
  const raw=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(pid+'|'+norm(name))));
  return 'ext_'+Array.from(raw.slice(0,9),v=>v.toString(16).padStart(2,'0')).join('');
}
export async function orderItems(record,bySku){
  const items=[],seen=new Set();
  for(const l of record.lines){
    const prod=bySku.get(l.sku);
    check(prod,'Check the catalog match for '+l.sku+'.',409);
    const color=arr(prod.colors_json).find(c=>c?.id&&norm(c.name)===norm(l.variant));
    const colorId=color?.id||await customColor(prod.id,l.variant);
    for(const [index,p] of l.parts.entries()){
      const size=p.size.length>40?p.size.split(' (')[0]:p.size;
      const key=JSON.stringify([prod.id,colorId,size]);
      check(size.length<=40&&!seen.has(key),'Duplicate or overly long size in '+l.sku);seen.add(key);
      const setup=index===0?l.setup:0;
      items.push({productId:prod.id,name:l.name,sku:l.sku,colorId,color:l.variant,size,quantity:p.qty,
        unitPrice:l.unit,printFee:l.print,setupFee:setup,lineTotal:((cents(l.unit)+cents(l.print))*p.qty+cents(setup))/100,
        decoration:l.decoration.split('.')[0].slice(0,40),note:(size===p.size?'':p.size+' · ')+l.delivery,offlineVariant:true});
    }
  }
  check(items.reduce((t,x)=>t+cents(x.lineTotal),0)===cents(record.total),'Variant totals differ.');
  return items;
}

const clean=`EXISTS (SELECT 1 FROM client_projects p JOIN customers c ON c.id=p.user_id AND c.client_id=p.client_id
   JOIN client_users cu ON cu.customer_id=c.id AND cu.client_id=p.client_id JOIN clients cl ON cl.id=p.client_id
   WHERE p.project_no=?1 AND p.client_id=?2 AND p.phase='BRIEF' AND p.status='active' AND p.updated_at=?3 AND p.user_id=?4
   AND c.status='active' AND cl.status='active' AND cu.status='active' AND (COALESCE(cu.expires_at,'')='' OR julianday(cu.expires_at)>julianday('now'))
   AND COALESCE(p.shortlist_json,'[]')='[]' AND COALESCE(p.mockups_json,'[]')='[]')
  AND NOT EXISTS(SELECT 1 FROM project_product_requests WHERE project_no=?1 AND (client_id IS NOT ?2 OR status<>'dismissed'))
  AND NOT EXISTS(SELECT 1 FROM project_assets WHERE project_no=?1)
  AND NOT EXISTS(SELECT 1 FROM selection_sheets WHERE project_no=?1)
  AND NOT EXISTS(SELECT 1 FROM project_showcase_items WHERE project_no=?1)
  AND NOT EXISTS(SELECT 1 FROM project_showcases WHERE project_no=?1 AND (status<>'draft' OR client_id<>?2))
  AND NOT EXISTS(SELECT 1 FROM mockups WHERE project_no=?1)
  AND NOT EXISTS(SELECT 1 FROM orders WHERE project_no=?1)
  AND NOT EXISTS(SELECT 1 FROM offline_orders WHERE project_no=?1)`;

export async function importPlacedOrder(db,body,username){
  const no=body?.projectNo;
  check(/^PRJ-\d{2}-\d{3,14}$/.test(no)&&body.action==='recordOfflineOrder'&&body.attested===true,'Confirm that this order was already placed.');
  await ensureOffline(db);
  const p=await db.prepare(`SELECT p.*, cl.code, c.email, c.display_name FROM client_projects p JOIN clients cl ON p.client_id=cl.id
     JOIN customers c ON c.id=p.user_id AND c.client_id=p.client_id JOIN client_users cu ON cu.customer_id=c.id AND cu.client_id=cl.id
     WHERE p.project_no=?1 AND p.status<>'test_archive' AND cu.status='active' AND cl.status='active' AND c.status='active'
     AND (COALESCE(cu.expires_at,'')='' OR julianday(cu.expires_at)>julianday('now'))`).bind(no).first();
  check(p&&p.code===body.clientCode&&p.title===body.title,'Confirm the project and company again.',409);
  const cid=Number(p.client_id),now=new Date().toISOString();
  const record=validateOrder(body.record);
  const files=body.files;
  const slots=['design','quote','sheet',...record.lines.map((l,i)=>'preview'+String(i+1).padStart(2,'0'))];
  check(files&&Object.keys(files).length===slots.length&&slots.every(k=>typeof files[k]==='string'),'Provide every required attachment.');
  const existing=await db.prepare('SELECT order_no,record_json FROM offline_orders WHERE project_no=?1 AND client_id=?2').bind(no,cid).first();
  if(existing){
    const live=await db.prepare('SELECT 1 AS ok FROM orders WHERE project_no=?1 AND client_id=?2 AND order_no=?3').bind(no,cid,existing.order_no).first();
    check(live,'This historical order requires review.',409);
    const prior=JSON.parse(existing.record_json);
    check(slots.every(k=>prior.files[k]===files[k])&&JSON.stringify(prior.lines)===JSON.stringify(record.lines)&&prior.quoteDate===record.quoteDate,'This project already has a different record.',409);
    return {ok:true,orderNo:existing.order_no,alreadyImported:true};
  }
  check(p.phase==='BRIEF'&&(!p.qty_estimate||p.qty_estimate===record.pieces),'Use a new empty brief with the same unit count.',409);
  await verifyFiles(db,no,cid,files);
  const skus=[...new Set(record.lines.map(l=>l.sku))];
  const products=(await db.prepare(`SELECT id,name,sku,colors_json,category_id FROM showcase_products
    WHERE client_id=?1 AND COALESCE(hidden,0)=0 AND sku IN (SELECT value FROM json_each(?2))`).bind(cid,JSON.stringify(skus)).all()).results||[];
  // A made-to-order style may be absent from this company's regular range.
  // Only an explicit new SKU is allowed. Never repurpose a hidden item.
  const bespoke=[];
  for(const [i,line] of record.lines.entries()){
    const spec=body.record.lines[i].privateProduct;
    if(spec==null)continue;
    check(spec && typeof spec==='object' && /^[a-z0-9_-]{1,80}$/i.test(spec.categoryId||'') &&
      typeof spec.categoryId==='string' && /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(line.sku) &&
      line.parts.every(p=>p.size.length<=40) && record.lines.filter(x=>norm(x.sku)===norm(line.sku)).length===1,
      'Use one line per private product, with an existing category and a new SKU.');
    const id='custom-'+crypto.randomUUID();
    const colors_json=JSON.stringify([{id:'v1',name:line.variant}]);
    const sizes_json=JSON.stringify(line.parts.map(x=>x.size));
    const entry={id,sku:line.sku,name:line.name,category_id:spec.categoryId,colors_json,sizes_json};
    bespoke.push(entry);
  }
  const privateRows=JSON.stringify(bespoke);
  const canAdd=`NOT EXISTS (SELECT 1 FROM json_each(?2) j WHERE
    NOT EXISTS (SELECT 1 FROM showcase_categories c WHERE c.client_id=?1 AND c.id=json_extract(j.value,'$.category_id'))
    OR EXISTS (SELECT 1 FROM showcase_products p WHERE p.client_id=?1 AND lower(trim(p.sku))=lower(json_extract(j.value,'$.sku'))))`;
  if(bespoke.length) {
    check((await db.prepare('SELECT ('+canAdd+') AS ok').bind(cid,privateRows).first())?.ok,
      'Verify the client category and choose a new SKU for each private product.',409);
    products.push(...bespoke);
  }
  const bySku=new Map(products.map(x=>[x.sku,x]));
  check(bySku.size===skus.length&&products.length===skus.length,'Check the active catalog SKUs for this company.',409);
  const items=await orderItems(record,bySku);
  const orderNo=no.replace(/^PRJ-/,'ORD-')+'-01';
  const doc={...record,projectNo:no,title:p.title,orderNo,files};
  const actor={actorKind:'cyndi_admin',actorId:username,clientId:cid,at:now};
  const selected=skus.map(sku=>bySku.get(sku));
  const ids=JSON.stringify(selected.map(p=>p.id));
  const categories=JSON.stringify([...new Set(selected.map(x=>x.category_id).filter(Boolean))].slice(0,10));
  const shortlist=JSON.stringify(selected.map(x=>[record.lines.find(l=>l.sku===x.sku).name,x.sku,null,'']));
  const state=await db.prepare(`SELECT (${clean}) AS empty`).bind(no,cid,p.updated_at,p.user_id).first();
  if(!state?.empty){
    const tested=['project_product_requests','project_assets','selection_sheets','project_showcase_items','project_showcases','mockups','orders','offline_orders'];
    const rows=await db.batch(tested.map(t=>db.prepare('SELECT count(*) AS n FROM '+t+' WHERE project_no=?1').bind(no)));
    const found=tested.filter((t,i)=>rows[i]?.results?.[0]?.n);
    check(false,'Review existing data: '+(found.join(', ')||'project brief or owner changed'),409);
  }
  const batch=[
    guardStmt(db,clean,[no,cid,p.updated_at,p.user_id]),
    ...(bespoke.length ? [
      guardStmt(db,canAdd,[cid,privateRows]),
      db.prepare(`INSERT INTO showcase_products(id,client_id,category_id,sku,name,hidden,colors_json,sizes_json,updated_at)
        SELECT json_extract(value,'$.id'),?1,json_extract(value,'$.category_id'),json_extract(value,'$.sku'),
          json_extract(value,'$.name'),1,json_extract(value,'$.colors_json'),json_extract(value,'$.sizes_json'),?3 FROM json_each(?2)`)
        .bind(cid,privateRows,now),
      auditStatement(db,{...actor,entity:'project',entityId:no,action:'order.add_private_styles',
        after:{productIds:bespoke.map(x=>x.id),hidden:true}})
    ]:[]),
    guardStmt(db,`(SELECT count(*) FROM showcase_products WHERE client_id=?1 AND id IN (SELECT value FROM json_each(?2))
      AND COALESCE(hidden,0)=CASE WHEN id IN (SELECT json_extract(value,'$.id') FROM json_each(?3)) THEN 1 ELSE 0 END)=json_array_length(?2)`,[cid,ids,privateRows]),
    db.prepare(`INSERT INTO project_showcases(project_no,client_id,status,updated_at,updated_by)
      VALUES(?1,?2,'draft',?3,?4) ON CONFLICT(project_no) DO NOTHING`).bind(no,cid,now,username),
    db.prepare(`INSERT INTO project_showcase_items(project_no,client_id,product_id,note,sort_order,created_at)
      SELECT ?1,?2,value,'',CAST(key AS INTEGER),?3 FROM json_each(?4)`).bind(no,cid,now,ids),
    db.prepare(`UPDATE project_showcases SET status='published',published_at=?3,updated_at=?3,updated_by=?4 WHERE project_no=?1 AND client_id=?2`).bind(no,cid,now,username),
    db.prepare(`INSERT INTO orders(order_no,customer_id,customer_name,customer_email,items_json,item_count,total,status,created_at,status_updated_at,project_no,
        source_type,approval_status,fulfilment_status,order_channel,origin_type,client_id,price_state,shipping_charge)
      VALUES(?1,?2,?3,?4,?5,?6,?7,'confirmed',?8,?8,?9,'INTERNAL_TEAM','NOT_REQUIRED','READY_FOR_DISPATCH','M1','COMPANY',?10,'fixed',0)`)
      .bind(orderNo,Number(p.user_id),p.display_name||p.title,p.email||'',JSON.stringify(items),record.pieces,record.total,now,no,cid),
    db.prepare(`INSERT INTO offline_orders(project_no,client_id,order_no,record_json,imported_at,imported_by) VALUES(?1,?2,?3,?4,?5,?6)`).bind(no,cid,orderNo,JSON.stringify(doc),now,username),
    db.prepare(`UPDATE client_projects SET phase='ORDER_CONFIRMED',stage=3,shortlist_json=?3,qty_estimate=?4,categories_json=?5,updated_at=?6
      WHERE project_no=?1 AND client_id=?2 AND phase='BRIEF'`).bind(no,cid,shortlist,record.pieces,categories,now),
    ...['Product selection confirmed offline.','Mockups approved offline.','Existing purchase order recorded. Awaiting invoice.'].map(detail=>
      db.prepare("INSERT INTO client_project_activity(project_no,actor,actor_role,action,detail,created_at) VALUES(?1,'Cyndi Global','admin','offline_import',?2,?3)").bind(no,detail,now)),
    auditStatement(db,{...actor,entity:'order',entityId:orderNo,action:'order.import_offline',after:{project:no,units:record.pieces,lines:items.length,amount:record.total,attachments:slots.length,invoice:'pending'}}),
    guardStmt(db,`EXISTS (SELECT 1 FROM client_projects p JOIN orders o ON p.project_no=o.project_no AND p.client_id=o.client_id WHERE p.project_no=?1 AND p.client_id=?2 AND o.order_no=?3 AND p.phase='ORDER_CONFIRMED' AND o.item_count=?4 AND o.total=?5)`,[no,cid,orderNo,record.pieces,record.total])
  ];
  try{await db.batch(batch);}catch(e){
    const m=String(e.message||'');
    if(m.includes('batch_guard'))check(false,'Order could not be verified atomically. Review product and order details.',409);
    throw e;
  }
  return {ok:true,orderNo,pieces:record.pieces,total:record.total};
}
