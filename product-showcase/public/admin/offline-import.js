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
  for(const [k,label] of Object.entries({projects:'Projects',orders:'Orders',shipments:'Linked shipments',receipts:'Warehouse receipts',ownership:'Order references',movements:'Stock movements',links:'Requisition links',stock:'Inventory',catalog:'Catalog',protections:'Current project records'}))table(root,label,data[k]);
  $('actions').replaceChildren();
  await portalCheck(data);addUpload(data);await archiveControls(data);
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
