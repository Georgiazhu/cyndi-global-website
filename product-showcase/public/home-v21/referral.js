// Keep only an explicit, recognized public campaign source across marketing pages.
// No cookies, storage, visitor identifiers, referrer inspection or external requests.
(() => {
  const channels = new Map([
    ['linkedin','LinkedIn'], ['instagram','Instagram'], ['facebook','Facebook'],
    ['x','X'], ['youtube','YouTube'], ['wechat','WeChat'], ['xiaohongshu','Xiaohongshu'], ['douyin','Douyin']
  ])
  const source = new URLSearchParams(location.search).get('utm_source')?.toLowerCase()
  if (!channels.has(source)) return
  document.documentElement.dataset.campaignChannel = channels.get(source)
  const isPublic = /^\/(?:$|(?:zh\/)?(?:work|quant-finance)\/|(?:zh\/)?tech-merchandise\/$|contact-us\/|home-v21\/studio$|services\/(?:exhibit-fabrication|office-furniture|warehousing)$)/
  for (const link of document.querySelectorAll('a[href^="/"]')) {
    const dest = new URL(link.href)
    if (dest.origin !== location.origin || !isPublic.test(dest.pathname) || dest.searchParams.has('utm_source')) continue
    dest.searchParams.set('utm_source', source)
    link.href = dest.href
  }
})()
