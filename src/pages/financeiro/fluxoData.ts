import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchAllRows } from '../../lib/supabase'

/* ================================================================== *
 *  Fonte de dados compartilhada do Fluxo de Caixa (Supabase)
 *  Usada pelo módulo Fluxo de Caixa e pelo painel de Indicadores.
 * ================================================================== */

export interface Lancamento {
  tipo: 'ENTRADA' | 'SAÍDA'
  desc: string
  cat: string
  valor: number
  data: string // 'YYYY-MM-DD'
}

export const MESES = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez']

export const z12 = () => new Array(12).fill(0) as number[]
export const sum12 = (a: number[]) => a.reduce((s, v) => s + v, 0)

export function fmt0(v: number): string {
  // Sem centavos.
  if (Math.abs(v) < 0.5) return '0'
  return v.toLocaleString('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: 0 })
}
export function fmtCompacto(v: number): string {
  // Ex.: 1.234.567 -> "1,2 mi"; 12.345 -> "12,3 mil"
  const s = v < 0 ? '-' : ''
  const a = Math.abs(v)
  if (a >= 1_000_000) return `${s}${(a / 1_000_000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mi`
  if (a >= 1_000) return `${s}${(a / 1_000).toLocaleString('pt-BR', { maximumFractionDigits: 0 })} mil`
  return `${s}${a.toLocaleString('pt-BR', { maximumFractionDigits: 0 })}`
}

export function parseBRNumber(s: string | number): number {
  if (typeof s === 'number') return s
  let t = (s || '').toString().trim().replace(/\s|R\$/g, '')
  if (t === '') return 0
  t = t.replace(/\./g, '').replace(',', '.')
  const n = parseFloat(t)
  return isNaN(n) ? 0 : n
}
export function normTipo(t: unknown): string {
  const s = (t ?? '').toString().toUpperCase().trim()
  if (s.indexOf('ENT') === 0) return 'ENTRADA'
  if (s.indexOf('SA') === 0) return 'SAÍDA'
  return s
}
export function monthOf(dstr: string): number | null {
  const m = parseInt((dstr || '').slice(5, 7), 10)
  return m >= 1 && m <= 12 ? m - 1 : null
}

/* --------------------------- agregação --------------------------- */
export interface Pivot {
  ent: Record<string, number[]>
  sai: Record<string, number[]>
  entD: Record<string, Record<string, number[]>>
  saiD: Record<string, Record<string, number[]>>
  years: string[]
}
export function build(rows: Lancamento[]): Pivot {
  const ent: Record<string, number[]> = {}
  const sai: Record<string, number[]> = {}
  const entD: Record<string, Record<string, number[]>> = {}
  const saiD: Record<string, Record<string, number[]>> = {}
  const years: Record<string, 1> = {}
  for (const r of rows) {
    const tp = normTipo(r.tipo)
    const m = monthOf(r.data)
    if (m === null) continue
    const v = typeof r.valor === 'number' ? r.valor : parseBRNumber(r.valor)
    const y = (r.data || '').slice(0, 4)
    if (y) years[y] = 1
    const bag = tp === 'ENTRADA' ? ent : tp === 'SAÍDA' ? sai : null
    const bagD = tp === 'ENTRADA' ? entD : tp === 'SAÍDA' ? saiD : null
    if (!bag || !bagD) continue
    const cat = (r.cat || '(sem categoria)').trim()
    if (!bag[cat]) bag[cat] = z12()
    bag[cat][m] += v
    const d = (r.desc || '(sem descrição)').trim()
    if (!bagD[cat]) bagD[cat] = {}
    if (!bagD[cat][d]) bagD[cat][d] = z12()
    bagD[cat][d][m] += v
  }
  return { ent, sai, entD, saiD, years: Object.keys(years).sort() }
}
export function colSum(bag: Record<string, number[]>): number[] {
  const t = z12()
  for (const c of Object.keys(bag)) for (let i = 0; i < 12; i++) t[i] += bag[c][i]
  return t
}

/** Séries mensais consolidadas + saldo encadeado a partir do saldo inicial. */
export function computeSeries(rows: Lancamento[], saldoInicial: number) {
  const d = build(rows)
  const receb = colSum(d.ent)
  const pag = colSum(d.sai)
  const resultado = receb.map((r, i) => r - pag[i])
  const saldoAnt = z12()
  const saldo = z12()
  let prev = saldoInicial
  for (let m = 0; m < 12; m++) {
    saldoAnt[m] = prev
    saldo[m] = prev + receb[m] - pag[m]
    prev = saldo[m]
  }
  return { d, receb, pag, resultado, saldoAnt, saldo }
}

/** Soma anual por categoria, ordenada desc. */
export function totalPorCategoria(bag: Record<string, number[]>): { nome: string; valor: number }[] {
  return Object.keys(bag)
    .map((nome) => ({ nome, valor: sum12(bag[nome]) }))
    .filter((x) => x.valor > 0.5)
    .sort((a, b) => b.valor - a.valor)
}

/** Top N descrições (agregando entre categorias) por valor anual. */
export function topDescricoes(bagD: Record<string, Record<string, number[]>>, n: number): { nome: string; valor: number }[] {
  const acc: Record<string, number> = {}
  for (const cat of Object.keys(bagD)) {
    for (const desc of Object.keys(bagD[cat])) {
      acc[desc] = (acc[desc] || 0) + sum12(bagD[cat][desc])
    }
  }
  return Object.keys(acc)
    .map((nome) => ({ nome, valor: acc[nome] }))
    .filter((x) => x.valor > 0.5)
    .sort((a, b) => b.valor - a.valor)
    .slice(0, n)
}

/* --------------------------- leitura de planilha --------------------------- */
function excelDateToISO(v: unknown): string {
  if (v instanceof Date && !isNaN(v.getTime())) {
    return `${v.getFullYear()}-${`0${v.getMonth() + 1}`.slice(-2)}-${`0${v.getDate()}`.slice(-2)}`
  }
  if (typeof v === 'number') {
    const d = new Date(Math.round((v - 25569) * 86400 * 1000))
    return `${d.getUTCFullYear()}-${`0${d.getUTCMonth() + 1}`.slice(-2)}-${`0${d.getUTCDate()}`.slice(-2)}`
  }
  const s = (v ?? '').toString().trim()
  let m = s.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})$/) // dd/mm/yyyy
  if (m) {
    const y = m[3].length === 2 ? `20${m[3]}` : m[3]
    return `${y}-${`0${m[2]}`.slice(-2)}-${`0${m[1]}`.slice(-2)}`
  }
  m = s.match(/^(\d{4})[/\-.](\d{1,2})[/\-.](\d{1,2})/) // yyyy-mm-dd
  if (m) return `${m[1]}-${`0${m[2]}`.slice(-2)}-${`0${m[3]}`.slice(-2)}`
  return ''
}
const normHeader = (h: unknown) => (h ?? '').toString().toUpperCase().replace(/\s+/g, ' ').trim()

/** Lê uma planilha de Fluxo de Caixa (colunas TIPO, DESCRIÇÃO, CATEGORIA, VALOR, DATA)
 *  e devolve os lançamentos. Usado tanto pela base real quanto pela orçada. */
export async function parseFluxoXlsx(file: File): Promise<{ rows: Lancamento[]; ignoradas: number }> {
  const XLSX = await import('xlsx')
  const buf = await file.arrayBuffer()
  const wb = XLSX.read(new Uint8Array(buf), { type: 'array', cellDates: true })
  const ws = wb.Sheets[wb.SheetNames[0]]
  const aoa = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: true, defval: '' })
  if (!aoa.length) throw new Error('planilha vazia')

  let hi = -1
  let map: Record<string, number> = {}
  for (let i = 0; i < Math.min(aoa.length, 10); i++) {
    const hs = (aoa[i] as unknown[]).map(normHeader)
    const t = hs.indexOf('TIPO')
    let dsc = hs.indexOf('DESCRIÇÃO')
    if (dsc < 0) dsc = hs.indexOf('DESCRICAO')
    const c = hs.indexOf('CATEGORIA')
    const v = hs.indexOf('VALOR')
    const dt = hs.indexOf('DATA')
    if (t >= 0 && v >= 0 && dt >= 0) { hi = i; map = { tipo: t, desc: dsc, cat: c, valor: v, data: dt }; break }
  }
  if (hi < 0) throw new Error('não encontrei as colunas TIPO / VALOR / DATA. Confira o cabeçalho da planilha.')

  const rows: Lancamento[] = []
  let ignoradas = 0
  for (let r = hi + 1; r < aoa.length; r++) {
    const row = aoa[r] as unknown[]
    if (!row) continue
    const tipo = normTipo(row[map.tipo]) as 'ENTRADA' | 'SAÍDA'
    const data = excelDateToISO(row[map.data])
    const valorCell = row[map.valor]
    const valor = typeof valorCell === 'number' ? valorCell : parseBRNumber(valorCell as string)
    if ((tipo !== 'ENTRADA' && tipo !== 'SAÍDA') || !data) {
      if (row[map.tipo] || row[map.valor] || row[map.data]) ignoradas++
      continue
    }
    rows.push({
      tipo,
      desc: (map.desc >= 0 ? (row[map.desc] ?? '') : '').toString().trim(),
      cat: (map.cat >= 0 ? (row[map.cat] ?? '') : '').toString().trim(),
      valor,
      data,
    })
  }
  if (!rows.length) throw new Error('nenhum lançamento válido encontrado na planilha.')
  return { rows, ignoradas }
}

/* --------------------------- carga do Supabase --------------------------- */
/** Base ORÇADA (previsto) — mesma estrutura da base real, tabela fluxo_caixa_orcado.
 *  Usada no comparativo Real × Orçado. Só lida quando o módulo está habilitado. */
export async function loadFluxoOrcado(
  supabase: SupabaseClient,
): Promise<{ rows: Lancamento[]; error?: string }> {
  const lanc = await fetchAllRows((from, to) =>
    supabase.from('fluxo_caixa_orcado').select('tipo, descricao, categoria, valor, data').order('data').order('id').range(from, to),
  )
  if (lanc.error) return { rows: [], error: lanc.error.message }
  const rows: Lancamento[] = (lanc.data ?? []).map((r) => ({
    tipo: normTipo(r.tipo) as 'ENTRADA' | 'SAÍDA',
    desc: (r.descricao ?? '').toString(),
    cat: (r.categoria ?? '').toString(),
    valor: Number(r.valor) || 0,
    data: (r.data ?? '').toString().slice(0, 10),
  }))
  return { rows }
}

export async function loadFluxo(
  supabase: SupabaseClient,
): Promise<{ rows: Lancamento[]; saldoInicial: number; error?: string }> {
  const [lanc, cfg] = await Promise.all([
    fetchAllRows((from, to) =>
      supabase.from('fluxo_caixa').select('tipo, descricao, categoria, valor, data').order('data').order('id').range(from, to)),
    supabase.from('fluxo_caixa_config').select('valor').eq('chave', 'saldo_inicial').maybeSingle(),
  ])
  if (lanc.error) return { rows: [], saldoInicial: 0, error: lanc.error.message }
  const rows: Lancamento[] = (lanc.data ?? []).map((r) => ({
    tipo: normTipo(r.tipo) as 'ENTRADA' | 'SAÍDA',
    desc: (r.descricao ?? '').toString(),
    cat: (r.categoria ?? '').toString(),
    valor: Number(r.valor) || 0,
    data: (r.data ?? '').toString().slice(0, 10),
  }))
  const saldoInicial = cfg.data ? Number(cfg.data.valor) || 0 : 0
  return { rows, saldoInicial }
}
