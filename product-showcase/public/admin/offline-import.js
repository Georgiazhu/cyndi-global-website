const $=id=>document.getElementById(id);
function node(tag,parent,txt=''){const e=document.createElement(tag);e.textContent=txt;parent.append(e);return e;}
function table(parent,title,rows) {
  const box=node('details',parent); node('summary',box,title+' · '+(rows?.length??'Check unavailable'));
  if(!rows?.length)return;
  const tbl=node('table',box),head=node('tr',tbl),columns=Object.keys(rows[0]);
  columns.forEach(k=>node('th',head,k.replace(/_/g,' ')));
  for(const row of rows){const tr=node('tr',tbl);for(const k of columns)node('td',tr,row[k]??'—');}
}
async function request(path,opts={}){
  const res=await fetch('/api/admin/'+path,{cache:'no-store',...opts});
  if(res.status===401)throw Error('Sign in to the admin console first.');
  const body=await res.json();
  if(!res.ok)throw Error(body.error||'Please refresh and try again.');
  return body;
}
async function review(){
  const project=new URLSearchParams(location.search).get('project'); if(!project)return;
  document.querySelector('input[name=project]').value=project;
  $('notice').textContent='Loading project…';
  const data=await request('offline-review?project='+encodeURIComponent(project));
  $('notice').textContent='';
  const p=data.project,root=$('review'); root.replaceChildren();
  node('h2',root,p.name+' · '+p.title);
  node('p',root,p.project_no+' · '+p.phase+' · '+(p.qty_estimate||'No estimate')+' units');
  if(p.phase==='SHOWCASE')node('p',root,'Project owner · '+(p.owner_name||'Unassigned')+' · Company account · '+(p.account_name||'Unavailable'));
  for(const [k,label] of Object.entries({projects:'Projects',orders:'Orders',shipments:'Linked shipments',receipts:'Warehouse receipts',ownership:'Order references',movements:'Stock movements',links:'Requisition links',stock:'Inventory',catalog:'Catalog',protections:'Current project records'}))table(root,label,data[k]);
  $('actions').replaceChildren();
  await portalCheck(data);addApprovedMockups(data);addUpload(data);addArtwork(data);await archiveControls(data);
}
review().catch(e=>{$('notice').textContent=e.message;$('notice').className='error';});
function button(parent,label,fn) {
  const b=node('button',parent,label); b.type='button';
  b.onclick=async()=>{b.disabled=true;try{await fn();}catch(e){$('notice').textContent=e.message;note.textContent=e.message;note.className='error';}finally{b.disabled=false;}};
  const note=node('output',parent);return b;
}
function addUpload(data){
  const p=data.project;
  if(p.phase!=='BRIEF')return;
  const box=node('section',$('actions'));node('h2',box,'Import an existing purchase order');
  node('p',box,'Use this only for an order already placed outside the portal. Choose the order JSON, design PDF, quote PDF, Excel quote, and one numbered image per line. This does not send an order or issue an invoice.');
  const label=node('label',box,'Order package '),input=node('input',label); input.type='file';input.multiple=true;
  const preview=node('div',box),notice=node('output',box),actions=node('div',box);
  let files=[],record,uploads={},pending=false;
  const slotsFor=f=>{
    if(/\.json$/i.test(f.name))return 'data';
    if(/\.xlsx$/i.test(f.name))return 'sheet';
    if(/\.pdf$/i.test(f.name))return /quot/i.test(f.name)?'quote':'design';
    const num=/^(\d{2})[-_ .]/.exec(f.name);
    if(num&&/\.(png|jpe?g|webp)$/i.test(f.name))return 'preview'+num[1];
    throw Error('Unexpected file: '+f.name);
  };
  async function inspect(){
    preview.replaceChildren();notice.textContent='';actions.replaceChildren();uploads={};record=null;
    const slots=new Map();for(const f of input.files){const slot=slotsFor(f);if(slots.has(slot))throw Error('Duplicate file for '+slot);slots.set(slot,f);}
    if(!['data','design','quote','sheet'].every(k=>slots.has(k)))throw Error('Required document missing.');
    const r=JSON.parse(await slots.get('data').text());slots.delete('data');
    if(!Array.isArray(r.lines)||!r.lines.length||r.lines.length>99||r.lines.length!==slots.size-3||r.currency!=='USD')throw Error('Check the order and preview count.');
    let qty=0,cents=0;
    const rows=r.lines.map((l,i)=>{
      if(!slots.has('preview'+String(i+1).padStart(2,'0')))throw Error('Missing preview for line '+(i+1));
      const v=l.qty*(Math.round(100*l.unit)+Math.round(100*l.print))+Math.round(100*l.setup);
      if(v!==Math.round(l.amount*100)||l.parts.reduce((a,b)=>a+b.qty,0)!==l.qty)throw Error('Check line '+(i+1));
      qty+=l.qty;cents+=v;
      return {line:i+1,sku:l.sku,product:l.name,option:l.variant,qty:l.qty,USD:l.amount.toFixed(2)};
    });
    if(qty!==r.pieces||Math.round(r.total*100)!==cents||p.qty_estimate&&qty!==p.qty_estimate)throw Error('Order totals do not match the project.');
    table(preview,'Order lines',rows);preview.querySelector('details').open=true;
    node('strong',preview,p.name+' · '+p.project_no+' · '+qty.toLocaleString('en-US')+' units · USD '+r.total.toFixed(2)+' · Awaiting invoice');
    record=r;files=[...slots];button(actions,'Stage encrypted files',upload);
  }
  input.onchange=()=>inspect().catch(e=>{notice.textContent=e.message;});
  async function upload(){
    if(pending)return;pending=true;input.disabled=true;
    try{
      const hex=b=>Array.from(new Uint8Array(b),x=>x.toString(16).padStart(2,'0')).join('');
      for(const [slot,file] of files){
        if(uploads[slot])continue;
        notice.textContent='Checking '+file.name+' · '+Object.keys(uploads).length+' of '+files.length+' ready';
        const sha=hex(await crypto.subtle.digest('SHA-256',await file.arrayBuffer()));
        const q=new URLSearchParams({projectNo:p.project_no,slot,sha256:sha});
        const check=await fetch('/api/admin/offline-files?'+q,{cache:'no-store'});
        let receipt;
        if(check.ok)receipt=await check.json();
        else if(check.status===404){
          const body=new FormData();body.set('projectNo',p.project_no);body.set('slot',slot);body.set('file',file);
          notice.textContent='Uploading '+file.name+' · '+Object.keys(uploads).length+' of '+files.length+' ready';
          receipt=await request('offline-files',{method:'POST',body});
        }else throw Error('Could not check the upload ('+check.status+').');
        if(receipt.sha256!==sha||receipt.size!==file.size||receipt.slot!==slot||!receipt.id)throw Error('File verification failed.');
        uploads[slot]=receipt.id;
      }
      notice.textContent=files.length+' files verified. No order has been posted yet.'; actions.replaceChildren();
      if(typeof confirmOrder==='function')confirmOrder(p,record,uploads,actions,notice);
    }finally{pending=false;input.disabled=false;}
  }
}
const send=(path,body)=>request(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
function confirmOrder(p,record,files,actions,notice){
  const label=node('label',actions);
  const check=node('input',label);check.type='checkbox';
  label.append(' I verified the offline selection, approved artwork, purchase order and price. No invoice has been issued.');
  const post=button(actions,'Record existing order',async()=>{
    if(!check.checked)return;
    const x=await send('offline-import',{action:'recordOfflineOrder',projectNo:p.project_no,clientCode:p.code,title:p.title,record,files,attested:true});
    actions.replaceChildren();
    notice.textContent=x.orderNo+' · Order recorded. Awaiting invoice.';
    node('a',actions,'View the project').href='/admin/project?project='+encodeURIComponent(p.project_no)+'&step=invoice';
    document.querySelector('input[type=file]').disabled=true;
  });post.disabled=true;check.onchange=()=>post.disabled=!check.checked;
}
async function checkSelection(files,p,count,showcase){
  const validHash=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
  const pages=new Map(),used=new Set(),skus=new Set();
  let manifest;
  for(const file of files){
    if(file.name==='selection.json'&&!manifest){manifest=file;continue;}
    const match=/^page-(0[1-9]|[1-9][0-9])\.webp$/.exec(file.name);
    if(!match||pages.has(+match[1]))throw Error('Unexpected or duplicate file: '+file.name);
    if(!file.size||file.size>3*1024*1024)throw Error('Choose a WebP up to 3 MB for '+file.name);
    pages.set(+match[1],file);
  }
  if(!manifest||manifest.size>512*1024||!pages.size)throw Error('Choose selection.json and its numbered WebP pages together.');
  let data;
  try{data=JSON.parse((await manifest.text()).replace(/^\uFEFF/,''));}catch{throw Error('Check the format of selection.json.');}
  if(data?.projectNo!==p.project_no||data.clientCode!==p.code||data.title!==p.title||data.ownerName!==p.owner_name)
    throw Error('Check the company, project number, title and account in selection.json.');
  if(!validHash(data.sourceSha256))throw Error('Check the source PDF checksum in selection.json.');
  if(!Array.isArray(data.products)||data.products.length!==count)throw Error('Include every Showcase product exactly once.');
  const rows=[];
  for(const product of data.products){
    const {sku,name,note,images}=product||{};
    if(typeof sku!=='string'||!sku.trim()||skus.has(sku)||typeof name!=='string'||!name.trim()||typeof note!=='string')
      throw Error('Check the product names, unique SKUs and notes.');
    if(!showcase.some(item=>item.sku===sku&&item.note===note))throw Error('Check the Showcase SKU and note for '+sku);
    skus.add(sku);
    if(!Array.isArray(images)||!images.length)throw Error('Missing mockups for '+sku);
    for(const image of images){
      const {page,sha256,label}=image||{};
      if(!Number.isInteger(page)||!pages.has(page)||used.has(page)||!validHash(sha256)||typeof label!=='string'||!label.trim())
        throw Error('Check the page numbers, labels and checksums for '+sku);
      const file=pages.get(page);
      const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',await file.arrayBuffer()));
      if(Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('')!==sha256)throw Error('Checksum mismatch for '+file.name);
      used.add(page);
    }
    rows.push({product:name,sku,note,pages:images.map(x=>x.page+' · '+x.label).join(', ')});
  }
  if(used.size!==pages.size||Math.max(...used)!==pages.size)throw Error('Check for missing or extra pages. Number pages consecutively from 01.');
  return {data,pages,rows};
}
function addApprovedMockups({project:p,protections,showcase}){
  const count=key=>protections?.find(row=>row.source===key)?.records;
  const products=count('project_showcase_items');
  if(p.phase!=='SHOWCASE'||!p.owner_name||!p.account_name||!Number.isInteger(products)||products<1||
    !Array.isArray(showcase)||showcase.length!==products||count('project_showcases')!==1||
    ['selection_sheets','selection_sheet_lines','orders','mockups','project_product_requests','offline_orders'].some(k=>count(k)!==0))return;
  const box=node('section',$('actions'));
  node('h2',box,'Record approved mockups');
  node('p',box,'Select selection.json and the numbered WebP pages for this project. This records prior approval and leaves the project ready for a purchase order. No order will be created.');
  const input=node('input',node('label',box,'Approved mockup package '));
  input.type='file';input.multiple=true;input.accept='.json,.webp';
  const preview=node('div',box),note=node('output',box),label=node('label',box),check=node('input',label);
  check.type='checkbox';check.disabled=true;
  label.append(' I verified that '+p.name+' approved this selection and these mockups offline. Record the approval under the company account '+p.account_name+' ('+p.code+').');
  const submit=node('button',box,'Record offline approval');
  submit.type='button';submit.disabled=true;
  let batch;
  check.onchange=()=>{submit.disabled=!batch||!check.checked||input.disabled;};
  input.onchange=async()=>{
    input.disabled=true;batch=null;check.disabled=true;check.checked=false;submit.disabled=true;
    preview.replaceChildren();note.className='';note.textContent='';
    try{
      if(!input.files.length)return;
      note.textContent='Checking files…';
      batch=await checkSelection(input.files,p,products,showcase);
      node('strong',preview,p.title+' · '+p.project_no+' · Project owner '+p.owner_name+' · Company account '+p.account_name+' ('+p.code+')');
      table(preview,'Review products and pages',batch.rows);
      preview.querySelector('details').open=true;
      note.textContent=products+' products · '+batch.pages.size+' pages verified';
      check.disabled=false;
    }catch(e){note.className='error';note.textContent=e.message;}
    finally{input.disabled=false;}
  };
  submit.onclick=async()=>{
    if(!batch||submit.disabled||!check.checked)return;
    input.disabled=true;check.disabled=true;submit.disabled=true;
    note.className='';note.textContent='Recording approved mockups…';
    try{
      const body=new FormData();
      body.set('manifest',JSON.stringify(batch.data));body.set('attested','yes');
      for(const [n,file] of batch.pages)body.set('page'+String(n).padStart(2,'0'),file);
      const result=await request('approved-mockups',{method:'POST',body});
      if(!result.ok||result.products!==products||result.pages!==batch.pages.size)
        throw Error('Could not verify the saved counts. Review the project before trying again.');
      note.textContent='Approval recorded · '+result.products+' products · '+result.pages+' pages · No order created';
      label.remove();submit.remove();
      node('a',box,'View approved mockups').href='/admin/project?project='+encodeURIComponent(p.project_no)+'&step=mockups';
    }catch(e){
      note.className='error';note.textContent=e.message;
      input.disabled=false;check.disabled=false;check.checked=false;
    }
  };
}
async function inspectArtwork(files,projectNo,orders){
  const pages=new Map();
  let manifest;
  for(const f of files){
    if(f.name==='proofs.json'&&!manifest){manifest=f;continue;}
    const match=/^page-(0[1-9]|[1-9][0-9])\.webp$/.exec(f.name);
    if(!match||pages.has(Number(match[1])))throw Error('Unexpected or duplicate file: '+f.name);
    if(!f.size||f.size>3*1024*1024)throw Error('Choose a WebP file up to 3 MB for '+f.name);
    pages.set(Number(match[1]),f);
  }
  if(!manifest||manifest.size>512*1024||!pages.size)throw Error('Choose proofs.json and its numbered WebP pages together.');
  let data;
  try{data=JSON.parse((await manifest.text()).replace(/^\uFEFF/,''));}catch{throw Error('Check the JSON format in proofs.json.');}
  if(data?.projectNo!==projectNo||!orders.some(o=>o.order_no===data.orderNo))throw Error('The selected project and order must match proofs.json.');
  if(!/^[0-9a-f]{64}$/.test(data.designSha256)||!Array.isArray(data.lines)||!data.lines.length||data.lines.length>99)throw Error('Check the design file checksum and order lines.');
  const used=new Set();
  const rows=data.lines.map((line,i)=>{
    if(!line?.sku||typeof line.variant!=='string'||!Array.isArray(line.proofs)||!line.proofs.length)throw Error('Check artwork for line '+(i+1)+'.');
    const kinds={product:[],packaging:[],detail:[]};
    for(const proof of line.proofs){
      if(!Number.isInteger(proof?.page)||!Object.hasOwn(kinds,proof.kind))throw Error('Check the page numbers and categories on line '+(i+1)+'.');
      if(!pages.has(proof.page))throw Error('Missing artwork for page '+proof.page+'.');
      used.add(proof.page);
      kinds[proof.kind].push(proof.page);
    }
    return {sku:line.sku,variant:line.variant,product:kinds.product.join(', '),packaging:kinds.packaging.join(', '),detail:kinds.detail.join(', ')};
  });
  if(used.size!==pages.size)throw Error('Remove any images that are not listed in proofs.json.');
  return {data,rows,pages:[...pages].sort(([a],[b])=>a-b)};
}
function addArtwork({project:p,orders,protections}){
  if(p.phase==='CANCELLED'||!protections?.some(r=>r.source==='offline_orders'&&r.records===1))return;
  const current=orders?.filter(o=>o.project_no===p.project_no&&o.status!=='cancelled');
  if(!current?.length)return;
  const box=node('section',$('actions'));
  node('h2',box,'Product and packaging mockups');
  node('p',box,'Select proofs.json and its images (page-01.webp, page-02.webp, etc.). Check the page assignments before publishing to this project.');
  const input=node('input',node('label',box,'Artwork package '));
  input.type='file';input.multiple=true;input.accept='.json,.webp';
  const preview=node('div',box),note=node('output',box),publish=node('button',box,'Publish mockups');
  publish.type='button';publish.disabled=true;
  let batch;
  input.onchange=async()=>{
    input.disabled=true;publish.disabled=true;batch=null;
    preview.replaceChildren();note.textContent='';note.className='';
    try{
      if(!input.files.length)return;
      batch=await inspectArtwork(input.files,p.project_no,current);
      node('strong',preview,p.name+' · '+p.project_no+' · '+batch.data.orderNo+' · '+batch.pages.length+' pages');
      table(preview,'Order lines and page numbers',batch.rows);
      preview.querySelector('details').open=true;
      publish.disabled=false;
    }catch(e){note.className='error';note.textContent=e.message;}
    finally{input.disabled=false;}
  };
  publish.onclick=async()=>{
    if(!batch||publish.disabled)return;
    input.disabled=true;publish.disabled=true;note.className='';
    const {data,pages}=batch,files={};
    let done=0,failed;
    const queue=pages.values();
    async function worker(){
      for(const [num,file] of queue){
        if(failed)return;
        try{
          const slot='page'+String(num).padStart(2,'0');
          const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',await file.arrayBuffer()));
          const sha=Array.from(hash,b=>b.toString(16).padStart(2,'0')).join('');
          const body=new FormData();body.set('projectNo',p.project_no);body.set('slot',slot);body.set('file',file);
          const r=await request('offline-files',{method:'POST',body});
          if(!r.id||r.slot!==slot||r.size!==file.size||r.sha256!==sha)throw Error('File verification failed.');
          files[slot]=r.id;
          note.textContent='Verified '+(++done)+' of '+pages.length+' pages…';
        }catch(e){failed=Error(file.name+' · '+e.message);return;}
      }
    }
    try{
      note.textContent='Uploading '+pages.length+' pages…';
      await Promise.all([worker(),worker(),worker()]);
      if(failed)throw failed;
      note.textContent='Publishing verified mockups…';
      const result=await send('offline-artwork',{...data,files:Object.fromEntries(Object.entries(files).sort())});
      if(!result.ok||result.pages!==pages.length||result.lines!==data.lines.length)throw Error('Check the project before retrying. The published counts could not be verified.');
      note.textContent='Mockups published · '+result.pages+' pages · '+result.lines+' order lines';
      publish.remove();
      node('a',box,'View mockups').href='/admin/project?project='+encodeURIComponent(p.project_no)+'&step=mockups';
    }catch(e){note.className='error';note.textContent=e.message;input.disabled=false;publish.disabled=false;}
  };
}
async function archiveControls(data){
  const p=data.project,root=$('actions');
  const box=node('details',root);node('summary',box,'Test data and recovery');
  const target={projectNo:p.project_no,clientCode:p.code};
  const {archives}=await request('test-archive?project='+encodeURIComponent(p.project_no));
  const stamp=a=>a.projects+' projects, '+a.orders+' orders, '+a.stock+' stock rows';
  for(const a of archives){
    const card=node('section',box);node('strong',card,(a.restored?'Restored':'Backed up')+' · '+stamp(a));
    node('p',card,a.createdAt+' · '+a.id);
    if(!a.restored)button(card,'Restore this backup',async()=>{
      if(!confirm('Restore '+stamp(a)+' for '+p.name+'? This will make the old data visible again.'))return;
      await send('test-archive',{...target,action:'restore',id:a.id});location.reload();
    });
  }
  if(!data.projects||!data.orders||!data.stock||!data.links||data.links.length||data.projects.length<2)return;
  const projects=data.projects.filter(x=>x.project_no!==p.project_no).map(x=>x.project_no);
  const orders=data.orders.filter(x=>x.project_no!==p.project_no&&/^(ORD-|SHOWCASE-)/.test(x.order_no)).map(x=>x.order_no);
  if(!data.shipments||!data.receipts||!data.ownership||!data.movements)return;
  const shipments=data.shipments.filter(x=>orders.includes(x.order_no)).map(x=>String(x.id));
  const stock=data.stock;
  const totals=stamp({projects:projects.length,orders:orders.length,stock:stock.length});
  node('p',box,'Keep '+p.project_no+' and its orders. Review all other projects, their orders, standalone Showcase orders and all stock below. Only proceed if every listed record is test data for '+p.name+'.');
  node('strong',box,totals+' · '+stock.reduce((s,x)=>s+x.available,0)+' units');
  if(shipments.length)node('p',box,'Also back up the linked test shipments and their events and photo references: '+shipments.join(', ')+'. Photos stay in storage.');
  node('p',box,projects.join(', '));node('p',box,orders.join(', '));node('p',box,stock.map(x=>x.sku).join(', '));
  const label=node('label',box,'Type the company code to archive these records: '),code=node('input',label);
  code.autocomplete='off';
  const btn=button(box,'Back up and archive test data',async()=>{
    if(code.value!==p.code||!confirm('Back up and archive only these test records for '+p.name+'? '+totals+'. Keep '+p.project_no+'.'))return;
    const r=await send('test-archive',{action:'archive',...target,projects,orders,stock,shipments});
    box.replaceChildren();node('strong',box,'Backup verified · '+stamp(r)+' · '+r.id);
    node('a',box,'Refresh review').href=location.href;
  });
  btn.disabled=true;code.oninput=()=>btn.disabled=code.value!==p.code;
}
async function portalCheck(data){
  const p=data.project;
  const link=node('a',$('review'),'View project');link.href='/admin/project?project='+encodeURIComponent(p.project_no);
  const panel=node('section',$('review'));node('strong',panel,'Client portal check');
  const check=button(panel,'Check client view',async()=>{
    const result=await request('offline-check?project='+encodeURIComponent(p.project_no));
    panel.replaceChildren();node('strong',panel,'Client view · '+p.name);
    for(const s of result.summary)node('p',panel,s);
    if(result.checks)for(const t of result.checks)node('p',panel,t);
  });
}
