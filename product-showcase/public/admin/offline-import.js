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
  for(const [k,label] of Object.entries({projects:'Projects',orders:'Orders',links:'Requisition links',stock:'Inventory',catalog:'Catalog',protections:'Data protection rules'}))table(root,label,data[k]);
}
review().catch(e=>{$('notice').textContent=e.message;$('notice').className='error';});
