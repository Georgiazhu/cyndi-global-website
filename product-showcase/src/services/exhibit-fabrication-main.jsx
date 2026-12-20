import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../index.css'
import CyndiNavbar from '../cyndi/CyndiNavbar'
import ExhibitFabrication from './ExhibitFabrication.jsx'

// The overview is served as HTML so the copy is readable before the gallery loads.
const catSlug = new URLSearchParams(window.location.search).get('cat')
document.getElementById('exhibit-overview').hidden = Boolean(catSlug)

createRoot(document.getElementById('exhibit-nav')).render(
  <StrictMode>
    <CyndiNavbar />
  </StrictMode>,
)

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <ExhibitFabrication catSlug={catSlug} />
  </StrictMode>,
)
