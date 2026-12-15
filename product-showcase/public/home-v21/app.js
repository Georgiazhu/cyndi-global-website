const assets='/home-v21/'
const $=s=>document.querySelector(s),nav=$('nav'),dlg=$('dialog'),content=$('#content')
const services=[
['social','Social & Content','Rooted in your brand. Resonating beyond.','Content for every channel.','We plan your editorial calendar, produce campaign visuals and short films, and manage publishing across WeChat Official Accounts, Xiaohongshu, Douyin, LinkedIn, X, Instagram, Facebook and YouTube.','short.mp4','00:12',['box','cube','play'],['Campaign kit','Cube detail','Keychain']],
['events','Events & Exhibitions','Event planning, custom exhibits and on-site distribution for your guests.','From floor plan to show day.','We plan your event, build your booth and coordinate the people and products on the ground. Our team can deliver and hand out swag at the venue.','events.mp4','00:04',['live','hall','table'],['Show floor','Exhibition hall','Distribution']],
['swag','Custom SWAG','Branded apparel and kits, delivered to over 200 countries and regions.','Your Dedicated SWAG Team','Luxury swag for brands, anywhere in the world. One global warehouse, door-to-door delivery to 200+ countries and regions.','film.mp4','01:06',['kit','quant','play'],['Signal Kit','Quant Kit','Play Kit']]]
services.unshift(services.pop())
const link=(n,h)=>'<a href="'+(h.startsWith('/')?base:'')+h+'">'+n+(h.startsWith('/')?' ↗':'')+'</a>',ask=n=>'<button onclick="brief(this.textContent)">'+n+'</button>',group=(n,h)=>'<div>'+n+h+'</div>',sol=i=>link(solutions[i][0],solutions[i][2])
nav.innerHTML=services.map(([id,title],i)=>`<details><summary>${title}</summary><aside>${menus[id].map(([label,items])=>group(label,items.map(([n,h])=>h.startsWith('play')?`<button onclick="play(${i})">▶ ${n}</button>`:link(n,h)).join(''))).join('')}<div class=menuBottom>${link('Explore '+title+' →','#'+id)}<button onclick="brief(services[${i}][1])">Get a quote ↗</button></div></aside></details>`).join('')
function shut(){$('#mobile').setAttribute('aria-expanded','false');nav.classList.remove('open');nav.querySelectorAll('details').forEach(d=>d.open=false)}
$('#mobile').onclick=()=>$('#mobile').setAttribute('aria-expanded',nav.classList.toggle('open'))
document.addEventListener('click',e=>{if(e.target.closest('summary')&&nav.contains(e.target))nav.querySelectorAll('details').forEach(d=>{if(!d.contains(e.target))d.open=false});else if(!e.target.closest('#mobile'))shut();if(e.target===dlg)dlg.close()})
document.addEventListener('keydown',e=>{if(e.key==='Escape')shut()})
function show(h){content.innerHTML=h;dlg.showModal()}
dlg.onclose=()=>content.replaceChildren()
function play(i){show('<video controls playsinline autoplay src="'+assets+services[i][5]+'"></video>')}
function brief(n=''){show('<form><small>PROJECT INQUIRY</small><h2>Get a quote</h2><label>Service, product or brand<input required></label><label>Project details<textarea rows=5 required placeholder="Tell us about your audience, dates, locations and budget."></textarea></label><button class=cta>Open email draft ↗</button><p>Review and send your request in your email app.<br>info@cyndiglobal.com</p></form>');$('input').value=n;$('form').onsubmit=e=>{e.preventDefault();location.href='mailto:info@cyndiglobal.com?subject='+encodeURIComponent('Quote — '+$('input').value)+'&body='+encodeURIComponent($('textarea').value)}}
const networks = [['wechat','微信公众号'],['xiaohongshu','小红书'],['tiktok','抖音'],['linkedin','LinkedIn'],['x','X'],['instagram','Instagram'],['facebook','Facebook'],['youtube','YouTube']].map(([key,name])=>`<a class=network href="#global" title="${name}"><span class="${key}"><img src="/home-v21/marks/${key}.svg" alt="${name}"></span></a>`).join('')
const live = [['plan','Event planning'],['booth','Booth builds',2],['chair','Furniture',1],['gift','Distribution']].map(([icon,name,k])=>`<a href="${k?base+solutions[k][2]:icon==='gift'?'#distribution':'#planning'}" title="${k?solutions[k][0]:name}"><svg aria-hidden="true"><use href="/home-v21/marks/events.svg#${icon}"/></svg>${name}</a>`).join('')
const swagLogos=[['adidas','adidas'],['nike','Nike'],['uniqlo','UNIQLO'],['on','On'],['patagonia','Patagonia'],['stanley','Stanley']].map(([key,name])=>`<span class="swagMark mark-${key}" title="${name}"><img src="/home-v21/brands/${key}.png" alt="${name}"></span>`).join('')
const strips={swag:`<div class="strip swagMarks" role="group" aria-label="SWAG brands">${swagLogos}</div>`,social:`<div class="strip networks">${networks}</div>`,events:`<div class="strip live">${live}</div>`}
services.forEach(([id,title,desc,head,body,file,time,pics,caps],i)=>{
$('.tiles').insertAdjacentHTML('beforeend',`<article>
<div class="pic" data-clip="${id}" role="img" aria-label="${['CyndiSwag collection and mobile product selection','Eight-channel publishing demo with simulated views and likes','Exhibit floor plan and booth assembly'][i]}"></div>
<a class="row" href="#${id}"><h3>${title}</h3><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5l15 15M5 20h14V6" stroke="currentColor" stroke-width="1.5" fill="none"/></svg></a>
<p>${desc}</p>${strips[id]}</article>`)
$('#stories').insertAdjacentHTML('beforeend',`<section hidden class=story id="${id}"><article><small>0${i+1}　/　${title}</small><h2>${head}</h2><p>${body}</p><button class=alt onclick="play(${i})">▶　${['Product film','Social cut','Event reel'][i]}</button><button class=cta onclick="brief(services[${i}][1])">Get a quote ↗</button><div class=extra>${[link('Shop all swag',shop)+link('Collections','/home-v21/studio#kits')+link('Design studio','/home-v21/studio#studio')+link('Showcase','/showcase/'),'',sol(1)+sol(2)][i]}</div></article><div class=gallery><button class=photo aria-label="Enlarge image" onclick="show(this.innerHTML)"><img src="/home-v21/${pics[1]}.jpg" alt="${caps[1]}"></button>${caps.map((c,j)=>`<button class="${j===1?'active':''}" onclick="swap(${i},${j})">${c}</button>`).join('')}</div></section>`)
})
function swap(i,j){let s=services[i],g=$('#'+s[0]+' .gallery');g.querySelector('img').src=assets+s[7][j]+'.jpg';g.querySelector('img').alt=s[8][j];g.querySelectorAll('button').forEach((b,k)=>b.classList.toggle('active',k===j+1))}
$('#features').innerHTML=[['Luxury, custom swag','Natural materials and detailed embroidery.'],['Fast sampling','Review physical samples within 3 days.'],['Global cloud warehouse','Manage one central stock pool.'],['Tax and freight optimized','Compare duties and freight charges to choose the most economical route.'],['Door-to-door transport','Sea and air routes across Asia, Europe, North America and Oceania.'],['On-site distribution','Our local teams hand out swag at your event.']].map(([a,b])=>'<div><b>'+a+'</b><p>'+b+'</p></div>').join('')
const detail=(id,title,h)=>'<details id="'+id+'"><summary>'+title+'</summary>'+h+'</details>'
$('#process').innerHTML=detail('warehouse','Why one global warehouse?','<p>Working with vendors in several countries can mean duplicate stock, unexpected duties, customs delays and incomplete inventory records.</p><p>We give you one real-time inventory view, one door-to-door network and one bill with duties itemized (DDP).</p>'+link('Warehousing & Fulfillment','/services/warehousing.html'))+detail('steps','From brief to delivery in six steps','<ol><li>You create a project and choose categories.</li><li>We build a showcase to match your brief.</li><li>You confirm the product selection before design begins.</li><li>We prepare your design mockups.</li><li>You approve the mockups before we place an order.</li><li>We reconfirm any extra charges with you, then produce and ship.</li></ol>')+detail('employee','Employee Platform & four ways to distribute swag','<p>All four options draw from one inventory.</p><ol><li>Bulk shipment to a venue for your team to distribute.</li><li>Employee rewards store with points and a curated catalog.</li><li>Personal links for individual recipients.</li><li>Open portal with one shared link.</li></ol><p>Your administrator approves each rewards, personal link and open portal order before fulfillment.</p>'+ask('Employee Platform'))+detail('client','Manage your orders in one portal','<p>Follow product selection and design approvals, manage all four ordering methods from one admin account, monitor stock and check daily delivery progress.</p>'+link('Portal login',portal)+'　'+link('Track a shipment',track))+detail('essentials','Event essentials','<p>'+catalog['Events Essentials'].split('|').join(' · ')+'</p>'+ask('Request event essentials'))
$('#faq').insertAdjacentHTML('beforeend',faq.map(([q,a],i)=>detail('q'+i,q,'<p>'+a+'</p>')).join(''))

$('#platform').insertAdjacentHTML('afterbegin','<div id="tools">'+detail('products','Product categories','<aside>'+Object.entries(catalog).map(([n,v])=>group(n,v.split('|').map(x=>{let [name,h]=x.split(':');return h?link(name,shop+'#'+h):ask(name)}).join(''))).join('')+'</aside>')+detail('delivery','Shipping & warehousing','<div class=extra>'+link('Shipping','/services/shipping.html')+link('Warehousing & Fulfillment','/services/warehousing.html')+link('Track a shipment',track)+'</div>')+'</div>')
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
topic('photography','Brand photography','Build a reusable set of product photos, close-ups and campaign images for your social channels and online store.',link('View the gallery','#social'))+
topic('video','Video production','Plan the story, film the product and adapt the edit for short social posts or a full product launch.','<button onclick="play(1)">▶ Social cut</button><button onclick="play(0)">▶ Product film</button>'))
const keyboardCase = `<article id="keyboard-workshop" aria-labelledby="keyboard-title">
<video controls loop playsinline preload="none" poster="/home-v21/keyboard-cover.jpg" muted aria-label="A tour of the keycap station and two finished keyboard keychains"><source src="/home-v21/keycap-day.mp4" type="video/mp4"><source src="/home-v21/keycap-day.webm" type="video/webm"></video>
<div><small>Event planning　/　Taikoo Place</small>
<h3 id="keyboard-title">What’s Your<br><em>Work Vibe?</em></h3>
<p>A workday in three keys? <strong>NEED · FRIYAY · ASAP.</strong></p>
<p>At Taikoo Place, guests picked a two- or three-key base, browsed trays of colourful keycaps and snapped their favourites into place.</p>
<p>A clip turned each mini keyboard into a keychain guests could click between meetings.</p>
<button onclick="brief('Mini keyboard workshop')">Plan a workshop <span aria-hidden="true"></span></button></div></article>`
const squishyCase = `<article id="squishy-lab" aria-labelledby="squishy-title">
<video muted loop playsinline controls preload="none" poster="/home-v21/squishy-cover.jpg" aria-label="From printing tiny shapes and setting up the mixing station to guests filling their own GED squishy balls"><source src="/home-v21/squishy-lab.mp4" type="video/mp4"><source src="/home-v21/squishy-lab.webm" type="video/webm"></video>
<div><small>Event planning　/　GED</small>
<h3 id="squishy-title">Squishy <em>Lab</em></h3>
<p>How do you put a little colour into a busy workday?</p>
<p>Before the doors opened, we sorted tiny gears, flowers and code symbols into trays and set out clear balls with step-by-step instructions.</p>
<p>Guests scooped their own mix of colours and shapes to take back to their desks.</p>
<button onclick="brief('Squishy Lab')">Plan a workshop <span aria-hidden="true"></span></button></div></article>`
const distributionCase = `<article id="swag-day" aria-labelledby="swag-title">
<video muted loop playsinline controls preload="none" poster="/home-v21/swag-cover.jpg" aria-label="Vintage Swag Day. Guests scan their badges, browse the tables and pick up swag."><source src="/home-v21/swag-day.mp4" type="video/mp4"><source src="/home-v21/swag-day.webm" type="video/webm"></video>
<div><small>On-site distribution</small>
<h3 id="swag-title">Vintage <em>Swag Day</em></h3>
<p>A badge scan at the door. A room full of favourites to rediscover.</p>
<p>Under the big screen, guests moved from table to table, comparing designs and picking out what they wanted to take home.</p>
<p>At the T-shirt table, staff laid out the next stack as guests collected their picks.</p>
<button onclick="brief('Vintage Swag Day')">Plan a distribution <span aria-hidden="true"></span></button></div></article>`
const eventTopics=topics('events','Event services',
detail('planning','Event planning','<p>Set the schedule, map the visitor experience and coordinate venue deliveries, display materials and staffing.</p><div class=extra><button onclick="brief(&quot;Event planning&quot;)">Get a quote ↗</button></div>')+
detail('distribution','On-site distribution','<p>Ship inventory to the venue in bulk or have our local team hand out swag. Use personal links for attendees who prefer home delivery.</p><div class=extra>'+link('All four distribution options','#employee')+'</div>')+
[2,1].map(i=>detail('space'+(i+3),solutions[i][0],'<p>'+solutions[i][1]+'</p>'+link('View service',solutions[i][2]))).join(''))
const eventList=eventTopics.lastElementChild
eventList.className='serviceList'
eventList.append($('#essentials'))
eventTopics.id='event-services'
const films=[['keyboard-workshop','Keyboard workshop'],['squishy-lab','Squishy Lab'],['swag-day','Vintage Swag Day']]
eventTopics.firstElementChild.insertAdjacentHTML('afterend',`
<div class="filmLinks" role="group" aria-label="Featured events">${films.map(([id,label])=>`<a href="#${id}">${label}</a>`).join('')}</div>
<div class="filmStage">${keyboardCase+squishyCase+distributionCase}</div>`)
function selectFilm(hash){
 const id=hash==='distribution'?'swag-day':hash==='planning'?'keyboard-workshop':hash
 if(!films.some(([key])=>key===id))return false
 for(const [key] of films){
  const item=document.getElementById(key)
  item.hidden=key!==id
  if(item.hidden)item.querySelector('video').pause()
  eventTopics.querySelector('.filmLinks a[href="#'+key+'"]').setAttribute('aria-current',key===id?'true':'false')
 }
 return true
}
selectFilm('keyboard-workshop')
$('#client').insertAdjacentHTML('beforeend','<div class=extra>'+link('Product proposals',proposals)+link('Admin','/admin/')+'</div>')
$('#more').insertAdjacentHTML('beforeend','<section id=swagQuote class=finalCTA><h2>Let’s build your global swag program.</h2><button class=cta onclick="brief(services[0][1])">Get a quote ↗</button>　'+link('Portal login',portal)+'</section>')
function reveal(){
 const anchor=location.hash.slice(1)
 const hash=({quote:'swagQuote',brand:'swag',portal:'client',process:'steps'})[anchor] || anchor
 const target=document.getElementById(hash)
 const id=target?.closest('.topics')?.dataset.service || (target?.closest('#more')?'swag':target?.closest('.story')?.id)
 document.querySelectorAll('.story,.topics').forEach(el=>el.hidden=(el.dataset.service||el.id)!==id)
 if(id!=='events')document.querySelectorAll('.filmStage video').forEach(v=>v.pause())
 const logo=$('.logo img')
 logo.src=assets+(id==='swag'?'cyndiswag.webp':'cyndiglobal.webp')
 logo.alt=id==='swag'?'CyndiSwag':'Cyndi Global'
 $('#more').hidden=id!=='swag'
 nav.querySelectorAll('summary').forEach((el,i)=>el.classList.toggle('selected',services[i][0]===id))
 if(target){
  const box=target.closest('details')
  if(box)box.open=true
  if(selectFilm(hash))eventTopics.scrollIntoView()
  else target.scrollIntoView()
 }
 else window.scrollTo(0,0)
}
document.addEventListener('click',e=>{const a=e.target.closest('a[href^="#"]');if(a&&a.hash===location.hash)reveal()})
window.onhashchange=reveal;reveal()
window.addEventListener("load",()=>{if(eventTopics.contains(document.getElementById(location.hash.slice(1))) && selectFilm(location.hash.slice(1)))eventTopics.scrollIntoView()},{once:true})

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
motion.onclick=()=>{stopped=!stopped;syncPlayback()}
reduced.addEventListener('change',e=>{stopped=e.matches;syncPlayback()})
compact.addEventListener('change',installFilms)
document.addEventListener('visibilitychange',syncPlayback)
new MutationObserver(syncPlayback).observe(dlg,{attributes:true,attributeFilter:['open']})
installFilms()
}

