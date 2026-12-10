import { useState, useEffect, useMemo } from 'react'
import { nb } from '../engine/extenso.js'
import { detectQuadraMarcos, detectPlantas, numeraMarcosDe, regionHas, fmtQuadra } from '../engine/loteamento.js'
import { exportMarcosDxf, exportPlantaMarcosDxf } from '../export/dxf.js'
import Viewer from './Viewer.jsx'

const cen = verts => { let x = 0, y = 0; for (const v of verts) { x += v[0]; y += v[1] } return [x / verts.length, y / verts.length] }

export default function MarcosPage({ state, numeracao, setNumeracao, loteamento = 'loteamento', dxfRaw = '', onClose }) {
  const [erro, setErro] = useState('')

  // ——— detecta as plantas (cópias) no MESMO DXF ———
  const plantas = useMemo(() => (state ? detectPlantas(state.sources) : []), [state])
  const duas = plantas.length >= 2
  const plLabel = p => `Planta ${p.id + 1}` + (plantas.length === 2 ? (p.id === 0 ? ' (esquerda)' : ' (direita)') : '')

  // =====================================================================================
  // MODO "2 PLANTAS": pontos dos LOTES numa planta, pontos das QUADRAS/RUAS na outra — tudo junto
  // =====================================================================================
  const [plLotes, setPlLotes] = useState(0)
  const [plQuad, setPlQuad] = useState(1)
  useEffect(() => {
    if (!duas || !state) return
    const lotsIn = pl => (state.lots || []).filter(l => { const c = cen(l.verts); return regionHas(pl.bbox, c[0], c[1]) }).length
    const porLote = [...plantas].sort((a, b) => lotsIn(b) - lotsIn(a))
    const lp = porLote[0]?.id ?? 0
    const qp = (plantas.find(p => p.id !== lp)?.id) ?? (lp === 0 ? 1 : 0)
    setPlLotes(lp); setPlQuad(qp)
  }, [duas, plantas, state]) // eslint-disable-line react-hooks/exhaustive-deps

  const boxOf = id => plantas.find(p => p.id === id)?.bbox || null
  const duasRes = useMemo(() => {
    if (!duas || !state) return null
    const lot = numeraMarcosDe(state.lots, boxOf(plLotes)).marcos.map(m => ({ ...m, layer: 'MARCOS-LOTE', tipo: 'lote' }))
    const quad = detectQuadraMarcos(state.model, state.sources, { region: boxOf(plQuad) }).marcos.map(m => ({ ...m, layer: 'MARCOS-QUADRA', tipo: 'quadra' }))
    return { lot, quad, all: [...lot, ...quad] }
  }, [duas, state, plLotes, plQuad]) // eslint-disable-line react-hooks/exhaustive-deps

  function exportarDuas() {
    setErro('')
    try {
      const st = { ...state, lots: [], areaObjs: [], marcos: duasRes.all }
      const nome = loteamento + ' - marcos (2 plantas)'
      const opts = { marcos: true, rotulo: false, azimute: false, cota: false }
      if (dxfRaw) exportPlantaMarcosDxf(dxfRaw, st, nome, opts)
      else exportMarcosDxf(st, nome, opts)
    } catch (e) { setErro('Falha ao exportar: ' + e.message); console.error(e) }
  }
  function exportarDuasCSV() {
    const head = ['Tipo', 'Marco', 'Norte (Y)', 'Este (X)']
    const linhas = [head, ...duasRes.all.map(m => [m.tipo === 'lote' ? 'Lote' : 'Quadra/Rua', m.n, nb(m.y, 3), nb(m.x, 3)])]
    const csv = '﻿' + linhas.map(l => l.join(';')).join('\r\n')
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob)
    a.download = 'marcos-2-plantas.csv'; a.click(); URL.revokeObjectURL(a.href)
  }

  // =====================================================================================
  // MODO 1 PLANTA (arquivo com uma cópia só): LOTES ou QUADRAS, como antes
  // =====================================================================================
  const gerado = numeracao === 'gerar' && state?.marcos
  const marcos = state?.marcos || []
  const [inc, setInc] = useState({ marcos: true, rotulo: false, azimute: false, cota: false })
  const nadaSelecionado = !inc.marcos && !inc.rotulo && !inc.azimute && !inc.cota
  const [alvo, setAlvo] = useState('lotes')          // 'lotes' | 'quadras'
  const [porQuadra, setPorQuadra] = useState(false)  // false = contínua 1..N; true = reinicia por quadra
  const qres = useMemo(
    () => (!duas && alvo === 'quadras' && state) ? detectQuadraMarcos(state.model, state.sources, { porQuadra }) : null,
    [duas, alvo, porQuadra, state]
  )
  const qMarcos = qres?.marcos || []

  function toggle(key) {
    const next = { ...inc, [key]: !inc[key] }
    setInc(next)
    if (key === 'marcos' && next.marcos && alvo === 'lotes' && numeracao !== 'gerar') setNumeracao('gerar')
  }
  useEffect(() => {
    if (!duas && inc.marcos && state && alvo === 'lotes' && numeracao !== 'gerar') setNumeracao('gerar')
  }, [inc.marcos, state, alvo, duas]) // eslint-disable-line react-hooks/exhaustive-deps

  function exportarDXF() {
    setErro('')
    const opts = { marcos: inc.marcos, rotulo: inc.rotulo, azimute: inc.azimute, cota: inc.cota }
    try {
      if (alvo === 'quadras') {
        const qstate = {
          ...state, lots: [],
          areaObjs: (qres?.quadras || []).map(q => ({ name: q.nome ? ('QUADRA ' + fmtQuadra(q.nome)) : 'QUADRA', verts: q.verts, bulges: q.bulges })),
          marcos: qMarcos,
        }
        const nome = loteamento + ' - quadras'
        if (dxfRaw) exportPlantaMarcosDxf(dxfRaw, qstate, nome, opts)
        else exportMarcosDxf(qstate, nome, opts)
      } else {
        if (dxfRaw) exportPlantaMarcosDxf(dxfRaw, state, loteamento, opts)
        else exportMarcosDxf(state, loteamento, opts)
      }
    } catch (e) { setErro('Falha ao exportar: ' + e.message); console.error(e) }
  }
  function exportarCSV() {
    const lista = alvo === 'quadras' ? qMarcos : marcos
    const comQ = alvo === 'quadras' && porQuadra
    const head = comQ ? ['Marco', 'Quadra', 'Norte (Y)', 'Este (X)'] : ['Marco', 'Norte (Y)', 'Este (X)']
    const linhas = [head, ...lista.map(m => comQ ? [m.n, m.quadra || '', nb(m.y, 3), nb(m.x, 3)] : [m.n, nb(m.y, 3), nb(m.x, 3)])]
    const csv = '﻿' + linhas.map(l => l.join(';')).join('\r\n')
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob)
    a.download = (alvo === 'quadras' ? 'marcos-quadras.csv' : 'marcos.csv'); a.click(); URL.revokeObjectURL(a.href)
  }

  const prontoQuadras = alvo === 'quadras' && (qres?.quadras?.length || 0) > 0
  const podeExportar = alvo === 'quadras' ? (prontoQuadras && !nadaSelecionado) : (!nadaSelecionado)
  const podeCSV = alvo === 'quadras' ? prontoQuadras : gerado

  return (
    <div className="marcos-page">
      <aside className="mp-side">
        <div className="sec-title">Marcos &amp; exportação do DXF</div>
        {!state ? (
          <p className="mp-hint">Abra um DXF primeiro (no memorial) para numerar os marcos e exportar.</p>
        ) : duas ? (
          // ============ MODO 2 PLANTAS ============
          <>
            <div className="mp-block">
              <div className="mp-flabel">Duas plantas no mesmo arquivo</div>
              <p className="mp-hint">Achei <b>{plantas.length} plantas</b> neste DXF. Escolha em qual vão os pontos dos <b>lotes</b> e em qual vão os das <b>quadras/ruas</b> — assim os números não ficam um por cima do outro.</p>

              <div className="mp-flabel" style={{ marginTop: 10 }}>Pontos dos LOTES na:</div>
              <div className="mp-modes">
                {plantas.map(p => (
                  <button key={p.id} className={'btn sm' + (plLotes === p.id ? ' primary' : '')} onClick={() => setPlLotes(p.id)}>{plLabel(p)}</button>
                ))}
              </div>

              <div className="mp-flabel" style={{ marginTop: 10 }}>Pontos das QUADRAS/RUAS na:</div>
              <div className="mp-modes">
                {plantas.map(p => (
                  <button key={p.id} className={'btn sm' + (plQuad === p.id ? ' primary' : '')} onClick={() => setPlQuad(p.id)}>{plLabel(p)}</button>
                ))}
              </div>

              {plLotes === plQuad && <p className="mp-hint2" style={{ color: 'var(--danger)' }}>Escolha plantas <b>diferentes</b> — senão os pontos ficam um sobre o outro (que é o que queremos evitar).</p>}

              {duasRes && (
                <div className="mp-kpis" style={{ marginTop: 10 }}>
                  <div className="kpi"><div className="v">{duasRes.lot.length}</div><div className="l">Marcos de lote</div></div>
                  <div className="kpi"><div className="v">{duasRes.quad.length}</div><div className="l">Marcos quadra/rua</div></div>
                </div>
              )}
            </div>

            <div className="mp-block">
              <div className="mp-flabel">Baixar</div>
              <button className="btn sm primary mp-exp" disabled={!duasRes || plLotes === plQuad} onClick={exportarDuas}>⬇ Exportar DXF (as 2 plantas numeradas)</button>
              <button className="btn sm" onClick={exportarDuasCSV} disabled={!duasRes}>⬇ Coordenadas (CSV)</button>
              {erro && <p className="mp-hint2" style={{ color: 'var(--danger)' }}>{erro}</p>}
              <p className="mp-hint2">Só <b>adiciona</b> os pontos na sua planta original — não desloca nem mexe no que já está desenhado. Lotes na camada <b>MARCOS-LOTE</b>, quadras/ruas na <b>MARCOS-QUADRA</b>.</p>
            </div>
          </>
        ) : (
          // ============ MODO 1 PLANTA ============
          <>
            <div className="mp-block">
              <div className="mp-flabel">O que numerar</div>
              <div className="mp-modes">
                <button className={'btn sm' + (alvo === 'lotes' ? ' primary' : '')} onClick={() => setAlvo('lotes')}>Lotes</button>
                <button className={'btn sm' + (alvo === 'quadras' ? ' primary' : '')} onClick={() => setAlvo('quadras')}>Quadras</button>
              </div>
              <p className="mp-hint">Os pontos das <b>quadras</b> são uma numeração <b>própria</b>, separada da dos lotes. “Quadras” lê os contornos de quadra fechados do desenho (não precisa de lote).</p>
            </div>

            {alvo === 'lotes' ? (
              <div className="mp-block">
                <div className="mp-flabel">Numeração dos marcos</div>
                <div className="mp-modes">
                  <button className={'btn sm' + (numeracao === 'gerar' ? ' primary' : '')} onClick={() => setNumeracao('gerar')}>Gerar 1…N</button>
                  <button className={'btn sm' + (numeracao === 'dxf' ? ' primary' : '')} onClick={() => setNumeracao('dxf')}>Usar os do desenho</button>
                </div>
                <p className="mp-hint">“Gerar 1…N” numera os pontos de forma contínua, lote a lote no sentido horário a partir da frente; cantos compartilhados recebem o <b>mesmo número</b>.</p>
                {gerado && (
                  <div className="mp-kpis">
                    <div className="kpi"><div className="v">{marcos.length}</div><div className="l">Marcos</div></div>
                    <div className="kpi"><div className="v">{marcos.filter(m => m.uso >= 2).length}</div><div className="l">Compartilhados</div></div>
                  </div>
                )}
              </div>
            ) : (
              <div className="mp-block">
                <div className="mp-flabel">Numeração das quadras</div>
                <div className="mp-modes">
                  <button className={'btn sm' + (!porQuadra ? ' primary' : '')} onClick={() => setPorQuadra(false)}>Contínua 1…N</button>
                  <button className={'btn sm' + (porQuadra ? ' primary' : '')} onClick={() => setPorQuadra(true)}>Reinicia por quadra</button>
                </div>
                <p className="mp-hint">“Contínua” numera 1…N as esquinas de <b>todas</b> as quadras (canto compartilhado = mesmo nº). “Reinicia por quadra” começa do 1 em cada quadra.</p>
                {prontoQuadras ? (
                  <div className="mp-kpis">
                    <div className="kpi"><div className="v">{qres.quadras.length}</div><div className="l">Quadras</div></div>
                    <div className="kpi"><div className="v">{qMarcos.length}</div><div className="l">Marcos</div></div>
                  </div>
                ) : (
                  <p className="mp-hint2" style={{ color: 'var(--danger)' }}>Nenhuma quadra fechada encontrada no desenho. Cada quadra precisa ser uma polilinha fechada (camada de quadra), com o texto “QUADRA X” dentro.</p>
                )}
              </div>
            )}

            <div className="mp-block">
              <div className="mp-flabel">Exportar DXF — o que incluir</div>
              <label className={'mp-chk' + (inc.marcos ? ' on' : '')}>
                <input type="checkbox" checked={inc.marcos} onChange={() => toggle('marcos')} />
                <span>Marcos <small>pontos numerados (camada MARCOS)</small></span>
              </label>
              <label className={'mp-chk' + (inc.rotulo ? ' on' : '')}>
                <input type="checkbox" checked={inc.rotulo} onChange={() => toggle('rotulo')} />
                <span>{alvo === 'quadras' ? 'Nome + área da quadra' : 'Nº + área do lote'} <small>no centro — marque só se a planta <b>não</b> tiver (senão duplica)</small></span>
              </label>
              <label className={'mp-chk' + (inc.azimute ? ' on' : '')}>
                <input type="checkbox" checked={inc.azimute} onChange={() => toggle('azimute')} />
                <span>Azimute <small>de cada lado (camada AZIMUTE)</small></span>
              </label>
              <label className={'mp-chk' + (inc.cota ? ' on' : '')}>
                <input type="checkbox" checked={inc.cota} onChange={() => toggle('cota')} />
                <span>Cota <small>distâncias; em arco, raio + desenvolvimento (camada COTA)</small></span>
              </label>
              <button className="btn sm primary mp-exp" disabled={!podeExportar} onClick={exportarDXF}>⬇ Exportar DXF{alvo === 'quadras' ? ' (quadras)' : ''}</button>
              {erro && <p className="mp-hint2" style={{ color: 'var(--danger)' }}>{erro}</p>}
              <button className="btn sm" onClick={exportarCSV} disabled={!podeCSV}>⬇ Coordenadas dos marcos (CSV)</button>
              <p className="mp-hint2">{dxfRaw ? 'Injetado na sua planta original (preserva blocos, hachuras e cotas).' : 'DXF novo com os lotes.'} Cada item vai em sua própria camada — liga/desliga no AutoCAD.</p>
            </div>
          </>
        )}
        <button className="btn ghost sm back" onClick={onClose}>← Voltar ao memorial</button>
      </aside>

      <div className="mp-main">
        {!state ? <div className="detail-empty">Nenhum desenho aberto.</div>
          : duas ? (
            <>
              <Viewer model={state.model} marcos={duasRes?.all || []} />
              <div className="mp-tblwrap">
                <table>
                  <thead><tr><th>Tipo</th><th>Marco</th><th className="num">Norte (Y)</th><th className="num">Este (X)</th></tr></thead>
                  <tbody>
                    {(duasRes?.all || []).map((m, i) => (
                      <tr key={i}><td>{m.tipo === 'lote' ? 'Lote' : 'Quadra/Rua'}</td><td className="v">{m.n}</td><td className="num">{nb(m.y, 3)}</td><td className="num">{nb(m.x, 3)}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )
            : alvo === 'quadras' ? (
              !prontoQuadras ? <div className="detail-empty">Nenhuma <b>quadra fechada</b> encontrada. As quadras precisam ser polilinha fechada com o texto “QUADRA X” dentro.</div>
                : <>
                  <Viewer model={state.model} marcos={qMarcos} />
                  <div className="mp-tblwrap">
                    <table>
                      <thead><tr><th>Marco</th>{porQuadra && <th>Quadra</th>}<th className="num">Norte (Y)</th><th className="num">Este (X)</th>{!porQuadra && <th className="num">Quadras</th>}</tr></thead>
                      <tbody>
                        {qMarcos.map((m, i) => (
                          <tr key={i}><td className="v">{m.n}</td>{porQuadra && <td>{m.quadra ? fmtQuadra(m.quadra) : '—'}</td>}<td className="num">{nb(m.y, 3)}</td><td className="num">{nb(m.x, 3)}</td>{!porQuadra && <td className="num">{m.uso}</td>}</tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
            )
              : !gerado ? <div className="detail-empty">Clique em <b>“Gerar 1…N”</b> para numerar e visualizar os marcos do desenho.<br />Azimute e cota podem ser exportados mesmo sem gerar os pontos.</div>
                : <>
                  <Viewer model={state.model} marcos={marcos} />
                  <div className="mp-tblwrap">
                    <table>
                      <thead><tr><th>Marco</th><th className="num">Norte (Y)</th><th className="num">Este (X)</th><th className="num">Lotes</th></tr></thead>
                      <tbody>
                        {marcos.map(m => (
                          <tr key={m.n}><td className="v">{m.n}</td><td className="num">{nb(m.y, 3)}</td><td className="num">{nb(m.x, 3)}</td><td className="num">{m.uso}</td></tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>}
      </div>
    </div>
  )
}
