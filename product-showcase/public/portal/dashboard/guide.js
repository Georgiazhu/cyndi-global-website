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
    [4.094,"Catalog"],
    [25.292,"Projects"],
    [50.11,"Shortlist"],
    [81.104,"Design approval"],
    [124.489,"Purchase orders"],
    [151.827,"Requisitions"],
    [157.09,"Shipping orders"],
    [197.917,"Personal links"],
    [247.222,"Public link"],
    [284.759,"Inventory"],
    [320.175,"Team and access"],
    [332.346,"Help and video"],
    [335.746,"Five-tab recap"]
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
      <div class="cg-stage">
        <video playsinline controls preload="none" aria-label="Portal tutorial with English captions"></video>
        <div class="cg-footer">
          <div class="cg-track" role="group" aria-label="Menu chapters">
            <input type="range" min="0" step="0.1" value="0" aria-label="Seek video">
          </div>
          <div class="cg-tools">
            <button type="button" class="cg-play"><svg viewBox="0 0 24 24"><path d="M6 4v16l14-8Z"/><path d="M5 4h5v16H5zM14 4h5v16h-5z"/></svg></button>
            <span class="cg-time"></span>
            <button type="button" class="cg-mute"><svg viewBox="0 0 24 24"><path d="M2 9h4l6-5v16l-6-5H2Z"/><path fill="none" stroke="currentColor" stroke-width="2" d="M15 8q4 4 0 8m3-11q7 7 0 14"/><path fill="none" stroke="currentColor" stroke-width="2" d="m15 9 6 6m0-6-6 6"/></svg></button>
            <input type="range" class="cg-volume" aria-label="Volume" min="0" max="1" step=".01" value="1">
            <select class="cg-speed" aria-label="Playback speed"><option value=".75">0.75×</option><option value="1" selected>1×</option><option value="1.25">1.25×</option><option value="1.5">1.5×</option><option value="2">2×</option></select>
            <button type="button" class="cg-full" title="Full screen" aria-label="Full screen"><svg viewBox="0 0 24 24"><path fill="none" stroke="currentColor" stroke-width="2" d="M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6"/></svg></button>
          </div>
        </div>
      </div>
      <div role="status" hidden>Video unavailable. Please close and try again.</div>
`;
    document.body.append(dialog);
    video = dialog.querySelector('video');
    const menu = dialog.querySelector('select');
    chapters.forEach(([sec,label]) => menu.add(new Option(label,sec)));
    menu.onchange = () => { video.currentTime = Number(menu.value); };
    const timeline = dialog.querySelector('.cg-track');
    const seek = timeline.querySelector('input');
    const clock = dialog.querySelector('.cg-time');
    const play = dialog.querySelector('.cg-play');
    const volume = dialog.querySelector('.cg-volume');
    const mute = dialog.querySelector('.cg-mute');
    const full = dialog.querySelector('.cg-full');
    const speed = dialog.querySelector('.cg-speed');
    const format = t => Math.floor(t/60) + ':' + String(Math.floor(t%60)).padStart(2,'0');
    const duration = () => Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 343.958;
    function label(el,text) {
      el.title = text;
      el.setAttribute('aria-label',text);
    }
    const stops = ['Catalog','Projects','Requisitions','Inventory','Team and access'].map(name => {
      const [sec] = chapters.find(([,title]) => title === name);
      const node = document.createElement('button');
      node.type = 'button';
      node.className = 'cg-stop';
      node.textContent = name === 'Team and access' ? 'Team' : name;
      label(node,node.textContent + ' · ' + format(sec));
      node.onclick = () => { video.currentTime = sec; sync(); };
      timeline.append(node);
      return {node,sec};
    });
    function layout() {
      seek.max = duration();
      for (const {node,sec} of stops) node.style.setProperty('--at',100*sec/duration() + '%');
      sync();
    }
    function sync() {
      const now = video.currentTime;
      if (document.activeElement !== menu) menu.selectedIndex = chapters.filter(([s]) => s <= now).length - 1;
      seek.value = now;
      timeline.style.setProperty('--progress', Math.min(100,100*now/duration()) + '%');
      clock.textContent = format(now) + ' / ' + format(Math.ceil(duration()));
      seek.setAttribute('aria-valuetext',clock.textContent);
      const current = stops.filter(s => s.sec <= now).pop();
      for (const stop of stops) {
        if (stop === current && now < chapters[12][0]) stop.node.setAttribute('aria-current','step');
        else stop.node.removeAttribute('aria-current');
        stop.node.classList.toggle('cg-passed',stop.sec <= now);
      }
    }
    for (const event of ['timeupdate','seeking','seeked']) video.addEventListener(event,sync);
    video.addEventListener('durationchange',layout);
    menu.onblur = sync;
    seek.oninput = () => { video.currentTime = Number(seek.value); sync(); };
    function updatePlay() {
      play.classList.toggle('playing',!video.paused);
      label(play,video.paused ? 'Play' : 'Pause');
    }
    play.onclick = video.onclick = () => {
      if (video.paused) video.play().catch(updatePlay);
      else video.pause();
    };
    video.onplay = video.onpause = updatePlay;
    mute.onclick = () => {
      if (!video.volume) { video.volume = 1; video.muted = false; }
      else video.muted = !video.muted;
    };
    volume.oninput = () => { video.volume = Number(volume.value); video.muted = false; };
    function updateVolume() {
      const quiet = video.muted || !video.volume;
      mute.classList.toggle('quiet',quiet);
      label(mute,quiet ? 'Unmute' : 'Mute');
      volume.value = video.muted ? 0 : video.volume;
    }
    video.onvolumechange = updateVolume;
    speed.onchange = () => { video.playbackRate = Number(speed.value); };
    const stage = dialog.querySelector('.cg-stage');
    full.hidden = !document.fullscreenEnabled && !video.webkitEnterFullscreen;
    full.onclick = async () => {
      try {
        if (document.fullscreenElement === stage) await document.exitFullscreen();
        else if (document.fullscreenEnabled) await stage.requestFullscreen();
        else video.webkitEnterFullscreen();
      } catch { video.webkitEnterFullscreen?.(); }
    };
    document.addEventListener('fullscreenchange', () => {
      label(full,document.fullscreenElement === stage ? 'Exit full screen' : 'Full screen');
    });
    layout(); updatePlay(); updateVolume();
    video.controls = false;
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
      if (document.fullscreenElement === stage) document.exitFullscreen().catch(() => {});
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
      video.src = '/portal/dashboard/portal-guide-v5.mp4';
    }
    video.play().catch(() => {}); // Native play remains available if autoplay is blocked.
  };
})();
