import { useEffect, useRef, useState } from 'react'

// The logistics, furniture and exhibit pages share the same public destinations.
// A service already open in the browser is displayed as a label.
const menus = [
  ['Custom SWAG', [
    ['Swag for quant firms', '/quant-finance/custom-swag/'],
    ['Product catalog', '/shop'],
    ['Design studio', '/home-v21/studio#studio'],
    ['Kitting', '/#kitting'],
    ['Inventory and distribution', '/quant-finance/fulfillment/'],
    ['Warehouse facilities', '/services/warehousing'],
    ['Track a shipment', '/services/shipping'],
  ]],
  ['Social & Content', [
    ['Employer branding', '/quant-finance/employer-branding/'],
    ['Compare eight channels', '/quant-finance/employer-branding/#channels'],
    ['Brand photography', '/#photography'],
    ['Video production', '/#video'],
  ]],
  ['Events & Exhibitions', [
    ['APAC campus recruiting', '/quant-finance/campus-recruiting/'],
    ['Event planning', '/#planning'],
    ['Booth construction', '/services/exhibit-fabrication'],
    ['Office furniture', '/services/office-furniture'],
    ['On-site distribution', '/#distribution'],
    ['Event essentials', '/#essentials'],
    ['Watch three event videos', '/#event-services'],
  ]],
]

export default function CyndiNavbar() {
  const header = useRef(null)
  const mobile = useRef(null)
  const [mobileOpen, setMobileOpen] = useState(false)
  const current = window.location.pathname.replace(/\.html$/, '') + window.location.search

  useEffect(() => {
    const bar = header.current
    const close = () => {
      bar.querySelectorAll('details[open]').forEach(item => { item.open = false })
      setMobileOpen(false)
    }
    const outside = e => { if (!bar.contains(e.target)) close() }
    const escape = e => {
      if (e.key !== 'Escape') return
      const active = bar.querySelector('details[open]')
      if (active) {
        active.open = false
        active.querySelector('summary').focus()
      } else {
        if (mobile.current.getAttribute('aria-expanded') === 'true') mobile.current.focus()
        close()
      }
    }
    document.addEventListener('click', outside)
    document.addEventListener('focusin', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('click', outside)
      document.removeEventListener('focusin', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [])

  return (
    <header ref={header} className="fixed inset-x-0 top-0 z-40 flex h-20 items-center justify-between gap-3 border-b border-stone-200 bg-[#faf9f5] px-[4%] text-sm font-medium">
      <a href="/" aria-label="Cyndi Global home">
        <img src="/home-v21/cyndiglobal.webp" alt="Cyndi Global" className="-ml-3 w-36 lg:w-48" />
      </a>
      <button type="button" ref={mobile} aria-expanded={mobileOpen} aria-controls="service-navigation"
        className="order-last cursor-pointer py-3 lg:hidden" onClick={() => setMobileOpen(value => !value)}>
        {mobileOpen ? 'Close' : 'Menu'}
      </button>
      <nav id="service-navigation" aria-label="Main navigation"
        className={`${mobileOpen ? 'block' : 'hidden'} absolute inset-x-0 top-full max-h-[75dvh] overflow-y-auto border-b border-stone-200 bg-[#faf9f5] px-[5%] pb-5 shadow-lg lg:static lg:flex lg:items-center lg:gap-6 lg:overflow-visible lg:border-0 lg:p-0 lg:shadow-none xl:gap-9`}>
        {menus.map(([label, links]) => (
          <details name="service-menu" key={label} className="group relative">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-2 py-3 hover:text-[#b7410e] group-open:text-[#b7410e]">
              {label}<span aria-hidden="true" className="group-open:rotate-180">⌄</span>
            </summary>
            <div className="pl-4 lg:absolute lg:left-1/2 lg:top-full lg:w-64 lg:-translate-x-1/2 lg:rounded-xl lg:border lg:border-stone-200 lg:bg-white lg:p-3 lg:shadow-lg">
              {links.map(([title, href]) => current === href
                ? <span key={href} aria-current="page" className="block px-3 py-2.5 text-stone-500">{title}</span>
                : <a key={href} href={href} className="block rounded-md px-3 py-2.5 hover:bg-stone-100 hover:text-[#b7410e]">{title}</a>)}
            </div>
          </details>
        ))}
        <a href="/contact-us/" className="block py-3 hover:text-[#b7410e]">Contact us</a>
        <a href="/zh/quant-finance/" hrefLang="zh-Hans" lang="zh-Hans" className="block py-3 hover:text-[#b7410e]">中文</a>
      </nav>
      <a href="/portal/login/" className="ml-auto shrink-0 rounded-full bg-stone-900 px-3 py-2 text-xs text-white hover:bg-[#b7410e] sm:px-5 sm:py-3 sm:text-sm lg:ml-0">
        Portal login <span aria-hidden="true">↗</span>
      </a>
    </header>
  )
}
