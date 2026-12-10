// Projetos na nuvem (Supabase): metadados + edições na tabela prancheta_projetos,
// o DXF (pesado) no Storage bucket prancheta-dxf, em {user_id}/{projeto_id}.dxf.
import { supabase } from './supabase.js'
const BUCKET = 'prancheta-dxf'
const projetos = () => supabase.schema('prancheta').from('projetos')

// ——— compactação do DXF (gzip nativo do navegador) ———
// O DXF é TEXTO e comprime ~10×, então subir/baixar fica muito mais rápido. Compatível com os arquivos
// ANTIGOS (não compactados): ao baixar, detecta o "cabeçalho" gzip (1F 8B); se não for, lê como texto puro.
async function gzipBlob(text) {
  if (typeof CompressionStream === 'undefined') return new Blob([text], { type: 'application/dxf' })
  try {
    const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))
    const buf = await new Response(stream).arrayBuffer()
    return new Blob([buf], { type: 'application/gzip' })
  } catch { return new Blob([text], { type: 'application/dxf' }) }  // fallback: sobe sem compactar
}
async function readMaybeGzip(blob) {
  if (!blob) return ''
  const head = new Uint8Array(await blob.slice(0, 2).arrayBuffer())
  if (head[0] === 0x1f && head[1] === 0x8b && typeof DecompressionStream !== 'undefined') {
    const stream = blob.stream().pipeThrough(new DecompressionStream('gzip'))
    return await new Response(stream).text()
  }
  return await blob.text()   // arquivo antigo (texto puro) — continua funcionando
}

export async function listarProjetos() {
  const { data, error } = await projetos()
    .select('id, nome, arquivo, criado_em, atualizado_em, dxf_path, criado_por')
    .order('atualizado_em', { ascending: false })
  if (error) throw error
  return data || []
}

// cria a linha (p/ obter o id), sobe o DXF e grava o caminho. Retorna o id.
export async function criarProjeto({ nome, dxfRaw, arquivo, dados }) {
  const { data: u } = await supabase.auth.getUser()
  const uid = u?.user?.id
  const { data, error } = await projetos()
    .insert({ nome: nome || arquivo || 'Projeto', arquivo, dados: dados || {}, criado_por: u?.user?.email || null })
    .select('id').single()
  if (error) throw error
  const id = data.id, path = `${uid}/${id}.dxf`
  const up = await supabase.storage.from(BUCKET).upload(path, await gzipBlob(dxfRaw), { upsert: true })
  if (up.error) throw up.error
  await projetos().update({ dxf_path: path }).eq('id', id)
  return id
}

export async function carregarProjeto(id) {
  const { data, error } = await projetos().select('*').eq('id', id).single()
  if (error) throw error
  let dxfRaw = ''
  if (data.dxf_path) {
    const dl = await supabase.storage.from(BUCKET).download(data.dxf_path)
    if (!dl.error && dl.data) {
      const head = new Uint8Array(await dl.data.slice(0, 2).arrayBuffer())
      const jaComprimido = head[0] === 0x1f && head[1] === 0x8b
      dxfRaw = await readMaybeGzip(dl.data)
      // migração silenciosa: se o arquivo era antigo (não compactado), recompacta em 2º plano p/ as próximas
      // aberturas serem rápidas. Fire-and-forget: não trava a tela e, se falhar, o arquivo antigo continua lá.
      if (!jaComprimido && dxfRaw && typeof CompressionStream !== 'undefined') {
        gzipBlob(dxfRaw).then(b => supabase.storage.from(BUCKET).upload(data.dxf_path, b, { upsert: true })).catch(() => {})
      }
    }
  }
  // DXF complementar (ruas/áreas desenhadas à parte), se houver — caminho guardado em dados.dxfExtraPath
  let dxfExtraRaw = ''
  const ep = data.dados && data.dados.dxfExtraPath
  if (ep) { const dl = await supabase.storage.from(BUCKET).download(ep); if (!dl.error && dl.data) dxfExtraRaw = await readMaybeGzip(dl.data) }
  return { ...data, dxfRaw, dxfExtraRaw }
}

// sobe um DXF COMPLEMENTAR (ruas/áreas) do projeto e devolve o caminho no Storage (p/ guardar em dados.dxfExtraPath)
export async function anexarDxfExtra(id, raw) {
  const { data: u } = await supabase.auth.getUser()
  const path = `${u?.user?.id}/${id}-extra.dxf`
  const up = await supabase.storage.from(BUCKET).upload(path, await gzipBlob(raw), { upsert: true })
  if (up.error) throw up.error
  return path
}
export async function removerDxfExtra(path) { if (path) await supabase.storage.from(BUCKET).remove([path]) }

// salva metadados/edições (a cada alteração). NÃO re-sobe o DXF (ele não muda depois de aberto).
export async function salvarProjeto(id, patch) {
  const { error } = await projetos().update(patch).eq('id', id)
  if (error) throw error
}

export async function renomearProjeto(id, nome) { return salvarProjeto(id, { nome }) }

export async function excluirProjeto(id, dxfPath) {
  if (dxfPath) await supabase.storage.from(BUCKET).remove([dxfPath])
  const { error } = await projetos().delete().eq('id', id)
  if (error) throw error
}
