(function () {
'use strict';
const root = document.getElementById('view-insights');
const icons = {
  gallery:'M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2ZM3 16l5-5 5 5 3-3 5 5M15 8a1.25 1.25 0 1 0 2.5 0 1.25 1.25 0 1 0-2.5 0',
  voices:'M6 4h12a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H9l-6 4V7q0-3 3-3ZM7 9h10M7 13h6',
  info:'M12 22a10 10 0 1 1 0-20 10 10 0 0 1 0 20ZM12 11v5M12 7.3v.3',
  search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0ZM15 15l6 6',
  export:'M12 3v12m-5-5 5 5 5-5M4 15v4q0 2 2 2h12q2 0 2-2v-4',
  link:'M14 4h6v6M20 4l-10 10M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4',
  copy:'M9 8h10q2 0 2 2v9q0 2-2 2H9q-2 0-2-2v-9q0-2 2-2Zm7-4q0-2-2-2H5Q3 2 3 4v10',
  back:'M12 20V4m-7 7 7-7 7 7',
  stack:'M4 8h11q2 0 2 2v9q0 2-2 2H4q-2 0-2-2v-9q0-2 2-2ZM7 4h12q2 0 2 2v10',
  check:'M5 12l5 5L20 6'
};
const icon = key => '<svg aria-hidden="true" width="18" height="18" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="'+icons[key]+'"/></svg>';
const safe = v => String(v??'').replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const unique = a => [...new Set(a)];
const el = id => root.querySelector('#si-'+id);
const norm = s => String(s??'').normalize('NFKC').toLowerCase().replace(/[\s+._/\-]/g,'');
function searchText(s) {
  let t = norm(s);
  if (t.includes('hudsonrivertrading')) t+=' hrt';
  if (t.includes('susquehanna')) t+=' sig';
  if (t.includes('quberesearch')) t+=' qrt';
  if (t.includes('janestreet')) t+=' js';
  return t;
}
function matches(t,query) {
  return query.trim().split(/\s+/).every(word => t.includes(norm(word)));
}
function select(id, label, list) {
  return '<select id="si-'+id+'" aria-label="'+safe(label)+'">'+list.map(pair=>{
    const [value,caption]=Array.isArray(pair)?pair:[pair,pair];
    return '<option value="'+safe(value)+'">'+safe(caption)+'</option>';
  }).join('')+'</select>';
}
function search(id,label) {
  return '<label class="si-search">'+icon('search')+'<input type="search" autocomplete="off" id="si-'+id+'" placeholder="'+(id==='q'?'Search quotes or brands':'Search swag or brands')+'" aria-label="'+label+'"></label>';
}
const empty = (noun) => '<div class="si-empty"><strong>No '+noun+' found</strong><p>Try another search or clear the filters.</p><button class="si-outline" data-reset>Clear filters</button></div>';
async function requestAsset(name) {
  const res=await fetch('/api/client/insights?asset='+encodeURIComponent(name),{credentials:'same-origin',cache:'no-store'});
  if(res.status===401){location.replace(PortalNext.loginUrl()); throw new Error('Please sign in.');}
  if(!res.ok) throw new Error('Unavailable');
  return res;
}
const urls=new Map();
function assetUrl(name){
  if(!urls.has(name)){
    urls.set(name,requestAsset(name).then(r=>r.blob()).then(blob=>{
      if(blob.type!=='image/webp')throw new Error('Preview unavailable');
      return URL.createObjectURL(blob);
    }).catch(error=>{urls.delete(name);throw error;}));
  }
  return urls.get(name);
}
window.addEventListener('pagehide',e=>{
  if(!e.persisted)urls.forEach(p=>p.then(u=>URL.revokeObjectURL(u)).catch(()=>{}));
});
window.addEventListener('pageshow',e=>{if(e.persisted && root.classList.contains('active'))location.reload();});
// The issue index is independent of the two searchable report readers.
const oldTitle=document.title;
const archive=new Map(), mounted=new Map();
const offline=location.protocol==='file:' || location.protocol==='blob:';
const byMonth=(a,b)=>b.month.localeCompare(a.month);
const monthLabel=iso=>new Date(iso+'-01T00:00:00Z').toLocaleDateString('en-US',{month:'long',year:'numeric',timeZone:'UTC'});
const arrow='<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12h17m-7-7 7 7-7 7"/></svg>';
const imprint=label=>'<span class="mi-imprint">'+safe(label)+'</span>';
function reportUrl(slug){
  const u=new URL(location.href);
  if(offline){u.hash=slug?'report='+encodeURIComponent(slug):'';return u.href;}
  u.search='';u.hash='';
  u.searchParams.set('view','insights');
  if(slug)u.searchParams.set('insightReport',slug);
  return u.href;
}
function requestedReport(){
  const u=new URL(location.href), params=u.searchParams;
  if(offline)return new URLSearchParams(u.hash.slice(1)).get('report')||'';
  const old=params.get('insightTab');
  return params.get('insightReport')||({voices:'neurips-2026-global-community-voices',gallery:'neurips-2026-swag-gallery'}[old])||'';
}
function quoteArt(){
  const mark='M0 96C0 44 32 12 91 0L101 29Q53 48 51 83H111V184H0Z';
  let layers='';
  for(let i=36;i>=0;i--){
    const fill=i===0?'#fffdf5':i%3===0?'#201754':'#5543be';
    layers+='<path fill="'+fill+'" stroke="#241b5d" stroke-width="'+(i===0?1.9:0.8)+'" transform="translate('+i+' '+i*.93+')" d="'+mark+' M137 96C137 44 169 12 228 0L238 29Q190 48 188 83H248V184H137Z"/>';
  }
  return '<svg class="mi-art" viewBox="0 0 600 460" preserveAspectRatio="xMidYMid slice" fill="none" aria-hidden="true">'+
    '<g stroke="#6856C7" stroke-width="1" opacity=".34">'+Array.from({length:33},(_,i)=>'<ellipse cx="550" cy="65" rx="'+(67+i*10)+'" ry="'+(60+i*6.6)+'" transform="rotate(-30 550 65)"/>').join('')+'</g>'+
    '<circle cx="215" cy="164" r="88" fill="#ffb68b"/><g transform="translate(172 74) rotate(-7 142 110) scale(.99)">'+layers+'</g></svg>';
}
// Source logos from Simple Icons, CC0 (LinkedIn v13.0.0). Names and marks belong to their owners.
const channelMarks=[["xiaohongshu","RedNote","M22.405 9.879c.002.016.01.02.07.019h.725a.797.797 0 0 0 .78-.972.794.794 0 0 0-.884-.618.795.795 0 0 0-.692.794c0 .101-.002.666.001.777zm-11.509 4.808c-.203.001-1.353.004-1.685.003a2.528 2.528 0 0 1-.766-.126.025.025 0 0 0-.03.014L7.7 16.127a.025.025 0 0 0 .01.032c.111.06.336.124.495.124.66.01 1.32.002 1.981 0 .01 0 .02-.006.023-.015l.712-1.545a.025.025 0 0 0-.024-.036zM.477 9.91c-.071 0-.076.002-.076.01a.834.834 0 0 0-.01.08c-.027.397-.038.495-.234 3.06-.012.24-.034.389-.135.607-.026.057-.033.042.003.112.046.092.681 1.523.787 1.74.008.015.011.02.017.02.008 0 .033-.026.047-.044.147-.187.268-.391.371-.606.306-.635.44-1.325.486-1.706.014-.11.021-.22.03-.33l.204-2.616.022-.293c.003-.029 0-.033-.03-.034zm7.203 3.757a1.427 1.427 0 0 1-.135-.607c-.004-.084-.031-.39-.235-3.06a.443.443 0 0 0-.01-.082c-.004-.011-.052-.008-.076-.008h-1.48c-.03.001-.034.005-.03.034l.021.293c.076.982.153 1.964.233 2.946.05.4.186 1.085.487 1.706.103.215.223.419.37.606.015.018.037.051.048.049.02-.003.742-1.642.804-1.765.036-.07.03-.055.003-.112zm3.861-.913h-.872a.126.126 0 0 1-.116-.178l1.178-2.625a.025.025 0 0 0-.023-.035l-1.318-.003a.148.148 0 0 1-.135-.21l.876-1.954a.025.025 0 0 0-.023-.035h-1.56c-.01 0-.02.006-.024.015l-.926 2.068c-.085.169-.314.634-.399.938a.534.534 0 0 0-.02.191.46.46 0 0 0 .23.378.981.981 0 0 0 .46.119h.59c.041 0-.688 1.482-.834 1.972a.53.53 0 0 0-.023.172.465.465 0 0 0 .23.398c.15.092.342.12.475.12l1.66-.001c.01 0 .02-.006.023-.015l.575-1.28a.025.025 0 0 0-.024-.035zm-6.93-4.937H3.1a.032.032 0 0 0-.034.033c0 1.048-.01 2.795-.01 6.829 0 .288-.269.262-.28.262h-.74c-.04.001-.044.004-.04.047.001.037.465 1.064.555 1.263.01.02.03.033.051.033.157.003.767.009.938-.014.153-.02.3-.06.438-.132.3-.156.49-.419.595-.765.052-.172.075-.353.075-.533.002-2.33 0-4.66-.007-6.991a.032.032 0 0 0-.032-.032zm11.784 6.896c0-.014-.01-.021-.024-.022h-1.465c-.048-.001-.049-.002-.05-.049v-4.66c0-.072-.005-.07.07-.07h.863c.08 0 .075.004.075-.074V8.393c0-.082.006-.076-.08-.076h-3.5c-.064 0-.075-.006-.075.073v1.445c0 .083-.006.077.08.077h.854c.075 0 .07-.004.07.07v4.624c0 .095.008.084-.085.084-.37 0-1.11-.002-1.304 0-.048.001-.06.03-.06.03l-.697 1.519s-.014.025-.008.036c.006.01.013.008.058.008 1.748.003 3.495.002 5.243.002.03-.001.034-.006.035-.033v-1.539zm4.177-3.43c0 .013-.007.023-.02.024-.346.006-.692.004-1.037.004-.014-.002-.022-.01-.022-.024-.005-.434-.007-.869-.01-1.303 0-.072-.006-.071.07-.07l.733-.003c.041 0 .081.002.12.015.093.025.16.107.165.204.006.431.002 1.153.001 1.153zm2.67.244a1.953 1.953 0 0 0-.883-.222h-.18c-.04-.001-.04-.003-.042-.04V10.21c0-.132-.007-.263-.025-.394a1.823 1.823 0 0 0-.153-.53 1.533 1.533 0 0 0-.677-.71 2.167 2.167 0 0 0-1-.258c-.153-.003-.567 0-.72 0-.07 0-.068.004-.068-.065V7.76c0-.031-.01-.041-.046-.039H17.93s-.016 0-.023.007c-.006.006-.008.012-.008.023v.546c-.008.036-.057.015-.082.022h-.95c-.022.002-.028.008-.03.032v1.481c0 .09-.004.082.082.082h.913c.082 0 .072.128.072.128V11.19s.003.117-.06.117h-1.482c-.068 0-.06.082-.06.082v1.445s-.01.068.064.068h1.457c.082 0 .076-.006.076.079v3.225c0 .088-.007.081.082.081h1.43c.09 0 .082.007.082-.08v-3.27c0-.029.006-.035.033-.035l2.323-.003c.098 0 .191.02.28.061a.46.46 0 0 1 .274.407c.008.395.003.79.003 1.185 0 .259-.107.367-.33.367h-1.218c-.023.002-.029.008-.028.033.184.437.374.871.57 1.303a.045.045 0 0 0 .04.026c.17.005.34.002.51.003.15-.002.517.004.666-.01a2.03 2.03 0 0 0 .408-.075c.59-.18.975-.698.976-1.313v-1.981c0-.128-.01-.254-.034-.38 0 .078-.029-.641-.724-.998z"],["reddit","Reddit","M12 0C5.373 0 0 5.373 0 12c0 3.314 1.343 6.314 3.515 8.485l-2.286 2.286C.775 23.225 1.097 24 1.738 24H12c6.627 0 12-5.373 12-12S18.627 0 12 0Zm4.388 3.199c1.104 0 1.999.895 1.999 1.999 0 1.105-.895 2-1.999 2-.946 0-1.739-.657-1.947-1.539v.002c-1.147.162-2.032 1.15-2.032 2.341v.007c1.776.067 3.4.567 4.686 1.363.473-.363 1.064-.58 1.707-.58 1.547 0 2.802 1.254 2.802 2.802 0 1.117-.655 2.081-1.601 2.531-.088 3.256-3.637 5.876-7.997 5.876-4.361 0-7.905-2.617-7.998-5.87-.954-.447-1.614-1.415-1.614-2.538 0-1.548 1.255-2.802 2.803-2.802.645 0 1.239.218 1.712.585 1.275-.79 2.881-1.291 4.64-1.365v-.01c0-1.663 1.263-3.034 2.88-3.207.188-.911.993-1.595 1.959-1.595Zm-8.085 8.376c-.784 0-1.459.78-1.506 1.797-.047 1.016.64 1.429 1.426 1.429.786 0 1.371-.369 1.418-1.385.047-1.017-.553-1.841-1.338-1.841Zm7.406 0c-.786 0-1.385.824-1.338 1.841.047 1.017.634 1.385 1.418 1.385.785 0 1.473-.413 1.426-1.429-.046-1.017-.721-1.797-1.506-1.797Zm-3.703 4.013c-.974 0-1.907.048-2.77.135-.147.015-.241.168-.183.305.483 1.154 1.622 1.964 2.953 1.964 1.33 0 2.47-.81 2.953-1.964.057-.137-.037-.29-.184-.305-.863-.087-1.795-.135-2.769-.135Z"],["linkedin","LinkedIn","M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433c-1.144 0-2.063-.926-2.063-2.065 0-1.138.92-2.063 2.063-2.063 1.14 0 2.064.925 2.064 2.063 0 1.139-.925 2.065-2.064 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z"],["x","X","M14.234 10.162 22.977 0h-2.072l-7.591 8.824L7.251 0H.258l9.168 13.343L.258 24H2.33l8.016-9.318L16.749 24h6.993zm-2.837 3.299-.929-1.329L3.076 1.56h3.182l5.965 8.532.929 1.329 7.754 11.09h-3.182z"]];
function socialArtwork(){
  return quoteArt()+'<div class="mi-logos" role="img" aria-label="Platforms we follow. RedNote, Reddit, LinkedIn and X. See About this report for verified sources.">'+
    channelMarks.map(([brand,name,d])=>'<span class="mi-mark mi-mark-'+brand+'" title="'+name+'"><svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><path d="'+d+'"/></svg></span>').join('')+'</div>';
}
const evidenceReaders=new Map();
const narrow=window.matchMedia('(max-width: 760px)');
function evidenceButton(entry,group,text) {
  return '<button type="button" class="mi-evidence" disabled data-sources="'+safe(entry.refs.join(','))+'" data-set="'+safe(entry.title)+'" aria-label="'+safe(text+' for '+entry.title)+'">'+safe(text)+' '+arrow+'</button>';
}
function findings(report){
  if(!report.findings?.length)return '';
  const isVoice=report.kind==='voices';
  const collapsed=narrow.matches&&!isVoice;
  const cards=report.findings.map((p,i)=>'<section class="mi-point"><h3><span>0'+(i+1)+'</span>'+safe(p.title)+'</h3><p>'+safe(p.body)+'</p>'+
     evidenceButton(p,'findings','View '+p.refs.length+(isVoice?' quotes':' items'))+'</section>').join('');
  const details=report.hrt||[];
  const ids=unique(details.flatMap(p=>p.refs));
  const hrt=details.length?'<div class="mi-hrt"><div class="mi-feedback"><h3>What people said about HRT</h3>'+
    evidenceButton({title:'HRT feedback',refs:ids},'all','View all '+ids.length+' mentions')+'</div><p>'+safe(report.hrtSummary)+'</p>'+
    '<details class="mi-breakdown" open><summary>Breakdown by context</summary><div>'+details.map((p,i)=>'<section><h4>'+safe(p.title)+'</h4><p>'+safe(p.body)+'</p>'+
      evidenceButton(p,'hrt',p.refs.length===1?'View quote':'View '+p.refs.length+' quotes')+'</section>').join('')+'</div></details></div>':'';
  const action=report.recommendations?.length
    ? '<section class="mi-action-note mi-recommendations"><h3>For HRT</h3><ol>'+
      report.recommendations.map(p=>'<li><strong>'+safe(p.title)+'</strong> '+safe(p.body)+'</li>').join('')+'</ol></section>'
    : '<p class="mi-action-note"><b>For HRT</b> '+safe(report.action)+'</p>';
  return '<section class="mi-findings" aria-label="Cyndi Research findings">'+
     '<div class="mi-strip"><h2>Key findings</h2><button class="mi-toggle" type="button" aria-controls="mi-expanded" aria-expanded="'+String(!collapsed)+'"><span>Details</span><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button></div>'+
     '<div id="mi-expanded"'+(collapsed?' hidden':'')+'><div class="mi-points mi-points-'+report.kind+'">'+cards+'</div>'+hrt+'</div>'+
     '<div class="mi-brief"><p>'+safe(report.brief)+'</p>'+(details.length?evidenceButton({title:'HRT feedback',refs:ids},'all','View all '+ids.length+' HRT mentions'):'')+'</div>'+
     action+'</section>';
}
function linkFindings(report){
  if(selected!==report.slug)return;
  const reader=evidenceReaders.get(report.kind);
  if(!reader||!root.querySelector('.mi-findings'))return;
  for(const b of root.querySelectorAll('.mi-evidence')){
    b.disabled=false;
    b.onclick=()=>reader(b.dataset.set,b.dataset.sources.split(','));
  }
}
// Both readers can show a curated source set, then filter or export just those records.
function evidenceFilter(kind,target,clear,refresh){
  const tag=document.createElement('div');
  tag.className='mi-selection';
  tag.hidden=true;tag.tabIndex=-1;
  tag.innerHTML='<strong></strong><button type="button">Show all</button>';
  target.prepend(tag);
  let ids;
  function reset(){ids=null;tag.hidden=true;}
  tag.querySelector('button').onclick=()=>{reset();clear();refresh();target.querySelector('input[type=search]').focus({preventScroll:true});};
  evidenceReaders.set(kind,(label,keys)=>{
    clear();
    ids=new Set(keys);
    tag.querySelector('strong').textContent=label;
    tag.hidden=false;
    refresh();
    tag.focus({preventScroll:true});
    tag.scrollIntoView({block:'start'});
  });
  return {reset,active:()=>!!ids,accept:item=>!ids||ids.has(item.id)};
}

function coverByline(r){
  return '<div class="mi-byline">'+imprint(r.series)+'<span>No. '+safe(r.number)+'</span></div>';
}
function featureCover(r){
  return '<article class="mi-entry mi-feature"><a class="mi-report-link" href="'+safe(reportUrl(r.slug))+'" data-report="'+safe(r.slug)+'" aria-labelledby="mi-title-'+safe(r.slug)+'">'+
    '<div class="mi-cover"><img hidden alt="'+safe(r.alt)+'" data-cover="'+safe(r.image)+'"></div>'+
    '<div class="mi-summary">'+coverByline(r)+
    '<h3 id="mi-title-'+safe(r.slug)+'">'+safe(r.kicker)+' <em>'+safe(r.title)+'</em></h3>'+
    '<p>'+safe(r.deck)+'</p><div class="mi-foot"><span>'+safe(r.meta)+'</span><strong>Read article '+arrow+'</strong></div></div>'+
    '</a></article>';
}
function cover(r){
  if(r.kind==='feature')return featureCover(r);
  const artwork=r.image?'<img alt="'+safe(r.alt)+'" data-cover="'+safe(r.image)+'">':socialArtwork();
  return '<article class="mi-entry"><a class="mi-report-link" href="'+safe(reportUrl(r.slug))+'" data-report="'+safe(r.slug)+'" aria-labelledby="mi-title-'+safe(r.slug)+'">'+
    '<div class="mi-cover mi-'+r.kind+'">'+artwork+
    coverByline(r)+
    '<h3 id="mi-title-'+safe(r.slug)+'"><span>'+safe(r.kicker)+'</span>'+safe(r.title)+'</h3></div>'+
    '<div class="mi-summary"><p>'+safe(r.deck)+'</p><div class="mi-foot"><span>'+safe(r.meta)+'</span><strong>Read report '+arrow+'</strong></div></div>'+
    '</a></article>';
}
function issueCard(issue){
  const date=monthLabel(issue.month);
  const list=issue.reports.map((item,i)=>{
    // Keep the first feature's published number stable when the shelf is reordered.
    const number=item.number ?? (item.source==='feature-01.json' ? 3 : i+1);
    const r={...item,series:issue.series,date,number:String(number).padStart(2,'0')};
    if(!['voices','gallery','feature'].includes(r.kind)||!/^[-a-z0-9]+$/.test(r.slug)||archive.has(r.slug))throw new Error('Bad report');
    archive.set(r.slug,r);
    return cover(r);
  });
  return '<section class="mi-issue"><div class="mi-issue-head"><h2>'+safe(issue.topic)+'</h2><i></i><time datetime="'+safe(issue.month)+'">'+safe(date)+'</time></div>'+
     '<div class="mi-shelf">'+list.join('')+'</div></section>';
}
function loadCovers(){
  for(const img of el('home').querySelectorAll('[data-cover]:not([src])')){
    img.hidden=true;
    assetUrl(img.dataset.cover).then(u=>{img.onload=()=>{img.hidden=false;};img.src=u;}).catch(()=>{img.hidden=true;});
  }
}
function reportHeader(r){
  return '<div class="mi-row"><a class="mi-return" data-report="" href="'+safe(reportUrl(''))+'">'+arrow+'Swag Insights</a>'+
    '<button id="si-about" class="si-action" aria-expanded="false" aria-controls="si-info">'+icon('info')+'<span>About this report</span></button></div>'+
    '<div class="mi-report-heading"><div class="mi-caption">'+imprint(r.series)+'<span>'+safe(r.date)+'</span></div>'+
    '<h1 tabindex="-1"><span>'+safe(r.kicker)+'</span> '+safe(r.title)+'</h1><p>'+safe(r.lead)+'</p></div>'+
    '<div id="si-info" hidden>'+r.notes.map(text=>'<p>'+safe(text)+'</p>').join('')+'</div>'+findings(r);
}
function fail(box,retry){
  box.innerHTML='<div class="si-empty" role="alert"><p>We couldn’t load this page.</p><button type="button" class="si-outline">Try again</button></div>';
  box.querySelector('button').onclick=retry;
}
async function openReader(r) {
  if(mounted.get(r.kind)===r.slug){
    if(r.kind!=='feature')linkFindings(r);
    return;
  }
  const target=el(r.kind);
  evidenceReaders.delete(r.kind);
  mounted.set(r.kind,r.slug);
  target.innerHTML='<div class="si-empty" role="status">Loading '+safe(r.title)+'…</div>';
  try {
    const data=await (await requestAsset(r.source)).json();
    if(mounted.get(r.kind)!==r.slug)return;
    if(r.kind==='feature'){
      if(typeof data.html!=='string'||!data.html.startsWith('<!doctype html>'))throw new Error('Invalid article');
      const frame=document.createElement('iframe');
      frame.title=r.kicker+' '+r.title;
      // Keep the editorial document isolated from portal storage, cookies and markup.
      frame.setAttribute('sandbox','allow-scripts allow-popups allow-popups-to-escape-sandbox');
      frame.referrerPolicy='no-referrer';
      frame.srcdoc=data.html;
      target.replaceChildren(frame);
      return;
    }
    if(r.kind==='gallery'){
      document.getElementById('si-viewer')?.remove();
      gallery(target,data);
    }else voices(target,data);
    linkFindings(r);
  }catch{
    if(mounted.get(r.kind)!==r.slug)return;
    mounted.delete(r.kind);
    fail(target,()=>openReader(r));
  }
}
let selected=null;
function sync(focus=false){
  if(!root.classList.contains('active')){
    document.getElementById('si-viewer')?.close();
    selected=null;document.title=oldTitle;return;
  }
  if(!el('home'))return;
  const r=archive.get(requestedReport());
  const slug=r?.slug||'';
  if(selected===slug)return;
  selected=slug;
  document.getElementById('si-viewer')?.close();
  el('home').hidden=!!r;
  el('report').hidden=!r;
  el('gallery').hidden=r?.kind!=='gallery';
  el('voices').hidden=r?.kind!=='voices';
  const feature=r?.kind==='feature';
  el('feature').hidden=!feature;
  if(!feature){
    mounted.delete('feature');
    el('feature').replaceChildren();
  }
  document.title=(r?r.kicker+' · '+r.title:'Swag Insights')+' | Cyndi Global';
  if(feature){
    el('headline').innerHTML='<div class="mi-row"><a class="mi-return" data-report="" href="'+safe(reportUrl(''))+'">'+arrow+'Swag Insights</a></div>';
    openReader(r);
  }else if(r){
    el('headline').innerHTML=reportHeader(r);
    el('about').onclick=()=>{
      el('info').hidden=!el('info').hidden;
      el('about').setAttribute('aria-expanded',String(!el('info').hidden));
    };
    const toggle=el('headline').querySelector('.mi-toggle');
    if(toggle)toggle.onclick=()=>{
      const detail=document.getElementById('mi-expanded');
      detail.hidden=!detail.hidden;
      toggle.setAttribute('aria-expanded',String(!detail.hidden));
    };
    openReader(r);
  }else loadCovers();
  if(focus){
    root.querySelector(feature?'#si-headline a':r?'#si-headline h1':'#si-home h1').focus({preventScroll:true});
    window.scrollTo(0,0);
  }
}
function navigate(slug){
  const next=reportUrl(slug);
  if(next!==location.href){
    try {history.pushState(null,'',next);} catch {location.href=next;return;}
  }
  sync(true);
}
async function startMagazine(){
  root.innerHTML='<div class="si-empty" role="status">Loading Swag Insights…</div>';
  try{
    const [data,features]=await Promise.all([
      requestAsset('editions.json').then(res=>res.json()),
      requestAsset('features.json').then(res=>res.json()).catch(()=>null)
    ]);
    archive.clear();
    const issues=[...(features?.issues||[]),...data.issues].sort(byMonth).map(issueCard).join('');
    const retry=features?'':'<button type="button" class="si-outline" id="si-retry-features">Reload featured articles</button>';
    root.innerHTML='<div id="si-home"><div class="mi-intro"><h1 tabindex="-1">Swag Insights</h1>'+
      '<p>'+safe(data.intro)+'</p></div>'+retry+issues+'</div>'+
      '<article id="si-report" hidden><div id="si-headline"></div><div id="si-gallery" hidden></div><div id="si-voices" hidden></div><div id="si-feature" hidden></div></article>'+
      '<button id="si-top" aria-label="Back to top" title="Back to top" hidden>'+icon('back')+'</button>';
    if(!features)el('retry-features').onclick=startMagazine;
    selected=null;
    mounted.clear();
    el('top').onclick=()=>window.scrollTo(0,0);
    sync();
  }catch{fail(root,startMagazine);}
}
root.addEventListener('click',e=>{
  const a=e.target.closest('a[data-report]');
  if(!a||e.metaKey||e.ctrlKey||e.altKey||e.shiftKey||e.button!==0||e.defaultPrevented)return;
  e.preventDefault();navigate(a.dataset.report);
});
root.addEventListener('insights-home',()=>navigate(''));
window.addEventListener('scroll',()=>{if(el('top'))el('top').hidden=window.scrollY<600;},{passive:true});
window.addEventListener('popstate',()=>sync());
if(offline)window.addEventListener('hashchange',()=>sync());
new MutationObserver(()=>sync()).observe(root,{attributes:true,attributeFilter:['class']});
startMagazine();

function gallery(target, data) {
  const {items,photos,cats,firms}=data;
  const modal=createPhotoViewer(data,assetUrl);
  const byId=new Map(photos.map(p=>[p.id,p]));
  const isUnverified=i=>i.year!=='2025'&&!i.count;
  const productIndex=items.map(i=>searchText([i.firm,i.cat,i.name,i.id,i.note,...i.pics].join(' ')));
  const photoIndex=photos.map(p=>searchText([p.id,p.file,p.brands,p.note].join(' ')));
  const modes={cat:'By category',firm:'By company',photos:'Photos'};
  target.innerHTML='<div class="si-filters">'+search('find','Search products or companies')+
    select('company','Company',[['','All companies'],...unique(items.map(i=>i.firm)).sort((a,b)=>a.localeCompare(b))])+
    select('category','Category',[['','All categories'],...cats])+
    select('year','Event',[['2026','NeurIPS 2026'],['2025','NeurIPS 2025'],['','All years']])+
    '<button class="si-reset" data-reset>Reset</button></div>'+
    '<div class="si-line"><div class="si-segment" role="group" aria-label="Browse gallery">'+Object.entries(modes).map(([k,label])=>'<button data-mode="'+k+'" aria-pressed="'+(k==='cat')+'">'+label+'</button>').join('')+
    '</div><div class="si-line-end">'+select('confidence','Identification status',[['','All entries'],['verified','Identified'],['unverified','Unverified']])+'<span id="si-total" role="status"></span></div></div>'+
    '<div id="si-gallery-results"></div>';
  let mode='cat', currentPhotos=[];
  const results=el('gallery-results');
  function clearFilters(){
    for(const select of target.querySelectorAll('select'))select.selectedIndex=0;
    el('find').value='';
  }
  const subset=evidenceFilter('gallery',target,()=>{clearFilters();mode='cat';},update);
  const observer=new IntersectionObserver(entries=>{
    for(const entry of entries)if(entry.isIntersecting){
      const shot=entry.target;
      observer.unobserve(shot);
      assetUrl(shot.dataset.sheet).then(url=>{
        shot.style.backgroundImage='url("'+url+'")';
        shot.classList.add('si-ready');
      }).catch(()=>{shot.textContent='Open to view photo';});
    }
  },{rootMargin:'320px 0px'});
  function thumbnail(type,idx,badge=''){
    const sheet=type+'-'+Math.floor(idx/16)+'.webp';
    const x=(idx%4)*100/3,y=(Math.floor(idx/4)%4)*100/3;
    return '<span class="si-visual"><span class="si-preview" data-sheet="'+sheet+'" style="background-position:'+x+'% '+y+'%"></span>'+badge+'</span>';
  }
  function card(i){
    const badge=i.pics.length>1?'<span class="si-badge">'+icon('stack')+i.pics.length+'</span>':'';
    const status=i.year==='2025'?'2025':isUnverified(i)?'Unverified':'';
    return '<button class="si-product" data-product="'+i.idx+'" aria-haspopup="dialog">'+thumbnail('p',i.idx,badge)+
      '<span class="si-caption"><span class="si-company">'+safe(mode==='cat'?i.firm:i.cat)+(status?'<em>'+status+'</em>':'')+'</span><strong>'+safe(i.name)+'</strong></span></button>';
  }
  function photoCard(p){
    const count=items.filter(i=>i.pics.includes(p.id)).length;
    const kind=/\.(MOV|MP4)$/i.test(p.file)?'Video still':'Photo';
    return '<button class="si-product" data-photo="'+p.id+'" aria-haspopup="dialog">'+thumbnail('f',p.idx)+
      '<span class="si-caption"><span class="si-company">'+kind+' '+p.id+' · '+count+' linked '+(count===1?'item':'items')+'</span><strong>'+safe(p.brands||p.note)+'</strong></span></button>';
  }
  function update(){
    observer.disconnect();
    const year=el('year').value, company=el('company').value, cat=el('category').value, q=el('find').value;
    el('confidence').hidden=year==='2025';
    const status=year==='2025'?'':el('confidence').value;
    const valid=i=>subset.accept(i)&&(!year||i.year===year)&&(!cat||i.cat===cat)&&(!company||i.firm===company)&&
      (!status||(status==='verified'?!!i.count:!i.count&&i.year!=='2025'));
    const filtered=items.filter(i=>valid(i)&&matches(productIndex[i.idx],q));
    const photosOnly=mode==='photos';
    currentPhotos=photos.filter(p=>(!year||p.year===year)&&(
      filtered.some(i=>i.pics.includes(p.id)) ||
      ((!subset.active()&&!cat&&!company&&!status||items.some(i=>valid(i)&&i.pics.includes(p.id))) && matches(photoIndex[p.idx],q))
    ));
    const count=photosOnly?currentPhotos.length:filtered.length;
    el('total').textContent=count+(photosOnly?(count===1?' photo':' photos'):(count===1?' item':' items'));
    const keys=photosOnly?['2026','2025']:mode==='cat'?cats:firms;
    let groups='';
    for(const key of unique([...keys,...(photosOnly?[]:filtered.map(i=>i[mode]))])){
      const rows=photosOnly?currentPhotos.filter(p=>p.year===key):filtered.filter(i=>i[mode]===key);
      if(!rows.length)continue;
      groups+='<div class="si-group"><h2>'+safe(photosOnly?'NeurIPS '+key:key)+' <span>'+rows.length+'</span></h2><div class="si-grid">'+rows.map(photosOnly?photoCard:card).join('')+'</div></div>';
    }
    results.innerHTML=groups||empty('items');
    for(const img of results.querySelectorAll('[data-sheet]'))observer.observe(img);
    target.querySelectorAll('[data-mode]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.mode===mode)));
    target.querySelector('.si-reset').disabled=!subset.active()&&!company&&!cat&&!status&&year==='2026'&&!q;
  }
  let timer;
  el('find').oninput=()=>{clearTimeout(timer);timer=setTimeout(update,120);};
  for(const select of target.querySelectorAll('select'))select.onchange=update;
  target.onclick=e=>{
    const b=e.target.closest('button');
    if(!b)return;
    if(b.hasAttribute('data-reset')){
      subset.reset();clearFilters();update();
    }else if(b.dataset.mode){mode=b.dataset.mode;update();}
    else if(b.dataset.product!=null){
      const item=items[Number(b.dataset.product)];
      const specific=el('find').value.match(/\b\d{4}\b/)?.[0];
      const initial=item.pics.includes(specific)?specific:String(item.focus?.[0]||item.pics[0]);
      if(byId.has(initial))modal(initial,item,item.pics);
    }else if(b.dataset.photo){modal(b.dataset.photo,null,currentPhotos.map(p=>p.id));}
  };
  update();
}

function voices(target,rows){
  const groups=unique(rows.map(x=>x.group));
  const index=rows.map(({url,url2,hrt,...row})=>searchText(Object.values(row).join(' ')+(hrt?' Hudson River Trading':'')));
  const byId=new Map(rows.map(x=>[x.id,x]));
  const list=(k,all)=>[['',all],...unique(rows.map(x=>x[k])).sort()];
  target.innerHTML='<div class="si-filters">'+search('q','Search quotes, brands or products')+
    select('group','Discussion group',[['','All discussions'],...groups.map(g=>[g,g+' ('+rows.filter(r=>r.group===g).length+')'])])+
    select('topic','Category',list('category','All categories'))+
    select('platform','Platform',list('platform','All platforms'))+
    '<button class="si-reset" data-reset>Reset</button></div>'+
    '<div class="si-line si-actions"><div class="si-line-end"><strong id="si-tally" role="status"></strong>'+
    '<label class="si-check"><input type="checkbox" id="si-high"> Reddit replies with 100+ points</label></div>'+
    '<div class="si-line-end">'+select('sort','Sort quotes',[['','Featured'],['popular','Top Reddit replies'],['new','Newest first'],['old','Oldest first']])+
    '<button class="si-outline" id="si-export">'+icon('export')+'Export CSV</button></div></div>'+
    '<div id="si-results"></div><button class="si-outline" id="si-next">Show more</button>';
  let filtered=[],shown=0;
  const results=el('results');
  function clearFilters(){
    for(const s of target.querySelectorAll('select'))s.selectedIndex=0;
    el('q').value='';el('high').checked=false;
  }
  const subset=evidenceFilter('voices',target,clearFilters,update);
  const url = s=>{
    try {
      const u=new URL(s);
      return ['https:','http:'].includes(u.protocol)&&!u.username&&!u.password?u.href:'';
    } catch {return '';}
  };
  function sourceLink(href,text) {
    return url(href)?'<a href="'+safe(url(href))+'" target="_blank" rel="noreferrer noopener">'+text+icon('link')+'</a>':'';
  }
  function quoteCard(x) {
    const cn=x.original?'<details class="si-orig"><summary>Original Chinese</summary><p lang="zh">'+safe(x.original)+'</p></details>':'';
    const user=/^(?:Author unavailable|Unknown|Unavailable|Not shown|Not listed)$/i.test(x.author)?'':safe(x.author)+' · ';
    const score=x.score&&/\d/.test(x.score)?'<span class="si-score'+(x.value>=100?' si-hot':'')+'">'+safe(x.score.replace(' · Post score unverified',''))+'</span>':'';
    const source=x.url2&&x.platform==='X'?sourceLink(x.url2,'View on X')+sourceLink(x.url,'Mirror'):sourceLink(x.url,'Source')+sourceLink(x.url2,'Alternate');
    return '<article class="si-quote" data-quote-id="'+safe(x.id)+'"><div class="si-card-top"><div class="si-who"><strong>'+safe(x.platform)+'</strong><span>'+user+safe(x.date)+'</span></div>'+score+'</div>'+
      '<blockquote>“'+safe(x.quote)+'”</blockquote>'+cn+
      '<div class="si-topics"><span>'+safe(x.group)+'</span><span>'+safe(x.product)+'</span>'+(x.uncertain?'<span class="mi-uncertain">Company unconfirmed</span>':'')+'</div>'+
      '<details><summary>Context &amp; notes</summary><p><b>'+safe(x.event)+'</b></p><p>'+safe(x.note)+'</p><p>'+safe(x.id)+' · '+safe(x.score)+'</p></details>'+
      '<div class="si-foot"><button data-copy="'+x.id+'" class="si-action" aria-live="polite">'+icon('copy')+'Copy quote</button><div>'+source+'</div></div></article>';
  }
  function next() {
    const added=filtered.slice(shown,shown+20);
    if(added.length)results.insertAdjacentHTML('beforeend',added.map(quoteCard).join(''));
    shown+=added.length;
    el('next').hidden=shown>=filtered.length;
    el('next').textContent='Show more ('+(filtered.length-shown)+' left)';
  }
  function update(){
    const q=el('q').value.trim(),group=el('group').value,topic=el('topic').value;
    const platform=el('platform').value,high=el('high').checked,sort=el('sort').value;
    filtered=rows.filter((r,j)=>subset.accept(r)&&(!group||group===r.group)&&(!topic||topic===r.category)&&
       (!platform||platform===r.platform)&&(!high||r.value>=100)&&(byId.has(q.toUpperCase())?r.id===q.toUpperCase():matches(index[j],q)));
    if(sort==='popular')filtered.sort((a,b)=>(b.value??-Infinity)-(a.value??-Infinity));
    if(sort==='new'||sort==='old')filtered.sort((a,b)=>(sort==='new'?-1:1)*a.date.localeCompare(b.date));
    el('tally').textContent=filtered.length+(filtered.length===1?' quote':' quotes');
    target.querySelector('.si-reset').disabled=!subset.active()&&!q&&!group&&!topic&&!platform&&!high&&!sort;
    el('export').disabled=!filtered.length;
    results.innerHTML=filtered.length?'':empty('quotes');
    shown=0;
    next();
  }
  function csv(){
    const keys={id:'ID',group:'Discussion',category:'Category',platform:'Platform',author:'Author',date:'Date',
      event:'Context',product:'Product',quote:'Quote (English)',original:'Original Chinese',score:'Engagement',value:'Reddit reply score',
      note:'Research notes',url:'Source',url2:'Alternate source'};
    function cell(input){
      let v=String(input??'');
      if(/^[\s\uFEFF]*[+=@-]/.test(v))v="'"+v;
      return '"'+v.replace(/"/g,'""')+'"';
    }
    const csv=[Object.values(keys),...filtered.map(row=>Object.keys(keys).map(k=>row[k]))].map(fields=>fields.map(cell).join(',')).join('\r\n');
    const a=document.createElement('a');
    a.href=URL.createObjectURL(new Blob(['\uFEFF',csv],{type:'text/csv;charset=utf-8'}));
    a.download='Community-Voices.csv';
    a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),5000);
  }
  let timer;
  el('q').oninput=()=>{clearTimeout(timer);timer=setTimeout(update,120);};
  target.querySelectorAll('select,input[type=checkbox]').forEach(s=>s.onchange=update);
  el('export').onclick=csv;
  el('next').onclick=next;
  target.onclick=async e=>{
    const b=e.target.closest('button');
    if(!b)return;
    if(b.hasAttribute('data-reset')){
      subset.reset();clearFilters();update();
    }else if(b.dataset.copy){
      const q=byId.get(b.dataset.copy).quote;
      try{
        await navigator.clipboard.writeText(q);
        b.innerHTML=icon('check')+'Copied';
        setTimeout(()=>{b.innerHTML=icon('copy')+'Copy quote';},1800);
      }catch{
        const range=document.createRange();
        range.selectNodeContents(b.closest('article').querySelector('blockquote'));
        const s=window.getSelection();s.removeAllRanges();s.addRange(range);
        b.textContent='Text selected';
      }
    }
  };
  update();
}
function createPhotoViewer(data, assetUrl) {
  const photos = new Map(data.photos.map(p => [String(p.id), p]));
  const products = new Map(data.items.map(i => [i.id, i]));
  const dlg = document.createElement('dialog');
  dlg.id = 'si-viewer';
  dlg.setAttribute('aria-labelledby', 'si-viewer-title');
  const esc = s => String(s ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[ch]));
  const icons = {
    prev:'M15 5l-7 7 7 7', next:'M9 5l7 7-7 7', close:'M6 6l12 12M18 6L6 18',
    minus:'M5 12h14', plus:'M12 5v14M5 12h14', fit:'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5',
    spot:'M12 2v4m10 6h-4m-6 10v-4M2 12h4M12 4a8 8 0 1 0 0 16 8 8 0 1 0 0-16M12 10a2 2 0 1 0 0 4 2 2 0 1 0 0-4',
    photo:'M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2ZM3 16l5-5 5 5 3-3 5 5M15 8h1',
    list:'M9 6h12M9 12h12M9 18h12M4 6h.5M4 12h.5M4 18h.5'
  };
  const icon = key => '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linejoin="round" stroke-linecap="round"><path d="'+icons[key]+'"/></svg>';
  const control = (key, name, label='') => '<button type="button" data-act="'+key+'" title="'+name+'" aria-label="'+name+'">'+icon(key)+label+'</button>';
  dlg.innerHTML =
   '<div class="sv-header"><div class="sv-name">'+icon('photo')+'<strong id="si-viewer-title" aria-live="polite"></strong></div>'+
   '<div class="sv-controls">'+control('prev','Previous photo')+'<span class="sv-num"></span>'+control('next','Next photo')+
   '<i></i>'+control('close','Close viewer')+'</div></div>'+
   '<div class="sv-body"><div class="sv-left"><div class="sv-stage" aria-label="Photo. Drag to pan or pinch to zoom.">'+
   '<div class="sv-msg" role="status"></div></div><div class="sv-toolbar">'+control('minus','Zoom out')+
   '<output class="sv-zoom" aria-live="off"></output>'+control('plus','Zoom in')+'<i></i>'+control('fit','Show full photo','Full photo')+
   control('spot','Focus on product','Focus')+'</div></div><div class="sv-info" role="region" aria-label="Product and source details" tabindex="0"></div></div>';
  document.getElementById(dlg.id)?.remove();
  document.body.append(dlg);
  const el = s => dlg.querySelector(s), btn = key => el('[data-act="'+key+'"]');
  btn('close').autofocus = true;
  const stage=el('.sv-stage'), msg=el('.sv-msg'), info=el('.sv-info'), zoom=el('.sv-zoom');
  let photo, selected, pool=[], picture, seq=0, mode='fit', fitScale=1, scale=1, ox=0, oy=0;
  const fingers = new Map();
  const clamp=(n,min,max)=>Math.max(min,Math.min(max,n));
  const focusHere=()=>selected?.focus && String(selected.focus[0])===photo.id;
  const clearGesture=()=>{fingers.clear();stage.classList.remove('sv-drag')};
  function draw() {
    if(!picture) return;
    const dx=stage.clientWidth-photo.w*scale, dy=stage.clientHeight-photo.h*scale;
    ox=dx>=0 ? dx/2 : clamp(ox,dx,0);
    oy=dy>=0 ? dy/2 : clamp(oy,dy,0);
    picture.style.transform='translate3d('+ox+'px,'+oy+'px,0) scale('+scale+')';
    zoom.textContent=Math.round(100*scale/fitScale)+'%';
    btn('minus').disabled=scale<=fitScale*1.001;
    btn('plus').disabled=scale>=fitScale*23.999;
    stage.classList.toggle('sv-pan',!btn('minus').disabled);
    btn('fit').setAttribute('aria-pressed',String(btn('minus').disabled));
    btn('spot').setAttribute('aria-pressed',String(mode==='spot'));
  }
  function frame(spot) {
    if(!picture || !dlg.open) return;
    const w=stage.clientWidth,h=stage.clientHeight;
    if(!w||!h)return;
    mode=spot&&focusHere()?'spot':'fit';
    fitScale=Math.min(w/photo.w,h/photo.h);
    const [,x,y,width,height]=mode==='spot'?selected.focus:[null,0,0,photo.w,photo.h];
    scale=mode==='spot'?clamp(Math.min(w/width,h/height)*.9,fitScale,fitScale*24):fitScale;
    ox=w/2-(x+width/2)*scale;
    oy=h/2-(y+height/2)*scale;
    draw();
  }
  function adjust(mult,x=stage.clientWidth/2,y=stage.clientHeight/2,dx=0,dy=0) {
    if(!picture)return;
    const next=clamp(scale*mult,fitScale,fitScale*24),ratio=next/scale;
    mode='manual';
    ox=x-(x-ox)*ratio+dx;
    oy=y-(y-oy)*ratio+dy;
    scale=next;
    draw();
  }
  const observer=new ResizeObserver(()=>{if(dlg.open&&picture)frame(mode==='spot')});
  function renderInfo() {
    const i=selected,p=photo,related=data.items.filter(s=>s.pics.includes(p.id));
    const source='<p class="sv-file">'+esc(p.file)+'</p><p>'+esc(p.note)+'</p>'+
      (p.id==='1507'?'<p>Only the lower part of the machine is shown for privacy.</p>':'');
    const summary=i?'<div class="sv-kicker">'+esc(i.firm)+'</div><h2>'+esc(i.name)+'</h2><div class="sv-meta">'+
      esc(i.cat)+' · '+esc(i.id)+' · '+esc(i.type)+'</div><p>'+esc(i.note)+'</p>'+
      '<h3>Product photos <span>'+i.pics.length+'</span></h3><div class="sv-files">'+i.pics.map(id=>
      '<button type="button" data-photo="'+esc(id)+'" aria-pressed="'+(id===p.id)+'">'+esc(id)+'</button>').join('')+'</div>':'';
    info.innerHTML=summary+'<a class="sv-goto" href="#sv-matches">'+icon('list')+'Products in this photo ('+related.length+')</a>'+
      '<details '+(i?'':'open')+'><summary>Source details</summary>'+source+'</details>'+
      '<h3 id="sv-matches" tabindex="-1">Products in this photo <span>'+related.length+'</span></h3><div class="sv-items">'+
      related.map(s=>'<button type="button" data-product="'+esc(s.id)+'" aria-pressed="'+(s.id===i?.id)+'"><span>'+
      esc(s.firm)+(s.type==='Unverified photo'?' · Unverified':'')+'</span>'+esc(s.name)+'</button>').join('')+'</div>';
    info.scrollTop=0;
  }
  async function show(id,item,ids) {
    id=String(id);
    if(!photos.has(id))return;
    const token=++seq;
    clearGesture();
    selected=item||null;
    photo=photos.get(id);
    pool=[...new Set((ids||item?.pics||data.photos.map(p=>p.id)).map(String).filter(s=>photos.has(s)))];
    if(!pool.includes(id))pool.unshift(id);
    el('#si-viewer-title').textContent=(/\.(mov|mp4)$/i.test(photo.file)?'Video still ':'Photo ')+id+' · '+photo.year;
    el('.sv-num').textContent=(pool.indexOf(id)+1)+' / '+pool.length;
    btn('prev').disabled=btn('next').disabled=pool.length<2;
    btn('spot').hidden=!selected?.focus;
    renderInfo();
    if(!dlg.open){dlg.showModal();observer.observe(stage)}
    if(picture?.dataset.id===id) {
      picture.alt=selected?.name||photo.brands||'Event photo';
      frame(true); return;
    }
    picture?.remove();picture=null;
    zoom.textContent='—';
    for(const key of ['minus','plus','fit','spot']){btn(key).disabled=true;btn(key).removeAttribute('aria-pressed')}
    msg.hidden=false;msg.textContent='Loading photo…';
    try {
      const src=await assetUrl('img-'+id+'.webp');
      if(token!==seq||!dlg.open)return;
      const img=new Image();
      img.alt=selected?.name||photo.brands||'Event photo';
      img.dataset.id=id;img.draggable=false;
      img.width=photo.w;img.height=photo.h;img.src=src;
      await img.decode();
      if(token!==seq||!dlg.open)return;
      picture=img;stage.prepend(img);msg.hidden=true;
      btn('fit').disabled=btn('spot').disabled=false;
      frame(true);
    } catch {
      if(token===seq&&dlg.open)msg.innerHTML='Photo unavailable.<button type="button" data-act="retry">Try again</button>';
    }
  }
  function step(offset) {
    if(pool.length>1)show(pool[(pool.indexOf(photo.id)+offset+pool.length)%pool.length],selected,pool);
  }
  const actions={
    close:()=>dlg.close(), prev:()=>step(-1), next:()=>step(1),
    retry:()=>show(photo.id,selected,pool),
    minus:()=>adjust(1/1.35),plus:()=>adjust(1.35),fit:()=>frame(false),
    spot:()=>focusHere()?frame(true):selected?.focus&&show(selected.focus[0],selected,selected.pics)
  };
  dlg.addEventListener('click',e=>{
    if(e.target===dlg){dlg.close();return}
    const t=e.target.closest('a,button');
    if(!t)return;
    if(t.matches('.sv-goto')){
      e.preventDefault();
      const target=el('#sv-matches');
      target.focus({preventScroll:true});info.scrollTop=target.offsetTop-14;
    }else if(t.dataset.act)actions[t.dataset.act]();
    else if(t.dataset.photo)show(t.dataset.photo,selected,selected.pics);
    else if(t.dataset.product){
      const item=products.get(t.dataset.product);
      show(photo.id,item,item.pics);
      info.focus({preventScroll:true});
    }
  });
  dlg.addEventListener('keydown',e=>{
    if(e.ctrlKey||e.metaKey||e.altKey)return;
    const action={ArrowLeft:'prev',ArrowRight:'next','+':'plus','=':'plus','-':'minus','0':'fit'}[e.key];
    if(action){e.preventDefault();e.stopPropagation();actions[action]()}
  });
  dlg.addEventListener('close',()=>{
    if(dlg.open)return;
    ++seq;clearGesture();observer.disconnect();picture?.remove();picture=null;info.replaceChildren();
  });
  function point(e) {
    const r=stage.getBoundingClientRect();
    return {x:e.clientX-r.left,y:e.clientY-r.top};
  }
  stage.addEventListener('wheel',e=>{
    if(!picture)return;
    e.preventDefault();const {x,y}=point(e);
    adjust(Math.exp(clamp(-e.deltaY*(e.deltaMode ? .04 : .002),-.6,.6)),x,y);
  },{passive:false});
  stage.addEventListener('dblclick',e=>{
    if(!picture)return;
    const {x,y}=point(e);
    if(scale>fitScale*1.01)frame(false);
    else adjust(2.5,x,y);
  });
  const measure=()=>{
    const [a,b=a]=fingers.values();
    return {x:(a.x+b.x)/2,y:(a.y+b.y)/2,d:Math.max(1,Math.hypot(a.x-b.x,a.y-b.y))};
  };
  stage.addEventListener('pointerdown',e=>{
    if(!picture||e.button!==0||fingers.size>=2)return;
    stage.setPointerCapture(e.pointerId);fingers.set(e.pointerId,point(e));stage.classList.add('sv-drag');
  });
  stage.addEventListener('pointermove',e=>{
    if(!fingers.has(e.pointerId))return;
    const before=measure();fingers.set(e.pointerId,point(e));const after=measure();
    adjust(after.d/before.d,before.x,before.y,after.x-before.x,after.y-before.y);
  });
  for(const type of ['pointerup','pointercancel','lostpointercapture'])stage.addEventListener(type,e=>{
    fingers.delete(e.pointerId);if(!fingers.size)clearGesture();
  });
  return function open(photoId,item=null,ids){return show(photoId,item,ids)};
}
})();
