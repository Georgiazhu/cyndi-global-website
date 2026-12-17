(()=>{
const icons={
catalog:'<rect x="3" y="3" width="7.3" height="7.3" rx="2"/><rect x="13.7" y="3" width="7.3" height="7.3" rx="2"/><rect x="3" y="13.7" width="7.3" height="7.3" rx="2"/><rect x="13.7" y="13.7" width="7.3" height="7.3" rx="2"/>',
projects:'<path d="M2 6a2 2 0 0 1 2-2h5l2.6 2.6H20a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2Z"/><path d="M2 10h20"/>',
mockups:'<rect x="3" y="3" width="18" height="18" rx="4"/><path d="m4 17 6-6 4 4 3-3 4 4"/><circle cx="16" cy="8" r="1"/>',
requisitions:'<path d="M7 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2h-2"/><rect x="8" y="2" width="8" height="4" rx="1.5"/><path d="m7 11 1 1 2-2m3 1h4M7 16l1 1 2-2m3 1h4"/>',
inventory:'<path d="m12 2 9 5v10l-9 5-9-5V7Zm0 10 9-5m-9 5L3 7m9 5v10M7.5 4.5l9 5"/>',
team:'<circle cx="9" cy="8" r="3.5"/><path d="M2 20v-1c0-3 3-5 7-5s7 2 7 5v1ZM15 5c4 0 4 6 0 6m2 3c3 .5 5 2.5 5 5v1h-3"/>'
}
document.querySelectorAll('.mainnav nav>*').forEach(x=>{x.title=x.textContent.trim();x.setAttribute('aria-label',x.title);x.insertAdjacentHTML('afterbegin','<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+icons[x.dataset.nav||x.dataset.view]+'</svg>')})
})()
