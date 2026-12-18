// Read-only preflight. Only the active administrator can review a company's operational data.
import { requireCyndiAdmin, authErrorResponse } from '../../_lib/client-auth.js';
import { json } from '../../_lib/auth.js';

import { approvalAccount, offered } from '../../_lib/record-approval.js';
import { ensureOffline } from '../../_lib/offline-schema.js';
const reply = (body,status=200) => json(body,status,{'Cache-Control':'private, no-store',Vary:'Cookie'});
export async function onRequestGet({request,env}) {
  try { await requireCyndiAdmin(request,env); } catch(e){return authErrorResponse(e);}
  const no=new URL(request.url).searchParams.get('project')||'';
  if(!/^PRJ-\d{2}-\d{3,}$/.test(no)) return reply({error:'Choose a project.'},400);
  const db=env.DB;
  const p=await db.prepare(`SELECT a.project_no,a.title,a.phase,a.client_id,c.name,c.code,a.user_id,a.qty_estimate,(SELECT display_name FROM customers WHERE id=a.user_id AND client_id=a.client_id) AS owner_name
    FROM client_projects a JOIN clients c ON c.id=a.client_id WHERE a.project_no=?1 AND a.status<>'test_archive'`).bind(no).first();
  if(!p) return reply({error:'Project not found.'},404);
  await ensureOffline(db);
  const queries = {
    projects:"SELECT project_no,title,phase,status,updated_at FROM client_projects WHERE client_id=?1 AND status <> 'test_archive' ORDER BY project_no",
    orders:"SELECT order_no,project_no,order_channel,source_type,status,approval_status,item_count,price_state FROM orders WHERE client_id=?1 ORDER BY order_no",
    shipments:"SELECT s.id,s.order_no,s.status,s.carrier,CASE WHEN COALESCE(s.tracking_no,'')<>'' THEN 'Yes' ELSE 'No' END AS tracking,s.shipped_at,s.delivered_at,(SELECT count(*) FROM shipment_events WHERE shipment_id=s.id) AS events,(SELECT count(*) FROM shipment_photos WHERE shipment_id=s.id) AS photos FROM shipments s JOIN orders o ON s.order_no=o.order_no WHERE o.client_id=?1 ORDER BY s.id",
    receipts:"SELECT receipt_no,order_no,project_no FROM stock_receipts WHERE client_id=?1",
    ownership:"SELECT o.order_no,CASE WHEN c.id IS NULL THEN 'No linked account' WHEN c.client_id=o.client_id THEN 'Matched' ELSE 'Check' END AS owner, (SELECT COUNT(*) FROM order_stock_lines l WHERE l.order_no=o.order_no) AS reservations, (SELECT COUNT(*) FROM order_price_offers t WHERE t.order_no=o.order_no) AS offers FROM orders o LEFT JOIN customers c ON c.id=o.customer_id WHERE o.client_id=?1",
    movements:"SELECT m.type, m.ref_order_no,count(*) AS entries FROM inventory_movements m JOIN inventory i ON m.sku=i.sku JOIN showcase_products s ON i.product_id=s.id WHERE s.client_id=?1 GROUP BY m.type,m.ref_order_no",
    links:"SELECT id,type,status,(SELECT COUNT(*) FROM redemption_invites i WHERE i.portal_id=r.id) AS invites FROM redemption_portals r WHERE client_id=?1",
    stock:"SELECT i.sku,i.available,i.reserved,i.incoming,i.damaged FROM inventory i JOIN showcase_products s ON i.product_id=s.id WHERE s.client_id=?1 ORDER BY i.sku",
    catalog:"SELECT sku,name,hidden, substr(sizes_json,1,100) as sizes, (SELECT group_concat(json_extract(value,'$.name'),', ') FROM json_each(CASE WHEN json_valid(colors_json) THEN colors_json ELSE '[]' END) WHERE type='object') as colors FROM showcase_products WHERE client_id=?1 ORDER BY sku LIMIT 1000",
  };
  const data={project:p};
  if(p.phase==='SHOWCASE'){
    p.account_name=(await approvalAccount(db,p.client_id))?.display_name||'';
    data.showcase=await offered(db,no,p.client_id);
  }
  for(const [k,sql] of Object.entries(queries)){
    try{const stmt=db.prepare(sql); data[k]=(await (sql.includes('?1')?stmt.bind(p.client_id):stmt).all()).results||[];}
    catch{data[k]=null;}
  }
  const counts=['project_showcases','project_showcase_items','selection_sheets','selection_sheet_lines','project_product_requests','project_assets','mockups','orders','offline_orders'];
  const ownership=await db.prepare(`SELECT p.user_id, CASE WHEN c.client_id=p.client_id THEN 'Matched' WHEN c.id IS NULL THEN 'No linked account' ELSE 'Check' END AS owner,p.project_no, p.phase,p.status, LENGTH(p.shortlist_json) AS legacy_selection,LENGTH(p.mockups_json) AS legacy_designs
    FROM client_projects p LEFT JOIN customers c ON c.id=p.user_id WHERE p.client_id=?1 AND p.status<>'test_archive' ORDER BY p.project_no`).bind(p.client_id).all();
  data.projects=data.projects?.map(a=>{const b=ownership.results.find(b=>b.project_no===a.project_no);return {...a,owner:b?.owner,legacy_selection:b?.legacy_selection,legacy_designs:b?.legacy_designs};});
  const detail=await db.batch(counts.map(t=>db.prepare('SELECT COUNT(*) AS n FROM '+t+' WHERE project_no=?1').bind(no)));
  data.protections=counts.map((t,i)=>({source:t,records:detail[i].results[0].n}));
  return reply(data);
}
