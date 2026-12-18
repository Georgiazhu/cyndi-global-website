// Staff-provided artwork is private and separate from decisions. Only the first
// real client confirmation may turn matching previews into submitted designs.
import { auditStatement } from './audit.js';
import { guardStmt } from './batch-guard.js';

export const reviewDDL = `CREATE TABLE IF NOT EXISTS shortlist_previews(
 project_no TEXT PRIMARY KEY REFERENCES selection_sheets(project_no) ON DELETE CASCADE,
 client_id INTEGER NOT NULL REFERENCES clients(id), lines_json TEXT NOT NULL,
 uploaded_by TEXT NOT NULL, uploaded_at TEXT NOT NULL, released_at TEXT
)`;

async function pending(db,no,cid) {
  const table=await db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='shortlist_previews'").first();
  if(!table)return null;
  return db.prepare(`SELECT t.lines_json,t.uploaded_by FROM shortlist_previews t
    JOIN selection_sheets s ON s.project_no=t.project_no AND s.client_id=t.client_id
    JOIN client_projects p ON p.project_no=t.project_no AND p.client_id=t.client_id
    JOIN project_showcases c ON c.project_no=t.project_no AND c.client_id=t.client_id
    WHERE t.project_no=?1 AND t.client_id=?2 AND s.status='draft' AND s.revision=1
    AND t.released_at IS NULL AND p.status='active' AND p.phase='SHOWCASE' AND c.status='published'`).bind(no,cid).first();
}
export async function stagedStatements(db,{projectNo:no,clientId:cid,lines,now}) {
  const row=await pending(db,no,cid);
  if(!row)return [];
  const matches=JSON.parse(row.lines_json).filter(l=>lines.some(v=>v.product_id===l.productId && v.note===l.note));
  const payload=JSON.stringify(matches),username=row.uploaded_by;
  const mark=db.prepare('UPDATE shortlist_previews SET released_at=?3 WHERE project_no=?1 AND client_id=?2 AND released_at IS NULL').bind(no,cid,now);
  if(!matches.length)return [mark];
  return [
    guardStmt(db,`EXISTS(SELECT 1 FROM shortlist_previews WHERE project_no=?1 AND client_id=?2 AND released_at IS NULL AND lines_json=?3)`,[no,cid,row.lines_json]),
    db.prepare(`INSERT INTO mockup_options(mockup_id,label,description,position,created_by,created_at)
      SELECT m.id,'A',l.note,1,?2,?3 FROM mockups m JOIN selection_sheet_lines l ON l.project_no=m.project_no AND l.product_id=m.product_id
      WHERE m.project_no=?1 AND m.status='todo' AND m.round=0 AND m.client_id=?5
        AND m.product_id IN (SELECT json_extract(value,'$.productId') FROM json_each(?4))`).bind(no,username,now,payload,cid),
    db.prepare(`INSERT INTO mockup_files(mockup_id,option_id,label,r2_key,content_type,size_bytes,sha256,position,uploaded_by,created_at)
      SELECT m.id,o.id,json_extract(f.value,'$.label'),json_extract(f.value,'$.key'),'image/webp',json_extract(f.value,'$.size'),
        json_extract(f.value,'$.sha'),CAST(f.key AS INTEGER)+1,?3,?4
      FROM json_each(?2) j JOIN mockups m ON m.product_id=json_extract(j.value,'$.productId') AND m.project_no=?1
      JOIN mockup_options o ON o.mockup_id=m.id JOIN json_each(j.value,'$.files') f`).bind(no,payload,username,now),
    db.prepare(`UPDATE mockups SET status='submitted',round=1,submitted_at=?3,updated_at=?3,
      note='',
      content_hash=(SELECT json_extract(value,'$.designHash') FROM json_each(?2) WHERE json_extract(value,'$.productId')=mockups.product_id),
      lines_hash=(SELECT json_extract(value,'$.linesHash') FROM json_each(?2) WHERE json_extract(value,'$.productId')=mockups.product_id)
      WHERE project_no=?1 AND status='todo' AND round=0 AND client_id=?4
        AND product_id IN (SELECT json_extract(value,'$.productId') FROM json_each(?2))`).bind(no,payload,now,cid),
    db.prepare('UPDATE mockup_files SET round=1 WHERE round IS NULL AND mockup_id IN (SELECT id FROM mockups WHERE project_no=?1 AND client_id=?2 AND round=1 AND product_id IN (SELECT json_extract(value,\'$.productId\') FROM json_each(?3)))').bind(no,cid,payload),
    db.prepare('UPDATE mockup_options SET round=1 WHERE round IS NULL AND mockup_id IN (SELECT id FROM mockups WHERE project_no=?1 AND client_id=?2 AND round=1 AND product_id IN (SELECT json_extract(value,\'$.productId\') FROM json_each(?3)))').bind(no,cid,payload),
    guardStmt(db,`(SELECT count(*) FROM mockups WHERE project_no=?1 AND client_id=?2 AND status='submitted'
      AND round=1 AND decided_by IS NULL AND picked_option_id IS NULL)=?3
      AND (SELECT count(*) FROM mockup_files f JOIN mockups m ON m.id=f.mockup_id
        WHERE m.project_no=?1 AND m.client_id=?2 AND f.round=1)=?4`,[no,cid,matches.length,matches.reduce((n,l)=>n+l.files.length,0)]),
    auditStatement(db,{at:now,actorKind:'cyndi_admin',actorId:username,clientId:cid,entity:'project',entityId:no,
      action:'project.release_previews',after:{products:matches.length}}),
    mark
  ];
}

async function visible(db,no,cid) {
  const row=await pending(db,no,cid);
  if(!row)return [];
  const lines=(await db.prepare(`SELECT l.product_id,l.note FROM selection_sheet_lines l
    JOIN project_showcase_items i ON i.project_no=l.project_no AND i.product_id=l.product_id
    JOIN showcase_products s ON s.id=i.product_id AND s.client_id=i.client_id
    WHERE l.project_no=?1 AND i.client_id=?2 AND COALESCE(s.hidden,0)=0`).bind(no,cid).all()).results||[];
  return JSON.parse(row.lines_json).filter(l=>lines.some(v=>v.product_id===l.productId && v.note===l.note));
}
export async function reviewPreviews(db,no,cid,{admin=false,caps}={}) {
  if(!admin && !(caps?.has('shortlist.view') && caps.has('mockup.view')))return [];
  const prefix='/api/'+(admin?'admin':'client')+'/review-image?project='+encodeURIComponent(no)+'&image=';
  return (await visible(db,no,cid)).map(({productId,sku,name,note,files})=>({
    productId,sku,name,note,images:files.map(f=>({label:f.label,url:prefix+encodeURIComponent(f.sha)}))
  }));
}
export async function reviewImage(env,url,{admin=false,clientId,caps}) {
  const no=url.searchParams.get('project'),sha=url.searchParams.get('image');
  const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin'};
  const missing=()=>new Response(null,{status:404,headers});
  if(!/^PRJ-\d{2}-\d{3,14}$/.test(no)||!/^[a-f0-9]{64}$/.test(sha))return missing();
  if(admin){
    clientId=(await env.DB.prepare("SELECT client_id FROM client_projects WHERE project_no=?1 AND status='active'").bind(no).first())?.client_id;
  }else if(!(caps?.has('shortlist.view') && caps.has('mockup.view')))return missing();
  if(!clientId)return missing();
  const files=(await visible(env.DB,no,clientId)).flatMap(l=>l.files);
  const f=files.find(f=>f.sha===sha);
  if(!f || !f.key.startsWith('mockups/'+clientId+'/'+no+'/proofs/'))return missing();
  const obj=await env.MEDIA.get(f.key);
  if(!obj || obj.size!==f.size)return missing();
  return new Response(obj.body,{headers:{...headers,'Content-Type':'image/webp','Content-Length':String(obj.size)}});
}
