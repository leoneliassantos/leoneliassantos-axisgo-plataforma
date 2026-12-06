import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { supabase, fetchAllRows } from '../../lib/supabase'
import { useAuth } from '../../auth/AuthContext'
import { GuiaUpload } from '../../components/GuiaUpload'
import { GUIA_FATURAMENTO_OMIE } from '../../components/guiasUpload'
import { FiltrosToggle } from '../../components/FiltrosToggle'
import { resolveColor } from '../../lib/chartPalette'

/* ==================================================================== *
 *  FATURAMENTO por Produto — Kanudos (fonte Omie)
 *  Base única (relatório "Faturamento por Produto", Autorizado). Cada upload
 *  substitui toda a base. Tabela no Supabase da Kanudos: fin_faturamento.
 *  Receita Bruta = Total da Nota Fiscal; Receita Líquida = Bruta − (ICMS +
 *  PIS + COFINS + IPI + ICMS ST). A base NÃO tem quantidade → ranking por R$.
 *  Módulo optIn (VITE_MODULES_EXTRA="faturamento-omie"), isolado dos demais.
 * ==================================================================== */

const MESES = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez']
const COR_BRUTA = resolveColor('VITE_CHART_POSITIVO', 'rgb(var(--brand))')
const COR_LIQ = '#15803d'
const COR_IMP = '#b91c1c'
// Classes da curva ABC
const COR_A = '#1d4ed8', COR_B = '#e7a13a', COR_C = '#cbd5e1'
const corClasse = (c: 'A' | 'B' | 'C') => (c === 'A' ? COR_A : c === 'B' ? COR_B : COR_C)

/* ------------------------------- utils ------------------------------- */
const pad2 = (n: number) => `${n < 10 ? '0' : ''}${n}`
function fmt2(v: number): string { return v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) }
function fmt0(v: number): string { return Math.round(v).toLocaleString('pt-BR', { maximumFractionDigits: 0 }) }
function reais(v: number): string { return `R$ ${fmt2(v)}` }
// percentual com 1 casa SEMPRE (ex.: "6,1%")
function pctFixo(v: number): string { return `${(v * 100).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%` }
function fmtCompacto(v: number): string {
  const s = v < 0 ? '-' : ''
  const a = Math.abs(v)
  if (a >= 1_000_000) return `${s}R$ ${(a / 1_000_000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mi`
  if (a >= 1_000) return `${s}R$ ${(a / 1_000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mil`
  return `${s}R$ ${a.toLocaleString('pt-BR', { maximumFractionDigits: 0 })}`
}
function parseBR(s: string | number): number {
  if (typeof s === 'number') return s
  let t = (s || '').toString().trim().replace(/\s|R\$/g, '')
  if (t === '') return 0
  t = t.replace(/\./g, '').replace(',', '.')
  const n = parseFloat(t)
  return isNaN(n) ? 0 : n
}
function toISO(v: unknown): string {
  if (v instanceof Date && !isNaN(v.getTime())) return `${v.getFullYear()}-${pad2(v.getMonth() + 1)}-${pad2(v.getDate())}`
  if (typeof v === 'number' && v > 0) {
    const d = new Date(Math.round((v - 25569) * 86400 * 1000))
    return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`
  }
  const s = (v ?? '').toString().trim()
  let m = s.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})$/)
  if (m) { const y = m[3].length === 2 ? `20${m[3]}` : m[3]; return `${y}-${pad2(+m[2])}-${pad2(+m[1])}` }
  m = s.match(/^(\d{4})[/\-.](\d{1,2})[/\-.](\d{1,2})/)
  if (m) return `${m[1]}-${pad2(+m[2])}-${pad2(+m[3])}`
  return ''
}
const normHeader = (h: unknown) => (h ?? '').toString().toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim()
function anoVigente(): number { return new Date().getFullYear() }

/* ---------------- parser do "Faturamento por Produto" (Omie) ---------------- *
 * Pivô: a Descrição do Produto (col A) só aparece na 1ª linha de cada grupo e
 * fica em branco abaixo → forward-fill. Título/filtros nas primeiras linhas;
 * cabeçalho localizado dinamicamente (linha com "Descrição do Produto" +
 * "Total da Nota"). Linha "Total geral" (col A, sem data) é pulada. Mapeamento
 * por NOME de header; cuidado com ICMS vs ICMS ST / FCP / Desonerado. */
interface FatRow {
  produtoCodigo: string
  produtoNome: string
  dataEmissao: string   // 'YYYY-MM-DD' | ''
  totalMercadoria: number
  desconto: number
  icmsSt: number
  frete: number
  seguro: number
  outras: number
  ipi: number
  totalNf: number
  impFed: number
  impEst: number
  impMun: number
  icms: number
  pis: number
  cofins: number
  fcp: number
  fcpSt: number
  icmsDeson: number
}

async function parseFaturamentoFile(file: File): Promise<FatRow[]> {
  const XLSX = await import('xlsx')
  const buf = await file.arrayBuffer()
  const wb = XLSX.read(new Uint8Array(buf), { type: 'array', raw: true })
  const out: FatRow[] = []

  for (const sheetName of wb.SheetNames) {
    const ws = wb.Sheets[sheetName]
    const aoa = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: true, defval: '' })
    if (!aoa.length) continue

    let hi = -1
    let hs: string[] = []
    for (let i = 0; i < Math.min(aoa.length, 12); i++) {
      const c = (aoa[i] as unknown[]).map(normHeader)
      if (c.some((h) => h.includes('DESCRICAO DO PRODUTO')) && c.some((h) => h.includes('TOTAL DA NOTA'))) { hi = i; hs = c; break }
    }
    if (hi < 0) continue

    const exact = (name: string) => hs.findIndex((h) => h === name)
    const incl = (t: string) => hs.findIndex((h) => h.includes(t))
    const col = {
      produto: incl('DESCRICAO DO PRODUTO'),
      data: incl('DATA DE EMISSAO'),
      merc: incl('TOTAL DE MERCADORIA'),
      desconto: incl('DESCONTO'),
      icmsSt: exact('VALOR DO ICMS ST'),
      frete: incl('FRETE'),
      seguro: incl('SEGURO'),
      outras: incl('OUTRAS DESPESAS'),
      ipi: exact('VALOR DO IPI'),
      nf: incl('TOTAL DA NOTA'),
      impFed: incl('IMPOSTOS FEDERAIS'),
      impEst: incl('IMPOSTOS ESTADUAIS'),
      impMun: incl('IMPOSTOS MUNICIPAIS'),
      icms: exact('VALOR DO ICMS'),           // EXATO — não casa ICMS ST / FCP / Desonerado
      pis: exact('VALOR DO PIS'),
      cofins: exact('VALOR DO COFINS'),
      fcp: exact('VALOR DO FCP DO ICMS'),
      fcpSt: exact('VALOR DO FCP DO ICMS ST'),
      icmsDeson: hs.findIndex((h) => h.includes('DESONERADO')),
    }

    const num = (row: unknown[], i: number) => { if (i < 0) return 0; const c = row[i]; return typeof c === 'number' ? c : parseBR((c ?? '') as string) }
    let lastProduto = ''
    for (let r = hi + 1; r < aoa.length; r++) {
      const row = aoa[r] as unknown[]
      if (!row) continue
      const aRaw = (row[col.produto] ?? '').toString().trim()
      if (aRaw.toUpperCase().startsWith('TOTAL GERAL')) continue   // linha de total
      if (aRaw) lastProduto = aRaw                                  // forward-fill do produto
      const dataEmissao = toISO(row[col.data])
      if (!dataEmissao) continue                                    // linhas sem data (inclui subtotais) saem
      const [codigo, ...resto] = lastProduto.split(' - ')
      out.push({
        produtoCodigo: (codigo ?? '').trim(),
        produtoNome: resto.length ? resto.join(' - ').trim() : lastProduto.trim(),
        dataEmissao,
        totalMercadoria: num(row, col.merc),
        desconto: num(row, col.desconto),
        icmsSt: num(row, col.icmsSt),
        frete: num(row, col.frete),
        seguro: num(row, col.seguro),
        outras: num(row, col.outras),
        ipi: num(row, col.ipi),
        totalNf: num(row, col.nf),
        impFed: num(row, col.impFed),
        impEst: num(row, col.impEst),
        impMun: num(row, col.impMun),
        icms: num(row, col.icms),
        pis: num(row, col.pis),
        cofins: num(row, col.cofins),
        fcp: num(row, col.fcp),
        fcpSt: num(row, col.fcpSt),
        icmsDeson: num(row, col.icmsDeson),
      })
    }
  }
  if (!out.length) throw new Error('nenhuma linha válida encontrada. Confira se é o Excel do Omie "Faturamento por Produto" (colunas Descrição do Produto, Data de Emissão e Total da Nota Fiscal).')
  return out
}

function payloadDe(r: FatRow) {
  return {
    produto_codigo: r.produtoCodigo, produto_nome: r.produtoNome, data_emissao: r.dataEmissao || null,
    total_mercadoria: r.totalMercadoria, desconto: r.desconto, icms_st: r.icmsSt, frete: r.frete, seguro: r.seguro,
    outras: r.outras, ipi: r.ipi, total_nf: r.totalNf, imp_fed: r.impFed, imp_est: r.impEst, imp_mun: r.impMun,
    icms: r.icms, pis: r.pis, cofins: r.cofins, fcp: r.fcp, fcp_st: r.fcpSt, icms_deson: r.icmsDeson,
  }
}
const deducoesDe = (r: FatRow) => r.icms + r.pis + r.cofins + r.ipi + r.icmsSt

/* ============================ componentes base ============================ */
// Card compacto (faixa de KPIs tem que caber na viewport junto com o resto).
function Kpi({ lbl, valor, foot, tip, cor }: { lbl: string; valor: string; foot?: string; tip: string; cor?: string }) {
  return (
    <div className="rounded-lg border border-line bg-surface px-2.5 py-2 shadow-card">
      <div className="flex items-center gap-0.5"><span className="truncate text-[9.5px] font-semibold uppercase tracking-wide text-muted" title={lbl}>{lbl}</span><Info tip={tip} /></div>
      <div className="mt-0.5 text-[15px] font-bold leading-tight tabular-nums" style={{ color: cor ?? '#1b1815' }}>{valor}</div>
      {foot && <div className="text-[10px] leading-tight text-muted">{foot}</div>}
    </div>
  )
}
function Info({ tip }: { tip: string }) {
  return <span title={tip} className="ml-0.5 inline-grid h-3.5 w-3.5 cursor-help place-items-center rounded-full border border-ink/30 align-middle text-[9px] font-bold text-muted">i</span>
}
function Alerta({ tipo, texto, onClose }: { tipo: 'erro' | 'ok'; texto: string; onClose: () => void }) {
  const ok = tipo === 'ok'
  return (
    <div className="flex items-start gap-2 rounded-lg border px-3 py-2 text-[13px]" style={{ background: ok ? '#ecfdf5' : '#fef2f2', borderColor: ok ? '#a7f3d0' : '#fecaca', color: ok ? '#065f46' : '#991b1b' }}>
      <span className="flex-1">{texto}</span>
      <button onClick={onClose} className="font-bold opacity-60 hover:opacity-100">×</button>
    </div>
  )
}
function DateIn({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return <input type="date" value={value} onChange={(e) => onChange(e.target.value)} className="rounded-md border border-line bg-white px-2 py-1 text-[12px] font-semibold text-ink outline-none focus:border-ink/40" />
}

function useMedido() {
  const ref = useRef<HTMLDivElement>(null)
  const [dim, setDim] = useState({ w: 600, h: 220 })
  useLayoutEffect(() => {
    const el = ref.current; if (!el) return
    const u = () => setDim({ w: Math.max(240, el.clientWidth), h: Math.max(120, el.clientHeight) })
    u()
    const raf = requestAnimationFrame(u)
    const ro = new ResizeObserver(u); ro.observe(el)
    return () => { cancelAnimationFrame(raf); ro.disconnect() }
  }, [])
  return { ref, dim }
}

/* ================================ TELA ================================ */
function FaturamentoView() {
  const { user, mode } = useAuth()
  const isAdmin = user?.role === 'admin'

  const [rows, setRows] = useState<FatRow[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [erro, setErro] = useState<string | null>(null)
  const [aviso, setAviso] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const [de, setDe] = useState('')
  const [ate, setAte] = useState('')
  const [filtrosAbertos, setFiltrosAbertos] = useState(true)

  useEffect(() => {
    const ano = anoVigente()
    setDe((prev) => prev || `${ano}-01-01`)
    setAte((prev) => prev || `${ano}-12-31`)
  }, [])

  const carregar = useCallback(async () => {
    setLoading(true); setErro(null)
    if (mode !== 'supabase' || !supabase) { setLoading(false); return }
    type L = {
      produto_codigo: string | null; produto_nome: string | null; data_emissao: string | null
      total_mercadoria: number | string | null; desconto: number | string | null; icms_st: number | string | null
      frete: number | string | null; seguro: number | string | null; outras: number | string | null
      ipi: number | string | null; total_nf: number | string | null; imp_fed: number | string | null
      imp_est: number | string | null; imp_mun: number | string | null; icms: number | string | null
      pis: number | string | null; cofins: number | string | null; fcp: number | string | null
      fcp_st: number | string | null; icms_deson: number | string | null
    }
    const COLS = 'produto_codigo, produto_nome, data_emissao, total_mercadoria, desconto, icms_st, frete, seguro, outras, ipi, total_nf, imp_fed, imp_est, imp_mun, icms, pis, cofins, fcp, fcp_st, icms_deson'
    const res = await fetchAllRows<L>((from, to) =>
      supabase!.from('fin_faturamento').select(COLS).order('data_emissao', { nullsFirst: false }).order('id').range(from, to))
    if (res.error) {
      // Defensivo: tabela ainda não criada → trata como base vazia (não quebra a tela).
      setRows([]); setLoading(false); return
    }
    const n = (v: number | string | null) => Number(v) || 0
    setRows(res.data.map((r) => ({
      produtoCodigo: (r.produto_codigo ?? '').toString().trim(),
      produtoNome: (r.produto_nome ?? '').toString().trim(),
      dataEmissao: (r.data_emissao ?? '').toString().slice(0, 10),
      totalMercadoria: n(r.total_mercadoria), desconto: n(r.desconto), icmsSt: n(r.icms_st), frete: n(r.frete),
      seguro: n(r.seguro), outras: n(r.outras), ipi: n(r.ipi), totalNf: n(r.total_nf),
      impFed: n(r.imp_fed), impEst: n(r.imp_est), impMun: n(r.imp_mun), icms: n(r.icms), pis: n(r.pis),
      cofins: n(r.cofins), fcp: n(r.fcp), fcpSt: n(r.fcp_st), icmsDeson: n(r.icms_deson),
    })))
    setLoading(false)
  }, [mode])

  useEffect(() => { carregar() }, [carregar])

  const periodoOk = useCallback((d: string) => {
    if (!d) return false
    if (de && d < de) return false
    if (ate && d > ate) return false
    return true
  }, [de, ate])

  const filtradas = useMemo(() => rows.filter((r) => periodoOk(r.dataEmissao)), [rows, periodoOk])

  const tot = useMemo(() => {
    let bruta = 0, merc = 0, icms = 0, pis = 0, cofins = 0, ipi = 0, icmsSt = 0, desconto = 0
    for (const r of filtradas) {
      bruta += r.totalNf; merc += r.totalMercadoria; desconto += r.desconto
      icms += r.icms; pis += r.pis; cofins += r.cofins; ipi += r.ipi; icmsSt += r.icmsSt
    }
    const deducoes = icms + pis + cofins + ipi + icmsSt
    const produtos = new Set(filtradas.map((r) => r.produtoCodigo || r.produtoNome)).size
    return { bruta, merc, icms, pis, cofins, ipi, icmsSt, desconto, deducoes, liquida: bruta - deducoes, produtos }
  }, [filtradas])

  // Produtos agregados por FATURAMENTO (R$), desc — a base não tem quantidade.
  const ranking = useMemo(() => {
    const m = new Map<string, { codigo: string; nome: string; bruta: number; liquida: number }>()
    for (const r of filtradas) {
      const key = r.produtoCodigo || r.produtoNome
      let p = m.get(key); if (!p) { p = { codigo: r.produtoCodigo, nome: r.produtoNome || key, bruta: 0, liquida: 0 }; m.set(key, p) }
      p.bruta += r.totalNf; p.liquida += r.totalNf - deducoesDe(r)
    }
    return Array.from(m.values()).sort((a, b) => b.bruta - a.bruta)
  }, [filtradas])

  // Curva ABC (Pareto) por faturamento. Classes: A até 80% acumulado, B 80–95%, C 95–100%.
  // Convenção: o produto é classificado pelo acumulado ANTES dele — assim o item que
  // cruza 80% ainda entra em A (o conjunto A atinge ≥80%).
  const abc = useMemo(() => {
    const totalBruta = ranking.reduce((s, p) => s + p.bruta, 0)
    let cum = 0
    const itens = ranking.map((p) => {
      const prevShare = totalBruta > 0 ? cum / totalBruta : 0
      cum += p.bruta
      const classe: 'A' | 'B' | 'C' = prevShare < 0.80 ? 'A' : prevShare < 0.95 ? 'B' : 'C'
      return {
        ...p,
        share: totalBruta > 0 ? p.bruta / totalBruta : 0,
        cumShare: totalBruta > 0 ? cum / totalBruta : 0,
        classe,
      }
    })
    const resumo = (['A', 'B', 'C'] as const).map((c) => {
      const g = itens.filter((i) => i.classe === c)
      const bruta = g.reduce((s, i) => s + i.bruta, 0)
      return { classe: c, n: g.length, bruta, share: totalBruta > 0 ? bruta / totalBruta : 0 }
    })
    return { itens, resumo, totalBruta }
  }, [ranking])

  // Melhor mês (maior faturamento) — calculado após porMes abaixo.

  // Faturamento por mês (pela data de emissão).
  const porMes = useMemo(() => {
    const m = new Map<string, number>()
    for (const r of filtradas) {
      if (!r.dataEmissao) continue
      const k = r.dataEmissao.slice(0, 7)
      m.set(k, (m.get(k) || 0) + r.totalNf)
    }
    return Array.from(m.entries()).sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => { const [y, mo] = k.split('-').map(Number); return { label: `${MESES[mo - 1]}/${String(y).slice(2)}`, valor: v } })
  }, [filtradas])

  // KPIs derivados (todos com guard contra divisão por zero).
  const kpi = useMemo(() => {
    const cargaTrib = tot.bruta > 0 ? tot.deducoes / tot.bruta : 0
    const margemLiq = tot.bruta > 0 ? tot.liquida / tot.bruta : 0
    const classeA = abc.resumo.find((r) => r.classe === 'A') ?? { n: 0, share: 0 }
    const descontoPct = tot.merc > 0 ? tot.desconto / tot.merc : 0
    const ticketMedio = tot.produtos > 0 ? tot.bruta / tot.produtos : 0
    const melhorMes = porMes.reduce<{ label: string; valor: number } | null>((best, p) => (!best || p.valor > best.valor ? p : best), null)
    return { cargaTrib, margemLiq, classeAN: classeA.n, classeAShare: classeA.share, descontoPct, ticketMedio, melhorMes }
  }, [tot, abc, porMes])

  // Layout "Power BI": ocupa a altura da viewport (sem rolagem de página). Mede o topo
  // do painel e fixa a altura = janela − topo. Recalcula a cada render (acompanha o
  // recolher dos filtros) e no resize. Mesmo padrão do IndicadoresProjetado.
  const wrapRef = useRef<HTMLDivElement>(null)
  const [altura, setAltura] = useState<number | undefined>(undefined)
  const calcAltura = useCallback(() => {
    const el = wrapRef.current; if (!el) return
    const top = el.getBoundingClientRect().top
    setAltura(Math.max(340, Math.min(window.innerHeight - top - 14, window.innerHeight)))
  }, [])
  useLayoutEffect(() => { calcAltura() })
  useEffect(() => { window.addEventListener('resize', calcAltura); return () => window.removeEventListener('resize', calcAltura) }, [calcAltura])

  async function handleUpload(file: File) {
    setErro(null); setAviso(null); setBusy(true)
    try {
      const novo = await parseFaturamentoFile(file)
      const total = novo.reduce((s, r) => s + r.totalNf, 0)
      const ok = window.confirm(
        `ATUALIZAR FATURAMENTO\n\nIsto substitui TODA a base de faturamento pelas ${novo.length} linhas deste arquivo ` +
        `(faturamento total R$ ${fmt2(total)}).\n\nDeseja continuar?`,
      )
      if (!ok) { setAviso('Atualização cancelada — a base atual foi mantida.'); setBusy(false); return }
      if (mode === 'supabase' && supabase) {
        const { error } = await supabase.rpc('fin_faturamento_replace', { p_rows: novo.map(payloadDe) })
        if (error) throw new Error(error.message)
        await carregar()
      } else {
        setRows(novo)
      }
      setAviso(`Faturamento atualizado: ${novo.length} linhas (R$ ${fmt2(total)} faturados).`)
    } catch (e) {
      setErro(`Não consegui ler o arquivo: ${(e as Error).message}`)
    } finally {
      setBusy(false)
    }
  }

  const vazio = !loading && rows.length === 0

  if (loading) return <div className="grid place-items-center py-24 text-sm text-muted">Carregando faturamento…</div>

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold text-ink">Faturamento</span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {filtrosAbertos && isAdmin && (
            <>
              <button onClick={() => fileRef.current?.click()} disabled={busy} className="rounded-lg bg-ink px-3 py-2 text-[12px] font-bold text-white shadow-brand transition hover:brightness-125 disabled:opacity-50" title="Enviar o Excel do Omie “Faturamento por Produto” (Autorizado). Substitui toda a base.">
                {busy ? 'Processando…' : 'Atualizar Faturamento'}
              </button>
              <GuiaUpload compact {...GUIA_FATURAMENTO_OMIE} />
            </>
          )}
          <input ref={fileRef} type="file" accept=".xlsx,.xls" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) handleUpload(f); e.target.value = '' }} />
          {!vazio && <FiltrosToggle aberto={filtrosAbertos} onToggle={() => setFiltrosAbertos((v) => !v)} />}
        </div>
      </div>

      {!vazio && filtrosAbertos && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-surface px-3 py-2">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-muted">Período (emissão)</span>
          <DateIn value={de} onChange={setDe} />
          <span className="text-muted">até</span>
          <DateIn value={ate} onChange={setAte} />
        </div>
      )}

      {erro && <Alerta tipo="erro" texto={erro} onClose={() => setErro(null)} />}
      {aviso && <Alerta tipo="ok" texto={aviso} onClose={() => setAviso(null)} />}

      {vazio ? (
        <div className="grid place-items-center gap-2 rounded-2xl border border-dashed border-line bg-surface/60 px-6 py-16 text-center">
          <p className="font-serif text-lg text-ink">O faturamento ainda não foi carregado.</p>
          <p className="max-w-md text-sm text-muted">
            {isAdmin
              ? 'Exporte no Omie o relatório “Faturamento por Produto” (Autorizado) em Excel e clique em “Atualizar Faturamento”.'
              : 'Assim que um administrador enviar a base do Omie, o faturamento aparecerá aqui.'}
          </p>
        </div>
      ) : (
        <div ref={wrapRef} style={{ height: altura, overflow: 'hidden' }} className="flex flex-col gap-3">
          <div className="grid flex-none gap-2 grid-cols-2 sm:grid-cols-4 lg:grid-cols-8">
            <Kpi lbl="Faturamento" valor={reais(tot.bruta)} cor={COR_BRUTA} tip="Receita Bruta = soma do Total da Nota Fiscal no período (emissão)." />
            <Kpi lbl="Impostos" valor={reais(tot.deducoes)} cor={COR_IMP} tip="Deduções sobre a venda: ICMS + PIS + COFINS + IPI + ICMS ST." />
            <Kpi lbl="Receita Líquida" valor={reais(tot.liquida)} cor={COR_LIQ} tip="Receita Bruta − (ICMS + PIS + COFINS + IPI + ICMS ST)." />
            <Kpi lbl="Margem Líquida" valor={tot.bruta > 0 ? pctFixo(kpi.margemLiq) : '—'} cor={COR_LIQ} tip="Receita Líquida ÷ Faturamento (Total NF)." />
            <Kpi lbl="Carga Tributária" valor={tot.bruta > 0 ? pctFixo(kpi.cargaTrib) : '—'} cor={COR_IMP} tip="Impostos (ICMS+PIS+COFINS+IPI+ICMS ST) ÷ Faturamento." />
            <Kpi lbl="Concentração A" valor={abc.totalBruta > 0 ? pctFixo(kpi.classeAShare) : '—'} foot={`${fmt0(kpi.classeAN)} produto${kpi.classeAN === 1 ? '' : 's'}`} tip="Quanto do faturamento vem dos produtos classe A (curva ABC) — e quantos produtos são. Quanto maior, mais concentrado." />
            <Kpi lbl="Desconto" valor={reais(tot.desconto)} foot={tot.merc > 0 ? `${pctFixo(kpi.descontoPct)} das mercad.` : undefined} cor={COR_IMP} tip="Desconto concedido (Σ) e % sobre o Total de Mercadorias." />
            <Kpi lbl="Produtos" valor={fmt0(tot.produtos)} foot={kpi.melhorMes ? `melhor: ${kpi.melhorMes.label}` : undefined} tip="Nº de produtos distintos faturados no período (rodapé: mês de maior faturamento)." />
          </div>

          {/* Resto da tela: linha 1 (DRE/cascata + faturamento no tempo) e linha 2
              (Curva ABC + resumo A/B/C) ocupando o restante; corpos rolam por dentro. */}
          <div className="grid min-h-0 flex-1 grid-cols-1 grid-rows-[minmax(0,0.9fr)_minmax(0,1.1fr)] gap-3 lg:grid-cols-3">
            <div className="min-h-0 lg:col-span-1"><Cascata tot={tot} /></div>
            <TileC className="lg:col-span-2" titulo="Faturamento no tempo" tip="Faturamento (Total da Nota Fiscal) por mês de emissão, dentro do período.">
              <BarrasMes serie={porMes} />
            </TileC>
            <div className="min-h-0 lg:col-span-3"><CurvaABC abc={abc} /></div>
          </div>
        </div>
      )}
    </div>
  )
}

/* ============================ cascata Bruta → Líquida ============================ */
function Cascata({ tot }: { tot: { bruta: number; icms: number; pis: number; cofins: number; ipi: number; icmsSt: number; liquida: number } }) {
  const b = tot.bruta
  // % de cada imposto sobre a Receita Bruta (guard: bruta 0 → "—")
  const pctBase = (v: number) => (b > 0 ? pctFixo(Math.abs(v) / b) : '—')
  const linhas: { label: string; valor: number; deducao?: boolean; forte?: boolean }[] = [
    { label: 'Receita Bruta (faturamento)', valor: tot.bruta, forte: true },
    { label: '(−) ICMS', valor: -tot.icms, deducao: true },
    { label: '(−) PIS', valor: -tot.pis, deducao: true },
    { label: '(−) COFINS', valor: -tot.cofins, deducao: true },
    { label: '(−) IPI', valor: -tot.ipi, deducao: true },
    { label: '(−) ICMS ST', valor: -tot.icmsSt, deducao: true },
    { label: 'Receita Líquida', valor: tot.liquida, forte: true },
  ]
  return (
    <div className="flex min-h-0 flex-col rounded-xl border border-line bg-surface p-3 shadow-card">
      <div className="mb-1 flex flex-none items-center gap-1"><h3 className="text-[12px] font-bold text-ink">Receita Bruta → Líquida</h3><Info tip="Da Receita Bruta (Total da NF) descontam-se os tributos sobre a venda até a Receita Líquida. O % de cada imposto é sobre a Receita Bruta. Os impostos aproximados (IBPT) não entram." /></div>
      <div className="min-h-0 flex-1 overflow-y-auto">
      <table className="w-full text-[12.5px]">
        <tbody>
          {linhas.map((l, i) => (
            <tr key={i} className="border-b border-line/60" style={{ background: l.forte ? '#eef1f6' : undefined }}>
              <td className="py-2 pr-4 text-ink" style={{ fontWeight: l.forte ? 700 : 400, paddingLeft: l.deducao ? 18 : 6 }}>{l.label}</td>
              <td className="py-2 pr-2 text-right tabular-nums" style={{ fontWeight: l.forte ? 700 : 400, color: l.deducao ? COR_IMP : l.forte ? '#1b1815' : undefined }}>
                {`R$ ${fmt2(l.valor)}`}
                {l.deducao && <div className="text-[10px] font-normal text-muted">{pctBase(l.valor)}</div>}
              </td>
            </tr>
          ))}
          {/* Margem Líquida = Receita Líquida ÷ Receita Bruta */}
          <tr>
            <td className="py-1.5 pr-4 italic text-muted" style={{ paddingLeft: 6, fontSize: 11 }}>Margem Líquida</td>
            <td className="py-1.5 pr-2 text-right italic tabular-nums text-muted" style={{ fontSize: 11 }}>{b > 0 ? pctFixo(tot.liquida / b) : '—'}</td>
          </tr>
        </tbody>
      </table>
      </div>
    </div>
  )
}

function TileC({ titulo, tip, className, children }: { titulo: string; tip: string; className?: string; children: ReactNode }) {
  return (
    <div className={`flex h-full min-h-[200px] flex-col rounded-xl border border-line bg-surface p-3 shadow-card ${className ?? ''}`}>
      <div className="mb-1 flex flex-none items-center gap-1"><h3 className="text-[12px] font-bold text-ink">{titulo}</h3><Info tip={tip} /></div>
      <div className="relative min-h-0 flex-1">{children}</div>
    </div>
  )
}

/* ============================ faturamento por mês (barras) ============================ */
function BarrasMes({ serie }: { serie: { label: string; valor: number }[] }) {
  const { ref, dim } = useMedido()
  const { w: W, h: H } = dim
  const PADL = 48, PADR = 12, PADT = 10, PADB = 24
  const n = serie.length
  if (!n) return <p className="grid h-full place-items-center text-sm text-muted">Sem faturamento no período.</p>
  const max = Math.max(1, ...serie.map((p) => p.valor))
  const bw = (W - PADL - PADR) / n
  const y = (v: number) => PADT + (1 - v / max) * (H - PADT - PADB)
  const ticks = 3
  return (
    <div ref={ref} className="h-full w-full">
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} style={{ display: 'block' }}>
        {Array.from({ length: ticks + 1 }, (_, i) => {
          const v = (max * i) / ticks
          return (
            <g key={i}>
              <line x1={PADL} x2={W - PADR} y1={y(v)} y2={y(v)} stroke="#ececec" strokeWidth={1} />
              <text x={PADL - 6} y={y(v) + 3} textAnchor="end" fontSize={10} fill="#888">{fmtCompacto(v)}</text>
            </g>
          )
        })}
        {serie.map((p, i) => {
          const x = PADL + i * bw + bw * 0.15
          const w = bw * 0.7
          const top = y(p.valor)
          return (
            <g key={i}>
              <rect x={x} y={top} width={w} height={Math.max(0, H - PADB - top)} rx={2} fill={COR_BRUTA}><title>{`${p.label}: ${reais(p.valor)}`}</title></rect>
              <text x={x + w / 2} y={H - 8} textAnchor="middle" fontSize={10} fill="#666">{p.label}</text>
            </g>
          )
        })}
      </svg>
    </div>
  )
}

/* ============================ Curva ABC (Pareto) ============================ */
type ABCItem = { codigo: string; nome: string; bruta: number; liquida: number; share: number; cumShare: number; classe: 'A' | 'B' | 'C' }
type ABCResumo = { classe: 'A' | 'B' | 'C'; n: number; bruta: number; share: number }

function CurvaABC({ abc }: { abc: { itens: ABCItem[]; resumo: ABCResumo[]; totalBruta: number } }) {
  return (
    <div className="flex h-full min-h-0 flex-col rounded-xl border border-line bg-surface shadow-card">
      <div className="flex flex-none items-center gap-2 border-b border-line px-4 py-2">
        <h3 className="text-[12px] font-bold text-ink">Curva ABC — produtos por faturamento</h3>
        <Info tip="Pareto por faturamento em R$ (a base do Omie não traz quantidade). Classe A = produtos que somam até 80% do faturamento; B = 80–95%; C = 95–100%. A linha é o % acumulado." />
        <div className="ml-auto flex items-center gap-2.5 text-[10px] text-muted">
          <span className="inline-flex items-center gap-1"><span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: COR_A }} />A</span>
          <span className="inline-flex items-center gap-1"><span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: COR_B }} />B</span>
          <span className="inline-flex items-center gap-1"><span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: COR_C }} />C</span>
          <span className="inline-flex items-center gap-1" style={{ color: COR_BRUTA }}>— % acumul.</span>
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3 p-3 lg:flex-row">
        <div className="relative min-h-[180px] flex-1"><ParetoChart itens={abc.itens} /></div>
        <ResumoABC resumo={abc.resumo} totalProdutos={abc.itens.length} />
      </div>
    </div>
  )
}

function ResumoABC({ resumo, totalProdutos }: { resumo: ABCResumo[]; totalProdutos: number }) {
  const a = resumo.find((r) => r.classe === 'A')
  return (
    <div className="flex w-full flex-none flex-col gap-2 overflow-y-auto lg:w-56">
      {resumo.map((r) => (
        <div key={r.classe} className="flex items-center gap-2 rounded-lg border border-line px-2.5 py-1.5">
          <span className="grid h-7 w-7 flex-none place-items-center rounded-md text-[13px] font-bold" style={{ background: corClasse(r.classe), color: r.classe === 'C' ? '#334155' : '#fff' }}>{r.classe}</span>
          <div className="min-w-0 flex-1">
            <div className="text-[12.5px] font-bold tabular-nums text-ink">{reais(r.bruta)}</div>
            <div className="text-[10px] text-muted">{fmt0(r.n)} produto{r.n === 1 ? '' : 's'} · {pctFixo(r.share)} do fat.</div>
          </div>
        </div>
      ))}
      {a && (
        <p className="text-[10.5px] leading-snug text-muted">
          <b className="text-ink">{fmt0(a.n)}</b> produto{a.n === 1 ? '' : 's'} ({totalProdutos > 0 ? pctFixo(a.n / totalProdutos) : '—'} do catálogo) ≈ <b className="text-ink">80%</b> do faturamento.
        </p>
      )}
    </div>
  )
}

function ParetoChart({ itens }: { itens: ABCItem[] }) {
  const { ref, dim } = useMedido()
  const { w: W, h: H } = dim
  const PADL = 46, PADR = 34, PADT = 10, PADB = 20
  const n = itens.length
  if (!n) return <p className="grid h-full place-items-center text-sm text-muted">Sem produtos no período.</p>
  const maxBar = Math.max(1, ...itens.map((i) => i.bruta))
  const bw = (W - PADL - PADR) / n
  const yBar = (v: number) => PADT + (1 - v / maxBar) * (H - PADT - PADB)
  const yPct = (p: number) => PADT + (1 - p) * (H - PADT - PADB)
  const xc = (i: number) => PADL + i * bw + bw / 2
  const linePts = itens.map((it, i) => `${xc(i)},${yPct(it.cumShare)}`).join(' ')
  const ticks = 4
  const labelEvery = Math.max(1, Math.ceil(n / 8))
  return (
    <div ref={ref} className="h-full w-full">
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} style={{ display: 'block' }}>
        {/* grade + eixo R$ (esq) */}
        {Array.from({ length: ticks + 1 }, (_, i) => {
          const v = (maxBar * i) / ticks
          return (
            <g key={`g${i}`}>
              <line x1={PADL} x2={W - PADR} y1={yBar(v)} y2={yBar(v)} stroke="#ececec" strokeWidth={1} />
              <text x={PADL - 5} y={yBar(v) + 3} textAnchor="end" fontSize={9} fill="#999">{fmtCompacto(v)}</text>
            </g>
          )
        })}
        {/* eixo % (dir) */}
        {[0, 0.5, 1].map((p) => <text key={`p${p}`} x={W - PADR + 4} y={yPct(p) + 3} textAnchor="start" fontSize={9} fill="#999">{Math.round(p * 100)}%</text>)}
        {/* linhas de referência 80% e 95% */}
        {([[0.8, '#16a34a'], [0.95, '#b7791f']] as [number, string][]).map(([p, c]) => (
          <g key={`r${p}`}>
            <line x1={PADL} x2={W - PADR} y1={yPct(p)} y2={yPct(p)} stroke={c} strokeWidth={1} strokeDasharray="4 3" />
            <text x={PADL + 2} y={yPct(p) - 2} fontSize={8.5} fill={c}>{Math.round(p * 100)}%</text>
          </g>
        ))}
        {/* barras por classe */}
        {itens.map((it, i) => {
          const x = PADL + i * bw + bw * 0.12
          const w = Math.max(1, bw * 0.76)
          const top = yBar(it.bruta)
          return (
            <rect key={`b${i}`} x={x} y={top} width={w} height={Math.max(0, H - PADB - top)} fill={corClasse(it.classe)}>
              <title>{`${it.codigo ? it.codigo + ' · ' : ''}${it.nome}\nFaturamento: ${reais(it.bruta)}\nIndividual: ${pctFixo(it.share)}\nAcumulado: ${pctFixo(it.cumShare)}\nClasse ${it.classe}`}</title>
            </rect>
          )
        })}
        {/* linha de % acumulado */}
        <polyline points={linePts} fill="none" stroke={COR_BRUTA} strokeWidth={1.8} strokeLinejoin="round" />
        {itens.map((it, i) => <circle key={`c${i}`} cx={xc(i)} cy={yPct(it.cumShare)} r={1.6} fill={COR_BRUTA} />)}
        {/* rótulos esparsos no eixo X (código do produto) */}
        {itens.map((it, i) => (i % labelEvery === 0 || i === n - 1)
          ? <text key={`x${i}`} x={xc(i)} y={H - 6} textAnchor="middle" fontSize={7.5} fill="#888">{it.codigo || (i + 1)}</text>
          : null)}
      </svg>
    </div>
  )
}

/* ------- entrada do módulo (registrada no registry como faturamento-omie) ------- */
export function FaturamentoOmie() {
  return <FaturamentoView />
}
