import { reviewImage } from '../../_lib/review-staging.js';
// Verify the same project and inventory readers used by the portal. No borrowed client session.
import { requireCyndiAdmin, authErrorResponse, CLIENT_NO_STORE } from '../../_lib/client-auth.js';
import { json } from '../../_lib/auth.js';
import { capsForRole } from '../../_lib/capabilities.js';
import { listClientProjects,getClientProject } from '../../_lib/project-overview.js';
import { clientInventory } from '../../_lib/stock-receipts.js';
import { getProjectOrders } from '../../_lib/project-orders.js';
import { getFileForRead } from '../../_lib/mockups.js';
import { fileResponse } from '../../_lib/mockup-http.js';
import { readOfflineFile } from '../../_lib/offline-files.js';
export async function onRequestGet({request,env}){
  try{await requireCyndiAdmin(request,env);}catch(e){return authErrorResponse(e);}
  const db=env.DB;
  const no=new URL(request.url).searchParams.get('project');
  const p=await db.prepare("SELECT client_id,user_id FROM client_projects WHERE project_no=?1 AND status<>'test_archive'").bind(no).first();
  if(!p?.client_id)return json({error:'No active company found.'},404,CLIENT_NO_STORE);
  const clientId=Number(p.client_id);
  const ctx={clientId,caps:capsForRole('client_admin'),projectNo:no};
  const summary=[],checks=[];
  const projects=await listClientProjects(db,ctx);
  summary.push('Visible projects: '+projects.projects.length+' · '+projects.projects.map(x=>x.projectNo).join(', '));
  const stock=await clientInventory(db,clientId);
  summary.push('Stock rows: '+stock.stock.length+' · In stock: '+stock.stock.reduce((s,r)=>s+r.inStock,0)+' · Reserved: '+stock.stock.reduce((s,r)=>s+r.reserved,0));
  const detail=await getClientProject(db,ctx);
  if(detail){
    summary.push(detail.project.title+' · '+detail.project.steps.map(x=>x.label+' '+x.state).join(', '));
    const r=detail.offlineRecord;
    if(!r && detail.project.phase==='SHOWCASE' && detail.reviewPreviews?.length){
      const art=detail.reviewPreviews.flatMap(l=>l.images);
      const state=await db.prepare(`SELECT status,confirmed_by,confirmed_at,
        (SELECT count(*) FROM mockups WHERE project_no=?1 AND decided_by IS NOT NULL) AS decisions,
        (SELECT count(*) FROM orders WHERE project_no=?1) AS orders FROM selection_sheets WHERE project_no=?1 AND client_id=?2`).bind(no,clientId).first();
      checks.push('Shortlist: '+state.status+' · Products: '+detail.summary.products+' · Client confirmation: '+(state.confirmed_by||state.confirmed_at?'yes':'none')+' · Design decisions: '+state.decisions+' · Purchase orders: '+state.orders);
      let passed=0;
      for(const img of art.slice(0,24)){
        const url=new URL(img.url,request.url);
        const res=await reviewImage(env,url,ctx);
        if(res.ok && Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await res.arrayBuffer())),x=>x.toString(16).padStart(2,'0')).join('')===url.searchParams.get('image'))passed++;
      }
      checks.push('Verified client images: '+passed+' / '+art.length+' · '+detail.reviewPreviews.map(x=>x.sku+' ('+x.images.length+')').join(', '));
      if(art.length){
        const url=new URL(art[0].url,request.url);
        const viewer=await reviewImage(env,url,{...ctx,caps:capsForRole('client_viewer')});
        checks.push('Viewer image restriction: '+(viewer.status===404?'verified':'check required'));
      }
    }
    if(!r && detail.project.phase==='MOCKUP_APPROVED'){
      const view=await getProjectOrders(db,ctx);
      const ready=view.ordering;
      checks.push('Approved designs: '+ready.gate2.approved+' / '+ready.gate2.total+' · Ready to order: '+(ready.canOrder?'yes':'no')+' · Purchase orders: '+view.page.count);
      const files=(await db.prepare(`SELECT f.id,f.sha256,s.sku FROM mockups m
        JOIN mockup_files f ON m.picked_option_id=f.option_id AND f.mockup_id=m.id AND f.round=m.round
        JOIN showcase_products s ON s.id=m.product_id AND s.client_id=m.client_id
        WHERE m.project_no=?1 AND m.client_id=?2 AND m.status='approved' ORDER BY s.sku,f.position`).bind(no,clientId).all()).results||[];
      let passed=0;
      for(const f of files.slice(0,24)){
        const ref=await getFileForRead(db,{actor:{kind:'client_user',id:p.user_id},clientId,caps:ctx.caps,kind:'mockup',fileId:f.id});
        const res=await fileResponse(env,ref,CLIENT_NO_STORE);
        if(res.ok && Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await res.arrayBuffer())),x=>x.toString(16).padStart(2,'0')).join('')===f.sha256)passed++;
      }
      checks.push('Verified client images: '+passed+' / '+files.length+' · '+(ready.products||[]).map(x=>x.sku+' ('+files.filter(f=>f.sku===x.sku).length+')').join(', '));
    }
    if(r){
      const order=await db.prepare('SELECT total,item_count,items_json FROM orders WHERE client_id=?1 AND project_no=?2 AND order_no=?3').bind(clientId,no,r.orderNo).first();
      const lines=JSON.parse(order.items_json);
      summary.push(r.orderNo+' · '+r.lines.length+' lines · '+lines.length+' variants · '+order.item_count+' units · USD '+Number(order.total).toFixed(2));
      for(const row of r.lines){
        const items=lines.filter(i=>i.sku===row.sku&&i.color===row.variant);
        checks.push(row.name+' · '+row.variant+' · '+items.length+' SKU(s) · '+items.reduce((s,l)=>s+l.quantity,0)+' units');
      }
      const viewer=await getClientProject(db,{...ctx,caps:capsForRole('client_viewer')});
      const reduced=viewer?.offlineRecord;
      checks.push('Viewer price and file restrictions: '+(reduced&&!('total' in reduced)&&!reduced.quoteUrl&&!reduced.designUrl&&reduced.lines.every(l=>!('amount' in l)&&!l.previewUrl&&!l.proofs)?'verified':'check required'));
      const proofUrls=new Set(r.lines.flatMap(x=>(x.proofs||[]).map(p=>p.url)));
      const files=[r.designUrl,r.quoteUrl,r.sheetUrl,...r.lines.map(x=>x.previewUrl),...proofUrls];
      const detailOrders=await getProjectOrders(db,ctx);
      const legacy=detailOrders?.orders?.find(o=>o.orderNo===r.orderNo)?.lines||[];
      const hasArt=(x,kind)=>x.proofs?.some(p=>p.kind===kind&&p.url);
      checks.push('Design pages: '+proofUrls.size+' · Product previews: '+r.lines.filter(x=>x.previewUrl||hasArt(x,'product')).length+'/'+r.lines.length+' lines · Packaging artwork: '+r.lines.filter(x=>hasArt(x,'packaging')).length+' lines');
      checks.push('Order images: '+legacy.filter(x=>x.image).length+'/'+lines.length+' variants');
      let good=0;
      async function verify(url){
        const id=new URL(url,request.url).searchParams.get('id');
        const res=await readOfflineFile(env,id,ctx);
        if(res.ok){good++;await res.body?.cancel();}
      }
      for (const url of files.slice(0,3)) await verify(url);
      for (let i=3;i<files.length;i+=4) await Promise.all(files.slice(i,i+4).map(verify));
      checks.push('Private files verified: '+good+' / '+files.length);
    }
  }
  return json({summary,checks},200,CLIENT_NO_STORE);
}
