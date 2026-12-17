// The guide is a public video. Only offer this HRT-specific tutorial in the two intended workspaces.
(async function () {
  'use strict';
  const catalog = document.getElementById('showcase-root');
  let me;
  try {
    if (window.CyndiMeRaw) {
      const response = await window.CyndiMeRaw;
      if (response.status !== 200) return;
      me = response.data;
    } else if (catalog) {
      const response = await fetch('/api/client/me', {cache:'no-store', credentials:'same-origin'});
      if (!response.ok) return;
      me = await response.json();
    }
  } catch { return; }
  if (!['HRT','CYT'].includes(String(me?.client?.code).toUpperCase())) return;

  const chapters = [
    [0,"Welcome"],
    [5,"Catalog"],
    [27.958,"Projects"],
    [55.708,"Shortlist"],
    [89.25,"Design approval"],
    [136.125,"Purchase orders"],
    [165.583,"Requisitions"],
    [172.792,"Shipping orders"],
    [216.625,"Personal links"],
    [269.042,"Public link"],
    [308.875,"Inventory"],
    [347.208,"Team and access"],
    [360.417,"Help and video"],
    [364.417,"Five-tab recap"]
  ];
  const button = document.createElement('button');
  button.type = 'button';
  button.id = 'cg-guide';
  button.title = 'Video Guide';
  button.setAttribute('aria-label',button.title);
  button.setAttribute('aria-haspopup','dialog');
  button.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="1.9"><circle cx="12" cy="12" r="9.3"/><path d="M10 8.4 15.6 12 10 15.6Z" stroke-linejoin="round" fill="currentColor"/></svg><span>Video Guide</span>';
  const manual = document.createElement('a');
  manual.id = 'cg-manual';
  manual.href = '/portal/dashboard/help/';
  manual.target = '_blank';
  manual.rel = 'noopener noreferrer';
  manual.title = 'Help Manual (opens in a new tab)';
  manual.setAttribute('aria-label', manual.title);
  manual.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14"/></svg><span>Help Manual</span>';
  const resources = document.createElement('div');
  resources.id = 'cg-resources';
  resources.append(manual, button);
  function mount() {
    const account = document.querySelector('.mainnav #userMenu,.pn-bar:not([data-nav-placeholder]) .pn-user');
    if (account && account.previousElementSibling !== resources) account.before(resources);
  }
  mount();
  if (catalog) new MutationObserver(mount).observe(catalog, {subtree:true, childList:true});

  let dialog, video;
  function createPlayer() {
    dialog = document.createElement('dialog');
    dialog.id = 'cg-player';
    dialog.setAttribute('aria-labelledby','cg-title');
    dialog.innerHTML = `
      <div class="cg-row"><strong id="cg-title">Video Guide</strong>
        <select aria-label="Jump to chapter"></select>
        <button type="button" aria-label="Back 10 seconds" title="Back 10 seconds" data-skip="-10">−10s</button>
        <button type="button" aria-label="Forward 10 seconds" title="Forward 10 seconds" data-skip="10">+10s</button>
        <button type="button" aria-label="Close video" title="Close" autofocus class="cg-close">×</button></div>
      <video playsinline controls preload="none" aria-label="Portal tutorial with English captions"></video>
      <div role="status" hidden>Video unavailable. Please close and try again.</div>
`;
    document.body.append(dialog);
    video = dialog.querySelector('video');
    const menu = dialog.querySelector('select');
    chapters.forEach(([sec,label]) => menu.add(new Option(label,sec)));
    menu.onchange = () => { video.currentTime = Number(menu.value); };
    video.ontimeupdate = () => {
      if (document.activeElement === menu) return;
      menu.selectedIndex = chapters.filter(([s]) => s <= video.currentTime).length - 1;
    };
    menu.onblur = video.ontimeupdate;
    for (const control of dialog.querySelectorAll('[data-skip]')) {
      control.onclick = () => {
        video.currentTime = Math.max(0,Math.min(video.duration || Infinity,video.currentTime + Number(control.dataset.skip)));
      };
    }
    video.onerror = () => { dialog.querySelector('[role=status]').hidden = false; };
    dialog.querySelector('.cg-close').onclick = () => dialog.close();
    dialog.onclick = e => {
      if (e.target !== dialog) return;
      const r = dialog.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dialog.close();
    };
    dialog.onclose = () => {
      video.pause();
      if (button.isConnected) button.focus({preventScroll:true});
    };
    window.addEventListener('pagehide', () => video.pause());
  }
  button.onclick = () => {
    if (!dialog) createPlayer();
    dialog.showModal();
    if (!video.src || video.error) {
      dialog.querySelector('[role=status]').hidden = true;
      video.defaultPlaybackRate = 1.09;
      video.src = '/portal/dashboard/portal-guide-v3.mp4';
    }
    video.play().catch(() => {}); // Native play remains available if autoplay is blocked.
  };
})();
