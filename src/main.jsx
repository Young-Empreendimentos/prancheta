import React from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.jsx'
import './styles.css'

// Deploy novo troca o hash dos "chunks" sob demanda (ex.: o do Word). Se a aba ficou aberta de antes do
// deploy, o pedaço antigo some (404) e dá "Failed to fetch dynamically imported module". Recarrega UMA vez
// pra pegar a versão nova — sem loop (guarda um flag na sessão).
function recarregarUmaVez() {
  if (sessionStorage.getItem('chunkReload')) return
  sessionStorage.setItem('chunkReload', '1')
  location.reload()
}
window.addEventListener('vite:preloadError', e => { e.preventDefault(); recarregarUmaVez() })
window.addEventListener('unhandledrejection', e => {
  const msg = String((e.reason && (e.reason.message || e.reason)) || '')
  if (/dynamically imported module|Importing a module script failed|error loading dynamically/i.test(msg)) recarregarUmaVez()
})

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)
