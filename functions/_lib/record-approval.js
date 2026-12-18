// Import a completed, off-portal selection and design review into a published
// Showcase. The actor is always staff. No client session, signature or order.
import { guardStmt, isBatchGuardError } from './batch-guard.js';
import { auditStatement } from './audit.js';
import { ensureMockupSchema } from './selection-schema.js';
import { computeContentHash, phaseStmt, phaseAuditStmt } from './selection.js';
import { gate2ConditionSql, mockupSyncStatements } from './mockup-sql.js';
import { sniffImageType } from './upload-sniff.js';

const hex = /^[a-f0-9]{64}$/;
const sha = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), n => n.toString(16).padStart(2, '0')).join('');
const clean = (v, max) => typeof v === 'string' && v.trim() && v.length <= max && !/[\x00-\x1f]/.test(v);
function check(ok, message) {
  if (!ok) throw Object.assign(new Error(message), { invalidApproval: true });
}

// Only a dedicated, active company account may be named on the existing
// non-null foreign keys. Never attribute an import to an individual employee.
const accountSQL = `SELECT c.id, c.display_name FROM customers c
  JOIN clients cl ON cl.id=c.client_id JOIN client_users u ON u.customer_id=c.id AND u.client_id=c.client_id
  WHERE cl.id=?1 AND cl.status='active' AND c.status='active' AND u.status='active'
    AND u.role='client_admin' AND lower(c.display_name)=lower(cl.code) AND lower(c.username)=lower(cl.code)
    AND lower(c.email) LIKE '%@clients.cyndiglobal.invalid'
    AND (COALESCE(u.expires_at,'')='' OR julianday(u.expires_at)>julianday('now'))`;

export async function approvalAccount(db, cid) {
  const found = (await db.prepare(accountSQL).bind(cid).all()).results || [];
  return found.length === 1 ? found[0] : null;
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
  const account = await approvalAccount(db,cid);
  check(account && Number.isInteger(account.id), 'A dedicated company account is required.');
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
    const line={productId:product.product_id,sku:product.sku,note:product.note,files};
    line.linesHash=await computeContentHash([line]);
    line.designHash=await sha(new TextEncoder().encode(JSON.stringify(['mk3',1,[['A',line.note,files.map(f=>f.sha)]]])));
    lines.push(line);
  }
  check(used.size===Math.max(...used) && Array.from(form.keys()).length===used.size+2, 'Check the total number of pages.');
  const now=new Date().toISOString(), actor={actorKind:'cyndi_admin',actorId:username};
  const hash=await computeContentHash(lines), payload=JSON.stringify(lines);
  const args=[no,cid,manifest.title,manifest.clientCode,manifest.ownerName,p.user_id,p.updated_at,payload];
  check((await db.prepare('SELECT ('+eligible+') AS ok').bind(...args).first())?.ok, 'The project is no longer empty or its details changed.');
  const phase=(from,to)=>[phaseStmt(db,{projectNo:no,clientId:cid,from,to,now}),phaseAuditStmt(db,{projectNo:no,clientId:cid,from,to,now,actor})];
  const stmts=[
    guardStmt(db,eligible,args),
    guardStmt(db,'EXISTS ('+accountSQL+' AND c.id=?2)',[cid,account.id]),
    db.prepare(`INSERT INTO selection_sheets(project_no,client_id,status,revision,created_by,created_at,updated_at)
      VALUES(?1,?2,'draft',1,?3,?4,?4)`).bind(no,cid,username,now),
    db.prepare(`INSERT INTO selection_sheet_lines(project_no,line_no,product_id,note)
      SELECT ?1,CAST(key AS INTEGER)+1,json_extract(value,'$.productId'),json_extract(value,'$.note') FROM json_each(?2)`).bind(no,payload),
    db.prepare(`UPDATE selection_sheets SET status='confirmed',revision=2,content_hash=?2,confirmed_by=?3,confirmed_at=?4,updated_at=?4
      WHERE project_no=?1 AND status='draft' AND revision=1`).bind(no,hash,account.id,now),
    ...phase('SHOWCASE','SELECTION_CONFIRMED'),
    ...mockupSyncStatements(db,{projectNo:no,clientId:cid,revision:2,hash,now}),
    db.prepare(`INSERT INTO mockup_options(mockup_id,label,description,position,created_by,created_at)
      SELECT m.id,'A',l.note,1,?2,?3 FROM mockups m JOIN selection_sheet_lines l ON l.project_no=m.project_no AND l.product_id=m.product_id
      WHERE m.project_no=?1 AND m.status='todo'`).bind(no,username,now),
    db.prepare(`INSERT INTO mockup_files(mockup_id,option_id,label,r2_key,content_type,size_bytes,sha256,position,uploaded_by,created_at)
      SELECT m.id,o.id,json_extract(f.value,'$.label'),json_extract(f.value,'$.key'),'image/webp',json_extract(f.value,'$.size'),
        json_extract(f.value,'$.sha'),CAST(f.key AS INTEGER)+1,?3,?4
      FROM json_each(?2) j JOIN mockups m ON m.product_id=json_extract(j.value,'$.productId') AND m.project_no=?1
      JOIN mockup_options o ON o.mockup_id=m.id JOIN json_each(j.value,'$.files') f`).bind(no,payload,username,now),
    db.prepare(`UPDATE mockups SET status='submitted',round=1,submitted_at=?3,updated_at=?3,
      note='Approved offline. Recorded by Cyndi Global.',
      content_hash=(SELECT json_extract(value,'$.designHash') FROM json_each(?2) WHERE json_extract(value,'$.productId')=mockups.product_id),
      lines_hash=(SELECT json_extract(value,'$.linesHash') FROM json_each(?2) WHERE json_extract(value,'$.productId')=mockups.product_id)
      WHERE project_no=?1 AND status='todo' AND round=0`).bind(no,payload,now),
    db.prepare('UPDATE mockup_files SET round=1 WHERE round IS NULL AND mockup_id IN (SELECT id FROM mockups WHERE project_no=?1)').bind(no),
    db.prepare('UPDATE mockup_options SET round=1 WHERE round IS NULL AND mockup_id IN (SELECT id FROM mockups WHERE project_no=?1)').bind(no),
    db.prepare(`UPDATE mockups SET status='approved',decided_by=?2,decided_at=?3,updated_at=?3,picked_by=?2,picked_at=?3,
      picked_option_id=(SELECT id FROM mockup_options o WHERE o.mockup_id=mockups.id AND o.round=1)
      WHERE project_no=?1 AND status='submitted' AND round=1`).bind(no,account.id,now),
    guardStmt(db,gate2ConditionSql('?1','?2','?3'),[no,2,hash]),
    ...phase('SELECTION_CONFIRMED','MOCKUP_APPROVED'),
    db.prepare(`INSERT INTO client_project_activity(project_no,actor,actor_role,action,detail,created_at)
      VALUES(?1,'Cyndi Global','admin','offline_approval','Product selection and mockups approved offline. Recorded by Cyndi Global.',?2)`).bind(no,now),
    auditStatement(db,{at:now,...actor,clientId:cid,entity:'project',entityId:no,action:'project.record_offline_approval',
      after:{companyAccountId:account.id,selectionHash:hash,products:lines.length,pages:pages.length,sourceSha256:manifest.sourceSha256}}),
    guardStmt(db,`EXISTS (SELECT 1 FROM client_projects WHERE project_no=?1 AND client_id=?2 AND phase='MOCKUP_APPROVED')
      AND (SELECT count(*) FROM mockups WHERE project_no=?1 AND status='approved' AND picked_option_id IS NOT NULL)=?3
      AND (SELECT count(*) FROM mockup_files f JOIN mockups m ON m.id=f.mockup_id AND f.option_id=m.picked_option_id WHERE m.project_no=?1 AND f.round=1)=?4
      AND NOT EXISTS (SELECT 1 FROM orders WHERE project_no=?1)`,[no,cid,lines.length,pages.length])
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
