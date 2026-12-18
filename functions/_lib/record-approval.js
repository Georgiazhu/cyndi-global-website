// Staff may supply a draft with private previews. Never confirm on behalf of a client.
import { reviewDDL } from './review-staging.js';
import { guardStmt, isBatchGuardError } from './batch-guard.js';
import { auditStatement } from './audit.js';
import { ensureMockupSchema } from './selection-schema.js';
import { computeContentHash } from './selection.js';
import { sniffImageType } from './upload-sniff.js';

const hex = /^[a-f0-9]{64}$/;
const sha = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), n => n.toString(16).padStart(2, '0')).join('');
const clean = (v, max) => typeof v === 'string' && v.trim() && v.length <= max && !/[\x00-\x1f]/.test(v);
function check(ok, message) {
  if (!ok) throw Object.assign(new Error(message), { invalidApproval: true });
}

export async function offered(db, no, cid) {
  return (await db.prepare(`SELECT i.product_id, s.sku, s.name, i.note
    FROM project_showcase_items i JOIN showcase_products s ON s.id=i.product_id AND s.client_id=i.client_id
    WHERE i.project_no=?1 AND i.client_id=?2 AND COALESCE(s.hidden,0)=0 ORDER BY i.sort_order,i.product_id`)
    .bind(no, cid).all()).results || [];
}

const eligible = `EXISTS (SELECT 1 FROM client_projects p JOIN clients cl ON cl.id=p.client_id
    JOIN customers o ON o.id=p.user_id AND o.client_id=p.client_id
    JOIN project_showcases sc ON sc.project_no=p.project_no AND sc.client_id=p.client_id
    WHERE p.project_no=?1 AND p.client_id=?2 AND p.title=?3 AND p.status='active' AND p.phase='SHOWCASE'
      AND sc.status='published' AND cl.code=?4 AND o.display_name=?5 AND o.status='active'
      AND p.user_id=?6 AND p.updated_at=?7 AND COALESCE(p.shortlist_json,'[]')='[]' AND COALESCE(p.mockups_json,'[]')='[]')
  AND NOT EXISTS (SELECT 1 FROM selection_sheets WHERE project_no=?1)
  AND NOT EXISTS (SELECT 1 FROM mockups WHERE project_no=?1)
  AND NOT EXISTS (SELECT 1 FROM orders WHERE project_no=?1)
  AND NOT EXISTS (SELECT 1 FROM project_product_requests WHERE project_no=?1 AND status <> 'dismissed')
  AND (SELECT count(*) FROM project_showcase_items WHERE project_no=?1)=json_array_length(?8)
  AND NOT EXISTS (SELECT 1 FROM json_each(?8) j WHERE NOT EXISTS (
    SELECT 1 FROM project_showcase_items i JOIN showcase_products s ON s.id=i.product_id AND s.client_id=i.client_id
    WHERE i.project_no=?1 AND i.client_id=?2 AND i.product_id=json_extract(j.value,'$.productId')
      AND i.note=json_extract(j.value,'$.note') AND s.sku=json_extract(j.value,'$.sku') AND COALESCE(s.hidden,0)=0))`;

export async function recordApproval(env, manifest, form, username) {
  const db = env.DB;
  const no = manifest?.projectNo;
  check(/^PRJ-\d{2}-\d{3,14}$/.test(no) && clean(manifest.ownerName,160) && clean(manifest.clientCode,80)
    && clean(manifest.title,200) && hex.test(manifest.sourceSha256), 'Check the source PDF and project details.');
  const products = manifest.products;
  check(Array.isArray(products) && products.length && products.length<=30, 'Check the selection.');
  await ensureMockupSchema(db);
  const p = await db.prepare("SELECT client_id,user_id,updated_at FROM client_projects WHERE project_no=?1 AND phase='SHOWCASE' AND status='active'").bind(no).first();
  check(p, 'Review the project. This action only applies before the first shortlist.');
  const cid = Number(p.client_id);
  const live = await offered(db,no,cid);
  check(live.length===products.length && new Set(products.map(l=>l?.sku)).size===products.length, 'Check the published product list.');
  const lines = [], pages = [], used = new Set();
  for (const input of products) {
    const product = live.find(l=>l.sku===input?.sku);
    check(product && input.note===product.note && product.note.length<=300, 'The published SKU or note changed.');
    check(Array.isArray(input.images) && input.images.length>=1 && input.images.length<=12, 'Include each design page.');
    const files = [];
    for (const image of input.images) {
      check(Number.isInteger(image?.page) && image.page>0 && image.page<=99 && !used.has(image.page) && clean(image.label,80), 'Check page labels and numbering.');
      used.add(image.page);
      const name='page'+String(image.page).padStart(2,'0');
      const file=form.get(name);
      check(file && file.size>0 && file.size<=3*1024*1024 && typeof file.arrayBuffer==='function', 'Missing or oversized design image.');
      const raw = new Uint8Array(await file.arrayBuffer());
      check(sniffImageType(raw)?.ext==='webp' && hex.test(image.sha256) && await sha(raw)===image.sha256, 'Image verification failed.');
      const key='mockups/'+cid+'/'+no+'/proofs/'+crypto.randomUUID()+'.webp';
      pages.push({key,raw});
      files.push({key,sha:image.sha256,label:image.label,size:file.size});
    }
    const line={productId:product.product_id,sku:product.sku,name:product.name,note:product.note,files};
    line.linesHash=await computeContentHash([line]);
    line.designHash=await sha(new TextEncoder().encode(JSON.stringify(['mk3',1,[['A',line.note,files.map(f=>f.sha)]]])));
    lines.push(line);
  }
  check(used.size===Math.max(...used) && Array.from(form.keys()).length===used.size+2, 'Check the total number of pages.');
  const now=new Date().toISOString(), actor={actorKind:'cyndi_admin',actorId:username};
  const hash=await computeContentHash(lines), payload=JSON.stringify(lines);
  const args=[no,cid,manifest.title,manifest.clientCode,manifest.ownerName,p.user_id,p.updated_at,payload];
  check((await db.prepare('SELECT ('+eligible+') AS ok').bind(...args).first())?.ok, 'The project is no longer empty or its details changed.');
  await db.prepare(reviewDDL).run();
  const stmts=[
    guardStmt(db,eligible,args),
    db.prepare(`INSERT INTO selection_sheets(project_no,client_id,status,revision,created_by,created_at,updated_at)
      VALUES(?1,?2,'draft',1,?3,?4,?4)`).bind(no,cid,username,now),
    db.prepare(`INSERT INTO selection_sheet_lines(project_no,line_no,product_id,note)
      SELECT ?1,CAST(key AS INTEGER)+1,json_extract(value,'$.productId'),json_extract(value,'$.note') FROM json_each(?2)`).bind(no,payload),
    db.prepare(`INSERT INTO shortlist_previews(project_no,client_id,lines_json,uploaded_by,uploaded_at)
      VALUES(?1,?2,?3,?4,?5)`).bind(no,cid,payload,username,now),
    db.prepare("UPDATE client_projects SET updated_at=?3 WHERE project_no=?1 AND client_id=?2 AND phase='SHOWCASE'").bind(no,cid,now),
    db.prepare(`INSERT INTO client_project_activity(project_no,actor,actor_role,action,detail,created_at)
      VALUES(?1,'Cyndi Global','admin','previews_published','Product shortlist and mockups shared for review.',?2)`).bind(no,now),
    auditStatement(db,{at:now,...actor,clientId:cid,entity:'project',entityId:no,action:'project.stage_previews',
      after:{selectionHash:hash,products:lines.length,pages:pages.length,sourceSha256:manifest.sourceSha256}}),
    guardStmt(db,`EXISTS (SELECT 1 FROM selection_sheets WHERE project_no=?1 AND client_id=?2 AND status='draft' AND confirmed_by IS NULL)
      AND (SELECT count(*) FROM selection_sheet_lines WHERE project_no=?1)=?3
      AND NOT EXISTS (SELECT 1 FROM mockups WHERE project_no=?1)
      AND NOT EXISTS (SELECT 1 FROM orders WHERE project_no=?1)`,[no,cid,lines.length])
  ];
  const stored=[];
  const cleanup=()=>Promise.all(stored.map(k=>env.MEDIA.delete(k).catch(()=>{})));
  try {
    for (const {key,raw} of pages) {
      await env.MEDIA.put(key,raw,{httpMetadata:{contentType:'image/webp'}});
      stored.push(key);
      const obj=await env.MEDIA.head(key);
      check(obj?.size===raw.length,'Image storage check failed.');
    }
  } catch(e) { await cleanup(); throw e; }
  try { await db.batch(stmts); }
  catch(e) {
    if(isBatchGuardError(e)) { await cleanup(); check(false,'The selection changed. Refresh the project before retrying.'); }
    // Never remove a possibly committed file after an ambiguous network error.
    if (/constraint failed|no such (column|table)|syntax error|D1_ERROR: .*trigger/i.test(e.message)) await cleanup();
    throw e;
  }
  return {ok:true,products:lines.length,pages:pages.length};
}
