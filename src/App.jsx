import { useState, useMemo, useEffect, useRef } from 'react'
import { decodeDXF, parseDXF } from './engine/dxf.js'
import { collectSources, buildLoteamento, lotMemorial, computeQuadroAreas, mergeSources, lotKey, fmtQuadra, detectQuadraMarcos } from './engine/loteamento.js'
import { nb } from './engine/extenso.js'
import { toGMS, quadAbbr } from './engine/geometry.js'
import { exportMemoriaisDocx } from './export/docx.js'
import Modal from './components/Modal.jsx'
import Viewer from './components/Viewer.jsx'
import ModelosPage from './components/ModelosPage.jsx'
import MarcosPage from './components/MarcosPage.jsx'
import Login from './components/Login.jsx'
import ProjetosPage from './components/ProjetosPage.jsx'
import { listModelos, getModelo, saveModelo } from './models/modelo.js'
import { QuadroAreasPanel, GlebaPanel, ViasAreasPanel, ConferenciaPanel, EditableMemo } from './components/panels.jsx'
import { supabase } from './supabase.js'
import { criarProjeto, carregarProjeto, salvarProjeto, anexarDxfExtra, removerDxfExtra } from './cloud.js'

// ---- App: porta de autenticação (login Google @young) ----
export default function App() {
  const [session, setSession] = useState(undefined)
  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session))
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) =>
      setSession(prev => (prev && s && prev.user?.id === s.user?.id ? prev : s)))  // não reseta no refresh de token
    return () => sub.subscription.unsubscribe()
  }, [])
  if (session === undefined) return <div className="app"><main className="empty-state"><div className="detail-empty">Carregando…</div></main></div>
  if (!session) return <div className="app"><Login /></div>
  return <Workspace session={session} />
}

// ---- Workspace: o app em si, com projetos na nuvem ----
function Workspace({ session }) {
  const [state, setState] = useState(null)
  const [projetoId, setProjetoId] = useState(null)
  const [resolutions, setResolutions] = useState({})
  const [glebaConf, setGlebaConf] = useState({})
  const [quadraRenames, setQuadraRenames] = useState({})   // correção da quadra por lote (chave = lotKey → nome); vai pra tela e pro Word
  const [fileName, setFileName] = useState('')
  const [sel, setSel] = useState(-1)
  const [modal, setModal] = useState(null)
  const [erro, setErro] = useState('')
  const [abrindo, setAbrindo] = useState('')      // mensagem enquanto baixa/abre um projeto (arquivos grandes não travam a tela)
  const [exporting, setExporting] = useState(false)
  const [view, setView] = useState('projetos')   // projetos | memorial | modelos | marcos
  const [numeracao, setNumeracaoState] = useState('dxf')
  const [dxfRaw, setDxfRaw] = useState('')
  const [dxfExtraRaw, setDxfExtraRaw] = useState('')     // DXF complementar (ruas/áreas desenhadas à parte)
  const [dxfExtraPath, setDxfExtraPath] = useState('')   // caminho dele no Storage (persistido em dados)
  const [dxfExtraName, setDxfExtraName] = useState('')
  const [juntarAlinhar, setJuntarAlinhar] = useState(false)  // false = lado a lado (não sobrepõe); true = sobrepor pela gleba
  const [salvo, setSalvo] = useState(true)
  const [textos, setTextos] = useState({})   // textos de memorial editados à mão (chave → texto); salvos no projeto
  const [modelos, setModelos] = useState(() => listModelos())
  const [modeloId, setModeloId] = useState('alegrete-rs')
  const modelo = useMemo(() => getModelo(modeloId), [modeloId, modelos])
  const loteamento = modelo.loteamento || '—'
  const municipio = modelo.municipio || '—'
  const opts = { loteamento, municipio, modelo }

  function setNumeracao(mode) {
    setNumeracaoState(mode)
    setState(s => s ? buildLoteamento(s.model, s.sources, { resolutions, numeracao: mode, lotLayer: s.lotLayer, quadraRenames }) : s)
  }
  // edição manual do texto de uma seção do memorial (val=null descarta a edição e volta ao texto gerado)
  function setTexto(kid, val) { setTextos(t => { const n = { ...t }; if (val == null) delete n[kid]; else n[kid] = val; return n }) }
  // tema claro/escuro (claro é o padrão; escuro só se a pessoa escolher; persiste em localStorage)
  const [theme, setTheme] = useState(() => (typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark') ? 'dark' : 'light')
  function toggleTheme() {
    const n = theme === 'dark' ? 'light' : 'dark'; setTheme(n)
    const el = document.documentElement; if (n === 'dark') el.dataset.theme = 'dark'; else delete el.dataset.theme
    try { localStorage.setItem('prancheta-theme', n) } catch { /* ignora */ }
  }
  // monta o estado a partir do DXF principal (lotes) + opcional DXF complementar (ruas/áreas), juntando-os (alinha pela gleba)
  function montarEstado(mainRaw, extraRaw, { resolutions: res = {}, numeracao: num = 'dxf', quadraRenames: qr = {}, alinhar = false } = {}) {
    const model = parseDXF(mainRaw)
    let sources = collectSources(model)
    if (extraRaw) { try { sources = mergeSources(sources, collectSources(parseDXF(extraRaw)), { alinhar }) } catch { /* DXF extra inválido: ignora */ } }
    return buildLoteamento(model, sources, { resolutions: res, numeracao: num, quadraRenames: qr })
  }

  // AUTO-SAVE na nuvem: toda edição do projeto aberto vai sendo salva (debounce). Espelho síncrono
  // em localStorage por projeto garante que nada se perde nem se fechar a aba no meio.
  useEffect(() => {
    if (!projetoId || !dxfRaw) return
    const dados = { resolutions, glebaConf, quadraRenames, numeracao, modeloId, sel, textos, dxfExtraPath, dxfExtraName, juntarAlinhar }
    try { localStorage.setItem('prancheta-proj-' + projetoId, JSON.stringify(dados)) } catch { /* ignora */ }
    setSalvo(false)
    const t = setTimeout(() => { salvarProjeto(projetoId, { dados }).then(() => setSalvo(true)).catch(() => { }) }, 600)
    return () => clearTimeout(t)
  }, [projetoId, dxfRaw, resolutions, glebaConf, quadraRenames, numeracao, modeloId, sel, textos, dxfExtraPath, dxfExtraName, juntarAlinhar])
  // flush ao trocar de aba / fechar
  useEffect(() => {
    const flush = () => { if (projetoId && dxfRaw) salvarProjeto(projetoId, { dados: { resolutions, glebaConf, quadraRenames, numeracao, modeloId, sel, textos, dxfExtraPath, dxfExtraName, juntarAlinhar } }).catch(() => { }) }
    const onVis = () => { if (document.visibilityState === 'hidden') flush() }
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [projetoId, dxfRaw, resolutions, glebaConf, quadraRenames, numeracao, modeloId, sel, textos, dxfExtraPath, dxfExtraName, juntarAlinhar])

  function limparAberto() {
    setState(null); setProjetoId(null); setResolutions({}); setGlebaConf({}); setQuadraRenames({}); setDxfRaw(''); setFileName(''); setSel(-1); setNumeracaoState('dxf'); setModal(null); setTextos({}); setDxfExtraRaw(''); setDxfExtraPath(''); setDxfExtraName(''); setJuntarAlinhar(false)
  }
  function voltarProjetos() { limparAberto(); setView('projetos'); setErro('') }

  // abre um projeto já salvo na nuvem
  async function onAbrir(p) {
    setErro('')
    setAbrindo('Baixando o desenho… (arquivos grandes podem demorar)')
    try {
      const proj = await carregarProjeto(p.id)
      if (!proj.dxfRaw) { setErro('Projeto sem DXF salvo.'); setAbrindo(''); return }
      const dados = proj.dados || {}
      setAbrindo('Abrindo o desenho…')
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))   // deixa a tela pintar o "Abrindo…" antes do processamento pesado
      const st = montarEstado(proj.dxfRaw, proj.dxfExtraRaw, { resolutions: dados.resolutions || {}, numeracao: dados.numeracao || 'dxf', quadraRenames: dados.quadraRenames || {}, alinhar: dados.juntarAlinhar ?? false })
      setProjetoId(p.id); setState(st); setResolutions(dados.resolutions || {}); setGlebaConf(dados.glebaConf || {}); setQuadraRenames(dados.quadraRenames || {}); setJuntarAlinhar(dados.juntarAlinhar ?? false)
      setNumeracaoState(dados.numeracao || 'dxf'); if (dados.modeloId) setModeloId(dados.modeloId); setTextos(dados.textos || {})
      setDxfExtraRaw(proj.dxfExtraRaw || ''); setDxfExtraPath(dados.dxfExtraPath || ''); setDxfExtraName(dados.dxfExtraName || '')
      setFileName(proj.arquivo || ''); setSel(dados.sel ?? -1); setDxfRaw(proj.dxfRaw); setView('memorial'); setSalvo(true)
    } catch (err) { setErro('Falha ao abrir: ' + err.message) } finally { setAbrindo('') }
  }

  // novo projeto: lê o DXF, cria na nuvem e abre
  async function onNovo(e) {
    const f = e.target.files[0]; if (!f) return
    e.target.value = ''; setErro('')
    setAbrindo('Lendo o desenho…')
    try {
      if (/\.dwg$/i.test(f.name)) { setErro('Arquivo .dwg não é lido diretamente — exporte como .dxf no AutoCAD.'); setAbrindo(''); return }
      const raw = decodeDXF(await f.arrayBuffer())
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      const model = parseDXF(raw), sources = collectSources(model)
      const st = buildLoteamento(model, sources, { resolutions: {}, numeracao: 'dxf' })
      if (!st.lots.length) {
        const temGeo = (model.entities || []).some(x => x.type === 'line' || x.type === 'arc' || x.type === 'lwpolyline')
        const q = detectQuadraMarcos(model, sources, {})
        setErro(q.quadras.length
          ? 'Nenhum LOTE fechado neste DXF — mas encontrei ' + q.quadras.length + ' quadra(s). Para numerar os PONTOS DAS QUADRAS, abra "◉ Marcos & exportar DXF" e escolha "Quadras". (Para o memorial dos lotes, o DXF precisa ter cada lote como polilinha fechada.)'
          : temGeo
            ? 'O desenho foi lido, mas nenhum LOTE foi reconhecido. Cada lote precisa ser uma POLILINHA FECHADA (na camada "LOTE") com um texto "LOTE nn" dentro. Desenho de agrimensor com linhas soltas e pontos numerados não é lido — abra a planta do loteamento com os lotes fechados.'
            : 'Nenhum lote encontrado. Confirme que é um DXF de loteamento (lotes como polilinha fechada na camada "LOTE", com rótulo "LOTE nn").')
      }
      const nome = f.name.replace(/\.(dxf|txt)$/i, '')
      setAbrindo('Enviando para a nuvem… (arquivos grandes podem demorar)')
      const id = await criarProjeto({ nome, dxfRaw: raw, arquivo: f.name, dados: {} })
      setProjetoId(id); setState(st); setResolutions({}); setGlebaConf({}); setQuadraRenames({}); setFileName(f.name); setSel(-1); setDxfRaw(raw); setNumeracaoState('dxf'); setTextos({}); setDxfExtraRaw(''); setDxfExtraPath(''); setDxfExtraName(''); setJuntarAlinhar(false); setView('memorial'); setSalvo(true)
    } catch (err) { setErro('Falha ao criar o projeto: ' + err.message) } finally { setAbrindo('') }
  }

  // junta um DXF COMPLEMENTAR (ruas/áreas desenhadas à parte) ao projeto — alinha pela gleba e redesenha
  async function onJuntarExtra(e) {
    const f = e.target.files[0]; if (!f) return
    e.target.value = ''; setErro('')
    try {
      if (/\.dwg$/i.test(f.name)) { setErro('Arquivo .dwg não é lido — exporte como .dxf no AutoCAD.'); return }
      const raw = decodeDXF(await f.arrayBuffer())
      const st = montarEstado(dxfRaw, raw, { resolutions, numeracao, quadraRenames, alinhar: juntarAlinhar })
      const path = await anexarDxfExtra(projetoId, raw)
      setDxfExtraRaw(raw); setDxfExtraPath(path); setDxfExtraName(f.name); setState(st)
    } catch (err) { setErro('Falha ao juntar o DXF: ' + err.message) }
  }
  async function onRemoverExtra() {
    try { if (dxfExtraPath) await removerDxfExtra(dxfExtraPath) } catch { /* ignora */ }
    setDxfExtraRaw(''); setDxfExtraPath(''); setDxfExtraName(''); setJuntarAlinhar(false)
    setState(montarEstado(dxfRaw, '', { resolutions, numeracao, quadraRenames }))
  }
  // alterna entre "lado a lado" (não sobrepõe) e "sobrepor pela gleba", e redesenha
  function alternarAlinhar(val) {
    setJuntarAlinhar(val)
    if (dxfRaw) setState(montarEstado(dxfRaw, dxfExtraRaw, { resolutions, numeracao, quadraRenames, alinhar: val }))
  }

  function resolveSide(sk, kind, val) {
    const nr = { ...resolutions }; if (!kind) delete nr[sk]; else nr[sk] = { kind, val }
    setResolutions(nr)
    setState(s => buildLoteamento(s.model, s.sources, { resolutions: nr, lotLayer: s.lotLayer, numeracao, quadraRenames }))
  }
  // corrige o nome da quadra: por padrão aplica à QUADRA TODA (todos os lotes com a mesma quadra automática).
  // Guarda por lote (lotKey) p/ sobreviver ao reparse; vazio ou = ao automático remove a correção. Vai pro Word.
  function renomearQuadra(lot, novo, soEsteLote = false) {
    const bruto = String(novo || '').trim(), nome = fmtQuadra(bruto)        // normaliza ("e"->"E", "4"->"04")
    const alvo = soEsteLote ? [lot] : state.lots.filter(l => l.quadraAuto === lot.quadraAuto)
    const nr = { ...quadraRenames }
    alvo.forEach(l => { const k = lotKey(l); if (!bruto || nome === fmtQuadra(l.quadraAuto)) delete nr[k]; else nr[k] = nome })
    setQuadraRenames(nr)
    const st = buildLoteamento(state.model, state.sources, { resolutions, lotLayer: state.lotLayer, numeracao, quadraRenames: nr })
    setState(st)
    const k = lotKey(lot); const i = st.lots.findIndex(l => lotKey(l) === k)   // renomear reordena: mantém o mesmo lote em foco
    if (i >= 0) setSel(i)
  }
  function onSideSelect(sk, v) {
    if (!v) return resolveSide(sk, null)
    if (v.startsWith('rua|')) return resolveSide(sk, 'rua', v.slice(4))
    if (v.startsWith('conf|')) return resolveSide(sk, 'livre', v.slice(5))
    if (v.startsWith('lote|')) { const n = prompt('Confronta qual lote? (ex.: Lote 12)'); if (n) resolveSide(sk, 'livre', /lote/i.test(n) ? n.trim() : 'Lote ' + n.trim()) }
    else { const t = prompt('Descreva a confrontação (fica salva no modelo da cidade para reusar):'); if (t) { const val = t.trim(); addConfrontacao(val); resolveSide(sk, 'livre', val) } }
  }
  function addConfrontacao(val) {
    if (!val || (modelo.confrontacoes || []).includes(val)) return
    saveModelo({ ...modelo, confrontacoes: [...(modelo.confrontacoes || []), val] })
    setModelos(listModelos())
  }
  async function onExport() {
    if (!state) return
    setExporting(true)
    try { await exportMemoriaisDocx(state, { loteamento, municipio, glebaConf, modelo, textos }) }
    catch (err) { setErro('Falha ao gerar o Word: ' + err.message) }
    setExporting(false)
  }

  const quadro = useMemo(() => state ? computeQuadroAreas(state) : null, [state])
  const nPend = state ? state.lots.reduce((a, l) => a + l.pend, 0) : 0
  const lot = state && sel >= 0 ? state.lots[sel] : null
  const email = session.user?.email || ''
  const sair = () => supabase.auth.signOut({ scope: 'local' })

  if (view === 'modelos') return <div className="app"><ModelosPage onClose={() => { setModelos(listModelos()); setView(state ? 'memorial' : 'projetos') }} /></div>
  if (view === 'marcos') return <div className="app"><MarcosPage state={state} numeracao={numeracao} setNumeracao={setNumeracao} loteamento={loteamento} dxfRaw={dxfRaw} onClose={() => setView('memorial')} /></div>

  if (view === 'projetos') return (
    <div className="app">
      <header className="topbar">
        <div className="brand"><span className="mark">Y</span><span className="name">Prancheta</span><span className="tag">memorial de loteamento · Young</span></div>
        <div className="actions">
          <button className="btn" onClick={() => setView('modelos')} title="Definir a redação do memorial por cidade/cartório">⚙ Modelos</button>
          <span className="tb-div" />
          <button className="theme-btn" onClick={toggleTheme} title="Alternar tema claro/escuro">{theme === 'dark' ? '☀' : '☾'}</button>
          <span className="user-chip" title={email}>{email}</span>
          <button className="btn ghost sm" onClick={sair}>Sair</button>
        </div>
      </header>
      {erro && <div className="banner">{erro}</div>}
      <ProjetosPage onAbrir={onAbrir} onNovo={onNovo} onErro={setErro} abrindo={!!abrindo} />
      {abrindo && <div className="loading-ov"><div className="loading-box"><div className="spin" />{abrindo}</div></div>}
    </div>
  )

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand"><span className="mark">Y</span><span className="name">Prancheta</span><span className="tag">memorial de loteamento · Young</span></div>
        <div className="actions">
          <button className="btn" onClick={voltarProjetos} title="Voltar aos projetos (o atual fica salvo)">← Projetos</button>
          <label className="fields-inline" title="Define a redação do memorial deste projeto (azimute, rumo, direção cardeal…). É ESTE seletor que o Word usa — não o editor de Modelos.">Modelo do memorial
            <select value={modeloId} onChange={e => setModeloId(e.target.value)}>
              {modelos.map(m => <option key={m.id} value={m.id}>{m.nome}</option>)}
            </select>
          </label>
          <div className="fields-inline">Loteamento <span className="field-ro">{loteamento}</span></div>
          <button className="btn" onClick={() => setView('modelos')} title="Definir a redação do memorial por cidade/cartório">⚙ Modelos</button>
          <span className="tb-div" />
          {state && <>
            <button className="btn primary" onClick={onExport} disabled={exporting}>{exporting ? 'Gerando…' : '⬇ Word'}</button>
            <span className="saved-chip" title="Salvo na nuvem automaticamente">{salvo ? '✓ salvo na nuvem' : 'salvando…'}</span>
          </>}
          <button className="theme-btn" onClick={toggleTheme} title="Alternar tema claro/escuro">{theme === 'dark' ? '☀' : '☾'}</button>
        </div>
      </header>

      {state && (
        <nav className="subnav">
          <span className="snav-group">
            <span className="snav-label">Projeto</span>
            <button className={'tab' + (!modal ? ' active' : '')} onClick={() => setModal(null)}>Lotes</button>
            <button className={'tab' + (modal === 'gleba' ? ' active' : '')} onClick={() => setModal('gleba')}>Gleba</button>
            <button className={'tab' + (modal === 'vias' ? ' active' : '')} onClick={() => setModal('vias')}>Vias e áreas</button>
            <button className={'tab' + (modal === 'quadro' ? ' active' : '')} onClick={() => setModal('quadro')}>Quadro de áreas</button>
            <button className={'tab' + (modal === 'conferencia' ? ' active' : '')} onClick={() => setModal('conferencia')}>Conferência{nPend > 0 && <span className="tab-badge">{nPend}</span>}</button>
          </span>
          <span className="snav-group right">
            <span className="snav-label">Ferramentas</span>
            <button className="tab" onClick={() => setView('marcos')}>◉ Marcos &amp; exportar DXF</button>
          </span>
        </nav>
      )}

      {erro && <div className="banner">{erro}</div>}

      {!state ? (
        <main className="empty-state"><div className="detail-empty">Carregando projeto…</div></main>
      ) : (
        <main className="workspace">
          <aside className="panel">
            <div className="ptop">
              <div className="fileline"><span className="dot" /> {fileName}</div>
              <div className="extraline">
                {dxfExtraName
                  ? <><span className="dot ok" /> ruas: <b>{dxfExtraName}</b> <button className="linkbtn" onClick={onRemoverExtra} title="Remover o DXF complementar">remover</button></>
                  : <label className="linkbtn" title="Juntar um DXF com as ruas/áreas desenhadas num arquivo à parte">+ juntar DXF de ruas/áreas<input type="file" accept=".dxf" hidden onChange={onJuntarExtra} /></label>}
              </div>
              {dxfExtraName && (
                <div className="extraline" style={{ marginTop: 2 }}>
                  <span className="snav-label" style={{ marginRight: 4 }}>Posição:</span>
                  <button className={'linkbtn' + (!juntarAlinhar ? ' on' : '')} style={{ fontWeight: !juntarAlinhar ? 700 : 400 }} onClick={() => alternarAlinhar(false)} title="Mantém a planta extra no lugar original — os números não ficam por cima dos lotes">lado a lado</button>
                  <span style={{ opacity: .4, margin: '0 6px' }}>·</span>
                  <button className={'linkbtn' + (juntarAlinhar ? ' on' : '')} style={{ fontWeight: juntarAlinhar ? 700 : 400 }} onClick={() => alternarAlinhar(true)} title="Sobrepõe a planta extra em cima dos lotes (alinha pela gleba)">sobrepor</button>
                </div>
              )}
              <div className="kpis">
                <div className="kpi"><div className="v">{state.lots.length}</div><div className="l">Lotes</div></div>
                <div className="kpi"><div className="v">{quadro ? nb(quadro.lotes, 0) : '—'} <small>m²</small></div><div className="l">Área lotes</div></div>
                <div className="kpi"><div className="v">{quadro?.quadras ?? '—'}</div><div className="l">Quadras</div></div>
                <div className="kpi warn"><div className="v">{nPend}</div><div className="l">A definir</div></div>
              </div>
            </div>
            <div className="sec-title">Lotes <span className="count">{state.lots.length}</span></div>
            <div className="lot-list">
              {state.lots.map((l, i) => (
                <button key={i} className={'lot-row' + (i === sel ? ' active' : '')} onClick={() => setSel(i)}>
                  <span className="lid">Q{fmtQuadra(l.quadra)}·L{String(l.num).padStart(2, '0')}</span>
                  <span className="lsub">{l.verts.length} lados</span>
                  {(l.pend > 0 || l.issues.length > 0) && <span className="flag">▲</span>}
                  <span className="larea">{nb(l.area, 2)} <small>m²</small></span>
                </button>
              ))}
            </div>
          </aside>

          <section className="detail">
            {!lot ? (
              <div className="detail-empty">Selecione um lote na lista para ver o memorial.</div>
            ) : (
              <div className="detail-body">
                <Viewer model={state.model} lot={lot} />
                <div className="dhead">
                  <div className="lt">
                    LOTE {String(lot.num).padStart(2, '0')} · QUADRA{' '}
                    <input className="qedit" key={'q' + lot.quadraAuto + '|' + lot.quadra} defaultValue={fmtQuadra(lot.quadra)}
                      title="Nome da quadra conforme o projeto. Corrige a quadra inteira e vai pro Word."
                      onKeyDown={e => { if (e.key === 'Enter') e.target.blur() }}
                      onBlur={e => { if (e.target.value.trim() !== fmtQuadra(lot.quadra)) renomearQuadra(lot, e.target.value) }} />
                    {quadraRenames[lotKey(lot)] != null && <span className="autotag" title="Quadra corrigida à mão — some se apagar o campo">corrigida</span>}
                  </div>
                  <div className="chips">
                    <span className="chip">Área <b>{nb(lot.area, 2)} m²</b></span>
                    <span className="chip">Perímetro <b>{nb(lot.perim, 2)} m</b></span>
                    <span className="chip">{lot.verts.length} vértices</span>
                    {lot.pend > 0 ? <span className="chip warn">▲ {lot.pend} a definir</span> : <span className="chip ok">✓ completo</span>}
                    {lot.issues.map((iss, k) => <span key={k} className="chip warn">⚠ {iss}</span>)}
                  </div>
                </div>
                <div className="dsub">Lados — confrontação, azimute e distância</div>
                <div className="tblwrap">
                  <table>
                    <thead><tr><th>Trecho</th><th>Confrontação</th><th>Azimute</th><th>Sent.</th><th className="num">Dist.</th></tr></thead>
                    <tbody>
                      {lot.sides.map((s, k) => (
                        <tr key={k}>
                          <td className="v">{s.from}→{s.to}</td>
                          <td className={'cf ' + s.kind}>
                            {(s.kind === 'wd' || s.kind === 'rua' || s.kind === 'livre' || s.kind === 'perimetro') ? (
                              <span className="side-edit">
                                <select value={s.kind === 'rua' ? 'rua|' + s.val : (s.kind === 'livre' ? 'conf|' + s.val : '')} onChange={e => onSideSelect(s.sk, e.target.value)}>
                                  <option value="">{s.kind === 'perimetro' ? '— limite (definir vizinho) —' : '— a definir —'}</option>
                                  {(modelo.confrontacoes || []).length > 0 && <optgroup label="Confrontações do modelo">{modelo.confrontacoes.map(c => <option key={'c' + c} value={'conf|' + c}>{c}</option>)}</optgroup>}
                                  {(state.textosLivres || []).length > 0 && <optgroup label="Textos da planta">{state.textosLivres.map(c => <option key={'t' + c} value={'conf|' + c}>{c.length > 44 ? c.slice(0, 44) + '…' : c}</option>)}</optgroup>}
                                  <optgroup label="Ruas / avenidas">{state.streets.map(r => <option key={'r' + r} value={'rua|' + r}>{r}</option>)}</optgroup>
                                  <option value="lote|">confronta outro Lote…</option>
                                  <option value="outro|">outro (digitar)…</option>
                                </select>
                                {s.auto && <span className="autotag">auto</span>}
                              </span>
                            ) : s.conf}
                          </td>
                          <td>{toGMS(s.az)}</td>
                          <td>{quadAbbr(s.az)}</td>
                          <td className="num">{s.arc.arc ? '⌒ ' + nb(s.arc.desenv, 2) : nb(s.dist, 2)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <EditableMemo label={'Memorial descritivo · modelo: ' + modelo.nome} kid={'lote:' + lot.quadra + '-' + lot.num} auto={lotMemorial(lot, opts)} textos={textos} setTexto={setTexto} />
              </div>
            )}
          </section>
        </main>
      )}

      {modal === 'conferencia' && <Modal title="Conferência do desenho" wide onClose={() => setModal(null)}><ConferenciaPanel state={state} onGoLot={i => { setSel(i); setModal(null) }} /></Modal>}
      {modal === 'quadro' && <Modal title="Quadro de áreas do parcelamento" onClose={() => setModal(null)}><QuadroAreasPanel state={state} tipo={modelo.tipo} /></Modal>}
      {modal === 'gleba' && <Modal title="Memorial descritivo da gleba (perímetro)" wide onClose={() => setModal(null)}><GlebaPanel state={state} opts={opts} conf={glebaConf} setConf={setGlebaConf} textos={textos} setTexto={setTexto} /></Modal>}
      {modal === 'vias' && <Modal title="Sistema viário e áreas públicas" wide onClose={() => setModal(null)}><ViasAreasPanel state={state} opts={opts} textos={textos} setTexto={setTexto} /></Modal>}
    </div>
  )
}
