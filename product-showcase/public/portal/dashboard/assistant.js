/* Portal assistant. Customer records never enter the external question path. */
(async function () {
  'use strict';
  if (document.querySelector('#cyndi-assistant')) return;
  const catalog = !!document.getElementById('showcase-root');
  const base = '/portal/dashboard/';
  const wrap = document.querySelector('body > .wrap:has(> #view-projects)');
  const manual = location.pathname.startsWith(base+'help/');
  const helpBar = manual && document.querySelector('.edition > header .bar');
  if (!catalog && !wrap && !manual) return;
  const url = name => base + name + '?v=cyndi18';
  const getJSON = async (path, signal) => {
    const r = await fetch(path, { signal, credentials:'same-origin', cache:'no-store', redirect:'error' });
    if (!r.ok) throw Object.assign(new Error('Not available'), {status:r.status});
    const d = await r.json();
    if (!d || d.error) throw new Error('Invalid response');
    return d;
  };
  const identity = d => d?.user?.email && d?.client?.code && Array.isArray(d.capabilities)
    ? JSON.stringify([d.client.code,d.user.email,[...d.capabilities].sort()]) : '';
  let initial;
  try {
    if (window.CyndiMeRaw) {
      const me = await window.CyndiMeRaw;
      if (me.status !== 200) return;
      initial = me.data;
    } else initial = await getJSON('/api/client/me',AbortSignal.timeout(12000));
  } catch { return; }
  const account = identity(initial);
  if (!account || initial.mustChangePassword || initial.user.mustChangePassword ||
      (catalog && !initial.capabilities.includes('catalog.view'))) return;
  const has = cap => initial.capabilities.includes(cap);
  const host = document.createElement('div');
  host.id = 'cyndi-assistant';
  const root = host.attachShadow({mode:'open'});
  const paths = {
    close:'M6 6l12 12M6 18L18 6', reset:'M3 10a9 9 0 1 1 2 8M3 4v6h6', send:'M12 20V4m-7 7 7-7 7 7',
    order:'M5 4h14v17H5zM9 3h6v4H9zM9 12h6m-6 4h4', cube:'m12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5M12 12v10',
    link:'M9 15l6-6m-5-3 2-2a5.6 5.6 0 0 1 8 8l-3 3m-3 3-2 2a5.6 5.6 0 0 1-8-8l3-3',
    truck:'M3 17V5h12v12H9m6-9h4l3 5v4h-2M6 15a2.5 2.5 0 1 0 .1 0M18 15a2.5 2.5 0 1 0 .1 0',
    check:'M4 12l5 5L20 6', pause:'M8 5v14m8-14v14', play:'M7 4l12 8-12 8Z'
  };
  const icon = name => '<svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="'+paths[name]+'"/></svg>';
  // Static markup only. Message and record content always use textContent.
  root.innerHTML = `<link rel="stylesheet" href="`+url('assistant-panel.css')+`">
    <button id="open" type="button" aria-label="Ask Cyndi" aria-haspopup="dialog" aria-controls="panel" aria-expanded="false"><img alt="" width="112" height="84"><span>Ask Cyndi</span></button>
    <dialog id="panel" aria-labelledby="name">
      <header><img alt="" src="`+url('cyndi-still.webp')+`"><strong id="name">Ask Cyndi</strong>
        <div id="languages" role="group" aria-label="Language">
          <button type="button" id="en" lang="en" aria-label="English" aria-pressed="true">EN</button>
          <button type="button" id="zh" lang="zh-CN" aria-label="中文" aria-pressed="false">中文</button>
        </div>
        <button id="motion"></button><button id="reset">`+icon('reset')+`</button><button id="close">`+icon('close')+`</button>
      </header>
      <div id="chat"><div id="welcome"><h2></h2><p id="lead"></p><div id="suggest"></div></div>
      <div id="log" role="log" aria-live="polite" aria-relevant="additions"></div></div>
      <footer><form><input type="text" maxlength="500" autocomplete="off" spellcheck="false" autofocus required><button type="submit" disabled>`+icon('send')+`</button></form><small></small></footer>
    </dialog>`;
  const $ = selector=>root.querySelector(selector);
  const panel=$('dialog'), input=$('input'), submit=$('form button'), launcher=$('#open'), list=$('#log');
  // Keep one launcher outside the views that Team and Swag Insights rebuild.
  // Reserve the same header space while scrolled so returning to the top never shifts content.
  host.toggleAttribute('data-heading',!!(wrap || catalog || helpBar));
  if (catalog) host.setAttribute('data-catalog','');
  if (helpBar) host.setAttribute('data-manual','');
  if (wrap) {
    const dock=()=>host.toggleAttribute('data-docked',window.scrollY>48);
    dock();
    window.addEventListener('scroll',dock,{passive:true});
    window.addEventListener('pageshow',dock);
  }
  const lowMotion=matchMedia('(prefers-reduced-motion: reduce)');
  const preference='cyndi.assistant.language';
  let paused=lowMotion.matches, lang=false, busy=false, focus='', controller, lastContext='', turn=0;
  // Only an explicit choice can override English. Keep it within this tab.
  try { lang=sessionStorage.getItem(preference)==='zh'; } catch {}
  const t=(en,zh)=>lang?zh:en;
  const describe=(el,s)=>{el.title=s;el.setAttribute('aria-label',s);};
  function motion(){
    const img=$('#open img');
    const next=url(paused?'cyndi-still.webp':'cyndi-motion.webp');
    if(img.getAttribute('src')!==next) img.src=next;
    $('#motion').innerHTML=icon(paused?'play':'pause');
    describe($('#motion'),paused?t('Play animation','播放动画'):t('Pause animation','暂停动画'));
  }
  lowMotion.addEventListener('change',e=>{paused=e.matches;motion();});
  $('#motion').onclick=()=>{paused=!paused;motion();};
  const page=()=>{
    const params=new URLSearchParams(location.search);
    const project=params.get('project')||'';
    return {view:catalog?'catalog':manual?'manual':(params.get('view')||'projects'),sub:params.get('sub')||'',
      project:/^PRJ-\d{2}-\d{3,12}$/.test(project)?project:'',
      guides:['HRT','CYT'].includes(initial.client.code.toUpperCase()), insights:initial.client.code.toUpperCase()==='HRT'};
  };
  function labels(){
    host.lang=lang?'zh-CN':'en';
    const title=t('Ask Cyndi','问问 Cyndi');
    $('#name').textContent=title;
    $('#open span').textContent=title;
    launcher.setAttribute('aria-label',title);
    $('#languages').setAttribute('aria-label',t('Language','选择语言'));
    $('#en').setAttribute('aria-pressed',String(!lang));
    $('#zh').setAttribute('aria-pressed',String(lang));
    motion();
    describe($('#reset'),t('New conversation','新对话'));
    describe($('#close'),t('Close','关闭'));
    describe(submit,t('Send','发送'));
    input.placeholder=t('Question or order number','输入问题或订单号');
    input.setAttribute('aria-label',input.placeholder);
    $('small').textContent=t('Read-only. General questions may use OpenAI. Avoid personal details.','只读查询。一般问题可能由 OpenAI 回答，请勿输入个人信息。');
  }
  function welcome(){
    const ctx=page();
    $('h2').textContent=t('How can I help?','有什么可以帮你？');
    $('#lead').textContent=t('Ask about your products, orders or how to use the portal.','可以问我产品和订单进度，也可以问网站怎么操作。');
    const choices=[];
    if(ctx.view==='team' && has('users.manage')){
      choices.push(['link',t('How do I invite a teammate?','如何邀请团队成员？')]);
      choices.push(['check',t('How do I change a team member’s role?','如何修改团队成员的角色？')]);
    }
    if(ctx.view==='insights' && ctx.insights){
      const reading=!!wrap?.querySelector('#si-report:not([hidden])');
      choices.push(['order',reading?t('How do I return to Swag Insights?','如何返回周边洞察列表？'):t('How do I read a Swag Insights report?','如何阅读周边洞察报告？')]);
    }
    if(ctx.view==='manual' && ctx.guides)choices.push(['link',t('Where is the Video Guide?','在哪里看视频教程？')]);
    if(catalog)choices.push(['order',t('How do I shortlist products?','如何选品？')]);
    if(has('shortlist.view')) choices.push(['order',ctx.project?t('What’s the status of ','项目进度 ')+ctx.project+'?':t('What’s the status of my orders?','我的订单进度怎么样？')]);
    if(has('inventory.view')) choices.push(['cube',t('What’s in stock?','目前有哪些库存？')]);
    if(has('redemption.manage')){
      if(has('inventory.view'))choices.push(['truck',t('Track my shipments','我的出库单发货了吗？')]);
      choices.push(['link',ctx.sub==='public'?t('How do I create a public link?','如何创建公开领取链接？'):ctx.sub==='personal'?t('How do I send personal links?','如何发送个人领取链接？'):t('How do I create a shipping order?','如何创建出库单？')]);
    }
    if(has('mockup.approve'))choices.push(['check',t('How do I approve a mockup?','如何审核设计稿？')]);
    if(!catalog && has('catalog.view'))choices.push(['order',t('How do I shortlist products?','如何选品？')]);
    choices.push(['link',t('How do I contact Cyndi?','怎么联系 Cyndi？')]);
    $('#suggest').replaceChildren();
    for(const [symbol,question] of choices.slice(0,4)){
      const btn=document.createElement('button');btn.type='button';btn.innerHTML=icon(symbol);btn.append(question);
      btn.onclick=()=>ask(question);$('#suggest').append(btn);
    }
    $('#welcome').hidden=false;
    labels();
  }
  function chooseLanguage(chinese){
    if(lang===chinese)return;
    lang=chinese;
    try { sessionStorage.setItem(preference,lang?'zh':'en'); } catch {}
    // Preserve the draft and past replies. Never replay a request to translate it.
    if($('#welcome').hidden)labels();else welcome();
  }
  $('#en').onclick=()=>chooseLanguage(false);
  $('#zh').onclick=()=>chooseLanguage(true);
  function reset(){
    ++turn;controller?.abort();busy=false;focus='';input.value='';submit.disabled=true;list.replaceChildren();
    $('#en').disabled=$('#zh').disabled=false;
    welcome(); if(panel.open)input.focus({preventScroll:true});
  }
  function append(text,kind='',links=[]){
    const el=document.createElement('div');el.className='entry '+kind;el.textContent=text;
    el.lang=lang?'zh-CN':'en';
    const actions=document.createElement('div');actions.className='actions';
    for(const l of links.slice(0,5)){
      try{
        const dest=new URL(l.href,location.origin);
        if(dest.origin!==location.origin||!dest.pathname.startsWith(base)||dest.username||dest.password) continue;
        const a=document.createElement('a');a.href=dest.pathname+dest.search+dest.hash;a.textContent=l.label;actions.append(a);
      }catch{}
    }
    if(actions.childElementCount)el.append(actions);
    list.append(el);while(list.childElementCount>40)list.firstElementChild.remove();
    $('#chat').scrollTop=$('#chat').scrollHeight;
    return el;
  }
  const allowed=/^\/api\/(?:client\/(?:projects(?:\/PRJ-\d{2}-\d{3,12}(?:\/orders)?)?|inventory)|portal\/(?:shipping-orders|dashboard))\/?$/;
  const sensitive=/(?:\b(?:ord|prj|rdm|sku|po|sc)[-#\s]|\d{5,}|https?:|@|sk-[\w-]{6}|password|recipient|address|phone|invoice|tracking|my orders?|my account|our project|收件|订单号|快递单|项目号|地址|电话|密码|邮箱|客户信息|我的订单|我司|公司名称)/i;
  const dataIntent=/\b(?:prj|ord|rdm)-|how (?:many|much)|\b(?:status|track|tracking|shipped|received|in stock|eta|outstanding|where is my|attention|available|remaining|left|running low)\b|进度|多少|几件|到哪|发货了|到货了|是否已经|查一下|还剩|库存量|待办|有货|物流信息/i;
  function fallback(){
    return {text:t('I couldn’t verify that. Try a product name, order number or the step you’re on. For anything else, contact info@cyndiglobal.com.','这条信息我暂时无法确认。可以输入商品名、订单号或你正在操作的步骤，也可以联系 info@cyndiglobal.com。')};
  }
  async function general(q,signal){
    if(sensitive.test(q)||dataIntent.test(q))return fallback();
    const res=await fetch('/api/client/assistant',{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',
      headers:{'Content-Type':'application/json'},body:JSON.stringify({question:q,language:lang?'zh':'en'}),signal});
    if(res.status===401||res.status===403)throw Object.assign(new Error('Session'),{status:res.status});
    if(!res.ok){
      if(res.status===503||res.status===429)return {text:t('General AI is unavailable right now. I can still look up a product or order and walk you through the portal.','通用 AI 暂时不可用。可以继续问我产品、订单进度、库存或网站操作。')};
      return fallback();
    }
    const d=await res.json();
    return typeof d.text==='string'&&d.text.trim()?{text:t('AI · ','AI · ')+d.text.trim()}:fallback();
  }
  async function ask(raw){
    const q=raw.trim().slice(0,500);
    if(!q||busy)return;
    const id=++turn;
    controller=new AbortController();
    const signal=controller.signal;
    const active=controller;
    const timeout=setTimeout(()=>active.abort(),26000);
    $('#welcome').hidden=true;input.value='';busy=true;submit.disabled=true;
    $('#en').disabled=$('#zh').disabled=true;
    append(q,'mine');
    const pending=append(t('Checking…','正在查询…'),'pending');
    try{
      const user=await getJSON('/api/client/me',signal);
      if(account!==identity(user))throw Object.assign(new Error('Account changed'),{status:401});
      const ctx=page(), current=JSON.stringify(ctx);
      if(current!==lastContext)focus='';
      lastContext=current;
      const cache=new Map();
      ctx.focus=focus;
      ctx.get=path=>{
        const u=new URL(path,location.origin);
        if(u.origin!==location.origin||!allowed.test(u.pathname)||u.username||u.password||
          [...u.searchParams].some(([k,v])=>!['order','orderNo','offset','limit'].includes(k)||!/^[A-Za-z0-9-]{1,65}$/.test(v)))throw new Error('Unknown path');
        if(!cache.has(path))cache.set(path,getJSON(path,signal));
        return cache.get(path);
      };
      const direct=dataIntent.test(q)&&!/(?:^how (?:can|do|to|should)|^where (?:can|do)|如何|怎么(?:操作|创建|申请|使用|发起|发送|查询|查看))/i.test(q);
      const help=()=>window.CyndiHelpTopics(q,lang,has,ctx);
      let answer=direct?null:help();
      if(!answer)answer=await window.CyndiOrderAnswers(q,lang,has,ctx);
      if(!answer&&direct)answer=help();
      if(!answer)answer=cache.size?fallback():await general(q,signal);
      if(id!==turn)return;
      if(signal.aborted)throw new Error('Timed out');
      focus=answer.focus||'';
      pending.remove();
      append(answer.text,'',answer.links);
    }catch(e){
      if(id!==turn)return;
      pending.remove();
      if(e.status===401||e.status===403){
        list.replaceChildren();focus='';
        append(t('Your access changed. Reload the portal to check your account.','账号或权限已变化，请刷新页面重新验证。'),'',[{label:t('Reload','刷新'),href:base}]);
      }else append(t('I couldn’t retrieve a verified answer. Please try again or contact info@cyndiglobal.com.','暂时无法获取可靠信息。请稍后重试，或联系 info@cyndiglobal.com。'));
    }finally{
      clearTimeout(timeout);
      if(id===turn){busy=false;submit.disabled=!input.value.trim();$('#en').disabled=$('#zh').disabled=false;}
    }
  }
  $('form').onsubmit=e=>{e.preventDefault();ask(input.value);};
  input.oninput=()=>{submit.disabled=busy||!input.value.trim();};
  input.onkeydown=e=>{if(e.isComposing&&e.key==='Enter')e.stopPropagation();};
  $('#reset').onclick=reset;
  $('#close').onclick=()=>panel.close();
  panel.onclose=()=>{reset();launcher.setAttribute('aria-expanded','false');launcher.focus({preventScroll:true});};
  panel.onclick=e=>{if(e.target===panel){const r=panel.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)panel.close();}};
  launcher.onclick=()=>{
    if(panel.open)return;
    reset();launcher.setAttribute('aria-expanded','true');panel.showModal();
  };
  window.addEventListener('pagehide',()=>{if(panel.open)panel.close();reset();});
  const logout=document.getElementById('lg');
  if(logout)logout.addEventListener('click',()=>{
    try { sessionStorage.removeItem(preference); } catch {}
    lang=false;reset();
  });
  labels();
  (wrap||helpBar||document.body).append(host);
})();
