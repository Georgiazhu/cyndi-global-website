const assets='/home-v21/'
const $=s=>document.querySelector(s),nav=$('nav'),dlg=$('dialog'),content=$('#content')
const services=[
['social','Social & Content','Rooted in your brand. Resonating beyond.','How does your team think?','We plan your editorial calendar, produce campaign visuals and short films, and manage publishing across WeChat Official Accounts, Xiaohongshu, Douyin, LinkedIn, X, Instagram, Facebook and YouTube.','short.mp4','00:12',['box','cube','play'],['Campaign kit','Cube detail','Keychain']],
['events','Events & Exhibitions','Event planning, custom exhibits and on-site distribution for your guests.','From floor plan to show day.','We plan your event, build your booth and coordinate the people and products on the ground. Our team can deliver and hand out swag at the venue.','events.mp4','00:04',['live','hall','table'],['Show floor','Exhibition hall','Distribution']],
['swag','Custom SWAG','Branded apparel and kits for teams and events.','From sample to stock.','Compare products, approve a sample and see what’s available by size and color. Send a batch to a campus event or invite individual team members to choose their own size.','film.mp4','01:06',['kit','quant','play'],['Signal Kit','Quant Kit','Play Kit']]]
services.unshift(services.pop())
const link=(n,h)=>'<a href="'+(h.startsWith('/')?base:'')+h+'">'+n+(h.startsWith('/')?' ↗':'')+'</a>',ask=n=>'<button onclick="brief(this.textContent)">'+n+'</button>',group=(n,h)=>'<div>'+n+h+'</div>',sol=i=>link(solutions[i][0],solutions[i][2])
nav.innerHTML=services.map(([id,title],i)=>`<details><summary>${title}</summary><aside>${menus[id].map(([label,items])=>group(label,items.map(([n,h])=>h.startsWith('play')?`<button onclick="play(${i})">▶ ${n}</button>`:link(n,h)).join(''))).join('')}<div class=menuBottom>${link(['See how we work','View campaign images','Watch all three events'][i]+' →',id==='events'?'#event-services':'#'+id)}<button onclick="brief(services[${i}][1])">${['Request a swag quote','Discuss a campaign','Plan an event'][i]} ↗</button></div></aside></details>`).join('')
function shut(){$('#mobile').setAttribute('aria-expanded','false');nav.classList.remove('open');nav.querySelectorAll('details').forEach(d=>d.open=false)}
$('#mobile').hidden=false
$('#plan-event').href='#planning'
$('#plan-distribution').href='#distribution'
$('#mobile').onclick=()=>$('#mobile').setAttribute('aria-expanded',nav.classList.toggle('open'))
document.addEventListener('click',e=>{if(e.target.closest('summary')&&nav.contains(e.target))nav.querySelectorAll('details').forEach(d=>{if(!d.contains(e.target))d.open=false});else if(!e.target.closest('#mobile'))shut();if(e.target===dlg)dlg.close()})
document.addEventListener('keydown',e=>{if(e.key==='Escape')shut()})
function show(h){content.innerHTML=h;dlg.showModal()}
dlg.onclose=()=>content.replaceChildren()
function play(i){show('<video controls playsinline autoplay src="'+assets+services[i][5]+'"></video>')}
function brief(n=''){
 const source=document.documentElement.dataset.campaignChannel
 const route=path=>{
   const url=new URL(path,location.origin)
   if(source)url.searchParams.set('utm_source',source.toLowerCase())
   return url
 }
 if(n===services[0][1]){location.assign(route('/quant-finance/custom-swag/#brief'));return}
 const topic=new Map([[services[1][1],'content'],[services[2][1],'event'],['Event planning','event'],['Employee Platform','fulfillment']]).get(n)
 const url=route('/contact-us/')
 if(topic)url.searchParams.set('topic',topic)
 else if(n)url.searchParams.set('subject',n)
 location.assign(url)
}
services.forEach(([id,title,desc,head,body,file,time,pics,caps],i)=>{
$('#stories').insertAdjacentHTML('beforeend',`<section hidden class=story id="${id}"><article><small>0${i+1}　/　${title}</small><h2>${head}</h2><p>${body}</p><button class=alt onclick="play(${i})">▶　${['Product film','Social cut','Event reel'][i]}</button><button class=cta onclick="brief(services[${i}][1])">Get a quote ↗</button><div class=extra>${[link('Shop all swag',shop)+link('Collections','/home-v21/studio#kits')+link('Design studio','/home-v21/studio#studio')+link('Allocate stock','/quant-finance/fulfillment/'),link('Compare channel examples','/quant-finance/employer-branding/#channels'),sol(1)+sol(2)][i]}</div></article><div class=gallery><button class=photo aria-label="Enlarge image" onclick="show(this.innerHTML)"><img loading="lazy" src="/home-v21/${pics[1]}.jpg" alt="${caps[1]}"></button>${caps.map((c,j)=>`<button class="${j===1?'active':''}" onclick="swap(${i},${j})">${c}</button>`).join('')}</div></section>`)
})
function swap(i,j){let s=services[i],g=$('#'+s[0]+' .gallery');g.querySelector('img').src=assets+s[7][j]+'.jpg';g.querySelector('img').alt=s[8][j];g.querySelectorAll('button').forEach((b,k)=>b.classList.toggle('active',k===j+1))}
$('#features').innerHTML=[['Product selection','Compare fabrics, color options and decoration methods.'],['Sample review','Check print placement and embroidery before production.'],['Global cloud warehouse','Manage one central stock pool.'],['Tax and freight optimized','Compare duties and freight charges to choose the most economical route.'],['Door-to-door transport','Sea and air routes across Asia, Europe, North America and Oceania.'],['On-site distribution','Our local teams hand out swag at your event.']].map(([a,b])=>'<div><b>'+a+'</b><p>'+b+'</p></div>').join('')
const detail=(id,title,h)=>'<details id="'+id+'"><summary>'+title+'</summary>'+h+'</details>'
$('#process').innerHTML=detail('warehouse','Why one global warehouse?','<p>Working with vendors in several countries can mean duplicate stock, unexpected duties, customs delays and incomplete inventory records.</p><p>Check available inventory first, then compare delivery costs and timing for each destination.</p>'+link('Warehousing & Fulfillment','/services/warehousing'))+detail('steps','From brief to delivery in six steps','<ol><li>You create a project and choose categories.</li><li>We build a showcase to match your brief.</li><li>You confirm the product selection before design begins.</li><li>We prepare your design mockups.</li><li>You approve the mockups before we place an order.</li><li>We reconfirm any extra charges with you, then produce and ship.</li></ol>')+detail('employee','How can people receive their swag?','<p>Choose a method for each group.</p><ol><li>Bulk shipment to a venue for your team to distribute.</li><li>Personal links for individual recipients.</li><li>Open portal with one shared link.</li></ol><p>Check available stock before confirming a shipment.</p>'+link('Compare all three methods','/quant-finance/fulfillment/#delivery'))+detail('client','Manage your orders in one portal','<p>Follow product selection and design approvals, request shipments and check incoming stock, outgoing items and the current balance.</p>'+link('Portal login',portal)+'　'+link('Track a shipment',track))+detail('essentials','Event essentials','<p>'+catalog['Events Essentials'].split('|').join(' · ')+'</p>'+ask('Request event essentials'))
$('#faq').insertAdjacentHTML('beforeend',faq.map(([q,a],i)=>detail('q'+i,q,'<p>'+a+'</p>')).join(''))

$('#platform').insertAdjacentHTML('afterbegin','<div id="tools">'+detail('products','Product categories','<aside>'+Object.entries(catalog).map(([n,v])=>group(n,v.split('|').map(x=>{let [name,h]=x.split(':');return h?link(name,shop+'#'+h):ask(name)}).join(''))).join('')+'</aside>')+detail('delivery','Shipping & warehousing','<div class=extra>'+link('Plan a shipment','/quant-finance/fulfillment/#deadlines')+link('Warehousing & Fulfillment','/services/warehousing')+link('Track a shipment',track)+'</div>')+'</div>')
const topic=(id,title,copy,extra='')=>detail(id,title,'<p>'+copy+'</p><div class=extra>'+extra+'<button onclick="brief(this.closest(&quot;details&quot;).querySelector(&quot;summary&quot;).textContent)">Get a quote ↗</button></div>')
const program=(id,i,extra)=>topic(id,solutions[i][0],solutions[i][1],extra)
function topics(id,title,html){
 const section=document.createElement('section')
 section.className='topics'
 section.dataset.service=id
 section.innerHTML='<h2>'+title+'</h2><div>'+html+'</div>'
 $('#'+id).after(section)
 return section
}
topics('swag','Swag programs',program('kitting',0,link('Browse kits','/home-v21/studio#kits')+link('Event distribution','#distribution')))
topics('social','Social & content services',
topic('channels','Channel management','We plan topics, build a publishing calendar and prepare copy, images and videos for each channel. You review the content before it goes live.')+
topic('global','WeChat, Xiaohongshu, Douyin, LinkedIn, X, Instagram, Facebook & YouTube','Publish articles on WeChat Official Accounts, share photo stories on Xiaohongshu and post short videos on Douyin. Adapt each campaign for LinkedIn, X, Instagram, Facebook and YouTube.')+
topic('photography','Brand photography','Build a reusable set of product photos, close-ups and campaign images for your social channels and online store.',link('See the campaign images','#social'))+
topic('video','Video production','Plan the story, film the product and adapt the edit for short social posts or a full product launch.','<button onclick="play(1)">▶ Social cut</button><button onclick="play(0)">▶ Product film</button>'))
const eventTopics=$('#event-services')
eventTopics.dataset.ready='true'
const eventList=eventTopics.querySelector('.serviceList')
eventList.innerHTML=
detail('planning','Event planning','<p>Tell us the venue, guest count and how long people will stay. We can map out stations, brief staff and schedule setup around the venue’s delivery window.</p><div class=extra><a href="/quant-finance/campus-recruiting/#agenda">See a 30-minute workshop plan ↗</a><button onclick="brief(&quot;Event planning&quot;)">Get a quote ↗</button></div>')+
detail('distribution','On-site distribution','<p>We can ship swag in bulk to your venue. Our on-site team can set up displays, restock tables and hand out gifts. Guests who prefer home delivery can use a personal link.</p><div class=extra>'+link('Compare distribution options','/quant-finance/fulfillment/#delivery')+link('Plan a pickup event','/contact-us/?topic=distribution')+'</div>')+
[2,1].map(i=>detail('space'+(i+3),solutions[i][0],'<p>'+solutions[i][1]+'</p>'+link('View service',solutions[i][2]))).join('')
eventList.append($('#essentials'))
function eventDestination(target){
 return target.matches('.filmStage article') && !matchMedia('(max-width:740px)').matches ? eventTopics : target
}
$('#more').insertAdjacentHTML('beforeend','<section id=swagQuote class=finalCTA><h2>Let’s build your global swag program.</h2><button class=cta onclick="brief(services[0][1])">Get a quote ↗</button>　'+link('Portal login',portal)+'</section>')
function reveal(){
 const anchor=location.hash.slice(1)

 const hash=({quote:'swagQuote',brand:'swag',portal:'client',process:'steps',events:'event-services','events-overview':'events'})[anchor] || anchor
 const target=document.getElementById(hash)
 const id=target?.closest('.topics')?.dataset.service || (target?.closest('#more')?'swag':target?.closest('.story')?.id)
 document.querySelectorAll('.story,.topics').forEach(el=>el.hidden=(el.dataset.service||el.id)!==id)
 if(id!=='events')document.querySelectorAll('.filmStage video').forEach(v=>v.pause())
 const logo=$('.logo img')
 logo.src=assets+(id==='swag'?'cyndiswag.webp':'cyndiglobal.webp')
 logo.alt=id==='swag'?'CyndiSwag':'Cyndi Global'
 $('#more').hidden=id!=='swag'
 document.querySelectorAll('.filmStage article').forEach(a=>a.classList.toggle('spotlight',a.id===anchor))
 nav.querySelectorAll('summary').forEach((el,i)=>el.classList.toggle('selected',services[i][0]===id))
 if(target){
  const box=target.closest('details')
  if(box){box.open=true;document.querySelectorAll('.serviceList details').forEach(el=>{if(el!==box)el.open=false})}
  eventDestination(target).scrollIntoView()
 }
 else window.scrollTo(0,0)
}
document.addEventListener('click',e=>{const a=e.target.closest('a[href^="#"]');if(a&&a.hash===location.hash)reveal()})
window.onhashchange=reveal;reveal()
window.addEventListener('load',()=>{
 const target=document.getElementById(location.hash.slice(1))
 if(location.hash==='#events')eventTopics.scrollIntoView()
 else if(target && eventTopics.contains(target))eventDestination(target).scrollIntoView()
},{once:true})

// The desktop encode includes the two 34px gutters. Native playback
// keeps all three panels on one clock without per-frame JS rendering.
if(window.matchMedia){
const motion = $('#motion')
const compact = window.matchMedia('(max-width:740px)')
const reduced = window.matchMedia('(prefers-reduced-motion:reduce)')
let stopped = reduced.matches
const active = new Set()
let observer
function syncPlayback(){
  motion.classList.toggle('stopped',stopped)
  motion.textContent=stopped?'Play videos':'Pause videos'
  for(const clip of active){
    if(stopped || document.hidden || dlg.open){clip.pause();continue}
    if(!clip.paused)continue
    if(clip.dataset.src && !clip.hasAttribute('src'))clip.src=clip.dataset.src
    clip.play().catch(error=>{
      if(error.name==='NotAllowedError' && active.has(clip) && !document.hidden){
        stopped=true
        syncPlayback()
      }
    })
  }
}
function installFilms(){
  observer?.disconnect()
  active.clear()
  document.querySelectorAll('.tiles video').forEach(v=>{
    v.pause();v.removeAttribute('src');v.load();v.remove()
  })
  const mount=(host,src,poster)=>{
    const v=document.createElement('video')
    v.setAttribute('aria-hidden','true')
    v.muted=v.defaultMuted=v.loop=v.playsInline=v.disablePictureInPicture=true
    v.preload='none'
    v.poster=assets+poster+'.jpg?v=social8v1'
    v.dataset.src=assets+src+'.mp4?v=social8v1'
    host.append(v)
    if(observer)observer.observe(v)
    else active.add(v)
  }
  if(window.IntersectionObserver){
    observer=new IntersectionObserver(entries=>{
      for(const {target,isIntersecting} of entries){
        if(isIntersecting)active.add(target)
        else {active.delete(target);target.pause()}
      }
      syncPlayback()
    })
  }
  if(compact.matches){
    document.querySelectorAll('.pic[data-clip]').forEach(p=>mount(p,'mobile-'+p.dataset.clip,'loop-'+p.dataset.clip))
  }else mount($('.tiles'),'trio','trio')
  document.querySelectorAll('.filmStage video').forEach(workshop=>{
  if(observer)observer.observe(workshop)
  else if(workshop.getClientRects().length)active.add(workshop)
  })
  syncPlayback()
}
motion.hidden=false
motion.onclick=()=>{stopped=!stopped;syncPlayback()}
reduced.addEventListener('change',e=>{stopped=e.matches;syncPlayback()})
compact.addEventListener('change',installFilms)
document.addEventListener('visibilitychange',syncPlayback)
new MutationObserver(syncPlayback).observe(dlg,{attributes:true,attributeFilter:['open']})
installFilms()
}

