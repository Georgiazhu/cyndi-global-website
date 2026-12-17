// Verify the same project and inventory readers used by the portal. No borrowed client session.
import { requireCyndiAdmin, authErrorResponse, CLIENT_NO_STORE } from '../../_lib/client-auth.js';
import { json } from '../../_lib/auth.js';
import { capsForRole } from '../../_lib/capabilities.js';
import { listClientProjects,getClientProject } from '../../_lib/project-overview.js';
import { clientInventory } from '../../_lib/stock-receipts.js';
import { readOfflineFile } from '../../_lib/offline-files.js';
export async function onRequestGet({request,env}){
  try{await requireCyndiAdmin(request,env);}catch(e){return authErrorResponse(e);}
  const db=env.DB;
  const no=new URL(request.url).searchParams.get('project');
  const p=await db.prepare("SELECT client_id FROM client_projects WHERE project_no=?1 AND status<>'test_archive'").bind(no).first();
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
      checks.push('Viewer price and file restrictions: '+(reduced&&!('total' in reduced)&&!reduced.quoteUrl&&!reduced.designUrl&&reduced.lines.every(l=>!('amount' in l)&&!l.previewUrl)?'verified':'check required'));
      const files=[r.designUrl,r.quoteUrl,r.sheetUrl,...r.lines.map(x=>x.previewUrl)];
      let good=0;
      for(const url of files){
        const id=new URL(url,request.url).searchParams.get('id');
        const res=await readOfflineFile(env,id,ctx);
        if(res.ok){good++;await res.body?.cancel();}
      }
      checks.push('Private files verified: '+good+' / '+files.length);
    }
  }
  return json({summary,checks},200,CLIENT_NO_STORE);
}
