// Loaded ahead of the guide on both pages. Share the same membership request.
(async function () {
  'use strict';
  const catalog = document.getElementById('showcase-root');
  const root = document.getElementById('view-insights');
  if (!catalog && !root) return;
  if (!window.CyndiMeRaw && catalog) {
    window.CyndiMeRaw = fetch('/api/client/me', {cache:'no-store', credentials:'same-origin'})
      .then(async response => ({status:response.status, data:await response.json()}));
  }
  const result = await Promise.resolve(window.CyndiMeRaw).catch(() => null);
  const me = result?.data;
  if (result?.status !== 200 || String(me?.client?.code).toUpperCase() !== 'HRT' ||
      !me?.capabilities?.includes('catalog.view')) return;

  const link = document.createElement(catalog ? 'a' : 'button');
  link.title = 'Swag Insights';
  link.setAttribute('aria-label', link.title);
  link.id = 'si-nav';
  link.innerHTML = '<svg class="pn-icon" viewBox="0 0 24 24" width="21" height="21" stroke="currentColor" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3v16q0 2 2 2h16M7 16v-3m5 3v-6m5 6v-3m4 3V8M7 9l5-5 5 4 4-5"/></svg>Swag Insights';
  link.style.whiteSpace = 'nowrap';
  if (catalog) {
    link.href = '/portal/dashboard/?view=insights';
    link.className = 'pn-item';
    const mount = () => {
      const nav = catalog.querySelector('.pn-bar:not([data-nav-placeholder]) .pn-nav');
      const first = nav?.querySelector('a.pn-item:not(#si-nav)');
      if (first && first.previousElementSibling !== link) first.before(link);
    };
    mount();
    new MutationObserver(mount).observe(catalog, {childList:true, subtree:true});
    return;
  }

  const anchor = document.querySelector('.mainnav [data-nav="catalog"]');
  if (!anchor) return;
  link.type = 'button';
  link.dataset.view = 'insights';
  link.addEventListener('click', () => {
    if (root.classList.contains('active')) {
      if (root.querySelector('#si-home')) root.dispatchEvent(new Event('insights-home'));
      else if (location.search.includes('insightReport=') || location.search.includes('insightTab=')) location.assign('/portal/dashboard/?view=insights');
      window.scrollTo(0,0);
    } else setView('insights');
  });
  anchor.before(link);
  let loading = false;
  function activate() {
    const active = root.classList.contains('active');
    link.classList.toggle('active', active);
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
    if (!active || loading) return;
    loading = true;
    root.textContent = 'Loading Swag Insights…';
    const style = document.createElement('link');
    style.rel = 'stylesheet';
    style.href = '/portal/dashboard/insights.css?v=2';
    document.head.append(style);
    const app = document.createElement('script');
    app.src = '/portal/dashboard/insights.js?v=2';
    app.onerror = () => {
      const retry = document.createElement('button');
      retry.className = 'btn line';
      retry.textContent = 'Retry Swag Insights';
      retry.onclick = () => { loading = false; style.remove(); app.remove(); activate(); };
      root.replaceChildren(retry);
    };
    document.head.append(app);
  }
  activate();
  new MutationObserver(activate).observe(root,{attributes:true, attributeFilter:['class']});
})();
