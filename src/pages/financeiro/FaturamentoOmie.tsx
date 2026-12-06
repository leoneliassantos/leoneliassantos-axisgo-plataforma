import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import { supabase, fetchAllRows } from '../../lib/supabase'
import { useAuth } from '../../auth/AuthContext'
import { GuiaUpload } from '../../components/GuiaUpload'
import { GUIA_FATURAMENTO_OMIE } from '../../components/guiasUpload'
import { PainelOpcoes, BotaoOpcoes, SecaoPainel } from '../../components/PainelOpcoes'

/* ==================================================================== *
 *  FATURAMENTO por Produto — Kanudos (fonte Omie)
 *  Base única (relatório "Faturamento por Produto", Autorizado). Cada upload
 *  substitui toda a base. Tabela no Supabase da Kanudos: fin_faturamento.
 *  Receita Bruta = Total da Nota Fiscal; Receita Líquida = Bruta − (ICMS +
 *  PIS + COFINS + IPI + ICMS ST). A base NÃO tem quantidade → ranking por R$.
 *  Módulo optIn (VITE_MODULES_EXTRA="faturamento-omie"), isolado dos demais.
 * ==================================================================== */

const MESES = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez']
// Paleta moderna coesa (só os dados/gráficos ganham cor; o chrome segue mono).
const COR_BRUTA = '#6366F1'   // indigo — faturamento / primário
const COR_IMP = '#F43F5E'     // rosé — impostos / deduções (negativo)
const COR_LIQ = '#10B981'     // esmeralda — receita líquida / positivo
const COR_ACUM = '#8B5CF6'    // violeta — linha de % acumulado (Pareto)
// Classes da curva ABC
const COR_A = '#6366F1', COR_B = '#F59E0B', COR_C = '#94A3B8'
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
  const [painelAberto, setPainelAberto] = useState(false)
  const [modal, setModal] = useState<null | 'meses' | 'abc'>(null)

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

  // Faturamento por mês (pela data de emissão): bruto + líquido.
  const porMes = useMemo(() => {
    const m = new Map<string, { bruta: number; liquida: number }>()
    for (const r of filtradas) {
      if (!r.dataEmissao) continue
      const k = r.dataEmissao.slice(0, 7)
      let o = m.get(k); if (!o) { o = { bruta: 0, liquida: 0 }; m.set(k, o) }
      o.bruta += r.totalNf; o.liquida += r.totalNf - deducoesDe(r)
    }
    return Array.from(m.entries()).sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => { const [y, mo] = k.split('-').map(Number); return { key: k, label: `${MESES[mo - 1]}/${String(y).slice(2)}`, bruta: v.bruta, liquida: v.liquida } })
  }, [filtradas])

  // KPIs derivados (todos com guard contra divisão por zero).
  const kpi = useMemo(() => {
    const cargaTrib = tot.bruta > 0 ? tot.deducoes / tot.bruta : 0
    const margemLiq = tot.bruta > 0 ? tot.liquida / tot.bruta : 0
    const classeA = abc.resumo.find((r) => r.classe === 'A') ?? { n: 0, share: 0 }
    const descontoPct = tot.merc > 0 ? tot.desconto / tot.merc : 0
    const ticketMedio = tot.produtos > 0 ? tot.bruta / tot.produtos : 0
    const melhorMes = porMes.reduce<{ label: string; bruta: number } | null>((best, p) => (!best || p.bruta > best.bruta ? { label: p.label, bruta: p.bruta } : best), null)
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
    // Mede o container de scroll real (<main>) e desconta o padding inferior (pb-10)
    // + a tarja de rodapé; usar window.innerHeight superestimava e gerava scrollbar.
    const main = el.closest('main')
    const bottom = main ? main.getBoundingClientRect().bottom : window.innerHeight
    setAltura(Math.max(320, bottom - top - 48))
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

  const anoRef = anoVigente()
  const filtrosAtivos = ((de && de !== `${anoRef}-01-01`) || (ate && ate !== `${anoRef}-12-31`)) ? 1 : 0

  return (
    <div className="flex flex-col gap-3">
      {/* Toolbar slim: só título + Opções (libera altura para os gráficos). */}
      <div className="flex flex-none items-center gap-2">
        <span className="text-sm font-semibold text-ink">Faturamento</span>
        <div className="ml-auto"><BotaoOpcoes onClick={() => setPainelAberto(true)} ativos={filtrosAtivos} /></div>
      </div>

      {erro && <Alerta tipo="erro" texto={erro} onClose={() => setErro(null)} />}
      {aviso && <Alerta tipo="ok" texto={aviso} onClose={() => setAviso(null)} />}

      {vazio ? (
        <div className="grid place-items-center gap-2 rounded-2xl border border-dashed border-line bg-surface/60 px-6 py-16 text-center">
          <p className="font-serif text-lg text-ink">O faturamento ainda não foi carregado.</p>
          <p className="max-w-md text-sm text-muted">
            {isAdmin
              ? 'Exporte no Omie o relatório “Faturamento por Produto” (Autorizado) em Excel e suba em Opções → Atualizar base.'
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

          {/* Resto da tela em 2 linhas. Linha 1 (auto) = DRE completa + waterfall;
              DRE nunca é cortada. Linha 2 (1fr) = Curva ABC (menor) + Faturamento no tempo. */}
          <div className="grid min-h-0 flex-1 grid-cols-1 grid-rows-[auto_minmax(0,1fr)] gap-3 lg:grid-cols-5">
            <div className="min-h-0 lg:col-span-2"><Cascata tot={tot} /></div>
            <TileC className="lg:col-span-3" titulo="DRE — proporções (waterfall)" tip="Da Receita Bruta descem as deduções (ICMS, PIS, COFINS, IPI, ICMS ST) até a Receita Líquida. Passe o mouse para ver valor e % sobre a Receita Bruta.">
              <Waterfall tot={tot} />
            </TileC>
            <div className="min-h-0 lg:col-span-3 lg:h-full"><CurvaABC abc={abc} onLista={() => setModal('abc')} /></div>
            <TileC className="lg:col-span-2" titulo="Faturamento no tempo" tip="Faturamento (Total da Nota Fiscal) por mês de emissão, dentro do período." action={<BotaoLista onClick={() => setModal('meses')} />}>
              <BarrasMes serie={porMes} totalBruta={tot.bruta} />
            </TileC>
          </div>
        </div>
      )}

      {modal === 'meses' && <ModalListaMeses meses={porMes} totalBruta={tot.bruta} onClose={() => setModal(null)} />}
      {modal === 'abc' && <ModalListaABC abc={abc} onClose={() => setModal(null)} />}

      {/* Painel "Opções" (slide-over): filtros + atualizar base + guia. Fecha só pelo X. */}
      <PainelOpcoes aberto={painelAberto} onClose={() => setPainelAberto(false)}>
        <SecaoPainel titulo="Filtros">
          <div>
            <p className="mb-1.5 text-[12px] font-medium text-muted">Período (emissão)</p>
            <div className="flex flex-wrap items-center gap-2">
              <DateIn value={de} onChange={setDe} />
              <span className="text-muted">até</span>
              <DateIn value={ate} onChange={setAte} />
            </div>
          </div>
        </SecaoPainel>
        {isAdmin && (
          <SecaoPainel titulo="Atualizar base">
            <button onClick={() => fileRef.current?.click()} disabled={busy} className="rounded-lg bg-ink px-3 py-2 text-[12px] font-bold text-white shadow-brand transition hover:brightness-125 disabled:opacity-50" title="Enviar o Excel do Omie “Faturamento por Produto” (Autorizado). Substitui toda a base.">
              {busy ? 'Processando…' : 'Atualizar Faturamento'}
            </button>
            <p className="text-[11px] text-muted">Excel do Omie “Faturamento por Produto” (situação Autorizado). Substitui toda a base.</p>
          </SecaoPainel>
        )}
        {isAdmin && (
          <SecaoPainel titulo="Guia">
            <GuiaUpload compact {...GUIA_FATURAMENTO_OMIE} />
          </SecaoPainel>
        )}
      </PainelOpcoes>
      <input ref={fileRef} type="file" accept=".xlsx,.xls" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) handleUpload(f); e.target.value = '' }} />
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
    <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-line bg-surface p-3 shadow-card">
      <div className="mb-1 flex flex-none items-center gap-1"><h3 className="text-[12px] font-bold text-ink">DRE — Receita Bruta → Líquida</h3><Info tip="Da Receita Bruta (Total da NF) descontam-se os tributos sobre a venda até a Receita Líquida. O % de cada imposto é sobre a Receita Bruta. Os impostos aproximados (IBPT) não entram." /></div>
      <div className="min-h-0 flex-1 overflow-auto">
      <table className="w-full text-[12px]">
        <tbody>
          {linhas.map((l, i) => (
            <tr key={i} className="border-b border-line/60" style={{ background: l.forte ? '#eef1f6' : undefined }}>
              <td className="py-1 pr-4 text-ink" style={{ fontWeight: l.forte ? 700 : 400, paddingLeft: l.deducao ? 16 : 6 }}>{l.label}</td>
              <td className="py-1 pr-2 text-right tabular-nums" style={{ fontWeight: l.forte ? 700 : 400, color: l.deducao ? COR_IMP : l.forte ? '#1b1815' : undefined }}>
                {`R$ ${fmt2(l.valor)}`}
                {l.deducao && <span className="ml-2 text-[10px] font-normal text-muted">{pctBase(l.valor)}</span>}
              </td>
            </tr>
          ))}
          {/* Margem Líquida = Receita Líquida ÷ Receita Bruta */}
          <tr>
            <td className="py-1 pr-4 italic text-muted" style={{ paddingLeft: 6, fontSize: 11 }}>Margem Líquida</td>
            <td className="py-1 pr-2 text-right italic tabular-nums text-muted" style={{ fontSize: 11 }}>{b > 0 ? pctFixo(tot.liquida / b) : '—'}</td>
          </tr>
        </tbody>
      </table>
      </div>
    </div>
  )
}

function TileC({ titulo, tip, className, action, children }: { titulo: string; tip: string; className?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <div className={`flex h-full min-h-[160px] flex-col overflow-hidden rounded-xl border border-line bg-surface p-3 shadow-card ${className ?? ''}`}>
      <div className="mb-1 flex flex-none items-center gap-1"><h3 className="text-[12px] font-bold text-ink">{titulo}</h3><Info tip={tip} />{action && <div className="ml-auto">{action}</div>}</div>
      <div className="relative min-h-0 flex-1 overflow-auto">{children}</div>
    </div>
  )
}

// Botão "Lista" (ícone) usado nos cabeçalhos para abrir o modal de composição.
function BotaoLista({ onClick }: { onClick: () => void }) {
  return (
    <button onClick={onClick} title="Ver lista detalhada" className="inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2 py-0.5 text-[10.5px] font-semibold text-ink transition hover:bg-paper">
      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" strokeLinecap="round" /></svg>
      Lista
    </button>
  )
}

/* Modal simples (fecha só pelo X — padrão de pop-up do Leon: clicar fora NÃO fecha). */
function Overlay({ children, onClose, wide }: { children: ReactNode; onClose: () => void; wide?: boolean }) {
  return (
    <div className="fixed inset-0 z-[80] grid place-items-center bg-black/40 p-4">
      <div className={`relative flex max-h-[86vh] w-full ${wide ? 'max-w-3xl' : 'max-w-lg'} flex-col rounded-2xl bg-white p-5 shadow-2xl`}>
        <button onClick={onClose} className="absolute right-4 top-4 text-muted transition hover:text-ink" aria-label="Fechar">✕</button>
        {children}
      </div>
    </div>
  )
}

// Tooltip flutuante dos gráficos (segue o cursor dentro do quadro).
function ChartTip({ x, y, children }: { x: number; y: number; children: ReactNode }) {
  return (
    <div className="pointer-events-none absolute z-20 whitespace-nowrap rounded-md border border-line bg-white px-2 py-1 text-[11px] leading-tight shadow-lg" style={{ left: x, top: y, transform: 'translate(-50%, calc(-100% - 10px))' }}>
      {children}
    </div>
  )
}

/* ============================ faturamento por mês (barras) ============================ */
type MesItem = { key: string; label: string; bruta: number; liquida: number }
function BarrasMes({ serie, totalBruta }: { serie: MesItem[]; totalBruta: number }) {
  const { ref, dim } = useMedido()
  const { w: W, h: H } = dim
  const PADL = 48, PADR = 12, PADT = 10, PADB = 24
  const n = serie.length
  const [hover, setHover] = useState<{ i: number; x: number; y: number } | null>(null)
  if (!n) return <p className="grid h-full place-items-center text-sm text-muted">Sem faturamento no período.</p>
  const max = Math.max(1, ...serie.map((p) => p.bruta))
  const bw = (W - PADL - PADR) / n
  const y = (v: number) => PADT + (1 - v / max) * (H - PADT - PADB)
  const ticks = 3
  const onMove = (e: ReactMouseEvent) => {
    const r = ref.current!.getBoundingClientRect()
    const mx = e.clientX - r.left, my = e.clientY - r.top
    const i = Math.floor((mx - PADL) / bw)
    setHover(i >= 0 && i < n ? { i, x: mx, y: my } : null)
  }
  const h = hover ? serie[hover.i] : null
  return (
    <div ref={ref} className="relative h-full w-full" onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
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
          const top = y(p.bruta)
          return (
            <g key={i}>
              <rect x={x} y={top} width={w} height={Math.max(0, H - PADB - top)} rx={2} fill={COR_BRUTA} opacity={hover && hover.i !== i ? 0.5 : 1} />
              <text x={x + w / 2} y={H - 8} textAnchor="middle" fontSize={10} fill="#666">{p.label}</text>
            </g>
          )
        })}
      </svg>
      {h && (
        <ChartTip x={hover!.x} y={hover!.y}>
          <b className="text-ink">{h.label}</b><br />
          Faturamento: <b>{reais(h.bruta)}</b>{totalBruta > 0 ? ` (${pctFixo(h.bruta / totalBruta)})` : ''}<br />
          <span className="text-muted">Receita Líquida: {reais(h.liquida)}</span>
        </ChartTip>
      )}
    </div>
  )
}

/* ============================ Curva ABC (Pareto) ============================ */
type ABCItem = { codigo: string; nome: string; bruta: number; liquida: number; share: number; cumShare: number; classe: 'A' | 'B' | 'C' }
type ABCResumo = { classe: 'A' | 'B' | 'C'; n: number; bruta: number; share: number }

function CurvaABC({ abc, onLista }: { abc: { itens: ABCItem[]; resumo: ABCResumo[]; totalBruta: number }; onLista: () => void }) {
  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-card">
      <div className="flex flex-none items-center gap-2 border-b border-line px-4 py-2">
        <h3 className="text-[12px] font-bold text-ink">Curva ABC — produtos por faturamento</h3>
        <Info tip="Pareto por faturamento em R$ (a base do Omie não traz quantidade). Classe A = produtos que somam até 80% do faturamento; B = 80–95%; C = 95–100%. A linha é o % acumulado." />
        <BotaoLista onClick={onLista} />
        <div className="ml-auto flex items-center gap-2.5 text-[10px] text-muted">
          <span className="inline-flex items-center gap-1"><span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: COR_A }} />A</span>
          <span className="inline-flex items-center gap-1"><span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: COR_B }} />B</span>
          <span className="inline-flex items-center gap-1"><span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: COR_C }} />C</span>
          <span className="inline-flex items-center gap-1" style={{ color: COR_ACUM }}>— % acumul.</span>
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden p-3 lg:flex-row">
        <div className="relative min-h-0 flex-1"><ParetoChart itens={abc.itens} /></div>
        <ResumoABC resumo={abc.resumo} totalProdutos={abc.itens.length} />
      </div>
    </div>
  )
}

function ResumoABC({ resumo, totalProdutos }: { resumo: ABCResumo[]; totalProdutos: number }) {
  const a = resumo.find((r) => r.classe === 'A')
  return (
    <div className="flex w-full min-h-0 flex-none flex-col gap-1.5 overflow-y-auto lg:w-48">
      {resumo.map((r) => (
        <div key={r.classe} className="flex items-center gap-2 rounded-lg border border-line px-2 py-1">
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
  const [hover, setHover] = useState<{ i: number; x: number; y: number } | null>(null)
  if (!n) return <p className="grid h-full place-items-center text-sm text-muted">Sem produtos no período.</p>
  const maxBar = Math.max(1, ...itens.map((i) => i.bruta))
  const bw = (W - PADL - PADR) / n
  const yBar = (v: number) => PADT + (1 - v / maxBar) * (H - PADT - PADB)
  const yPct = (p: number) => PADT + (1 - p) * (H - PADT - PADB)
  const xc = (i: number) => PADL + i * bw + bw / 2
  const linePts = itens.map((it, i) => `${xc(i)},${yPct(it.cumShare)}`).join(' ')
  const ticks = 4
  const labelEvery = Math.max(1, Math.ceil(n / 8))
  const onMove = (e: ReactMouseEvent) => {
    const r = ref.current!.getBoundingClientRect()
    const mx = e.clientX - r.left, my = e.clientY - r.top
    const i = Math.floor((mx - PADL) / bw)
    setHover(i >= 0 && i < n ? { i, x: mx, y: my } : null)
  }
  const h = hover ? itens[hover.i] : null
  return (
    <div ref={ref} className="relative h-full w-full" onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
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
            <rect key={`b${i}`} x={x} y={top} width={w} height={Math.max(0, H - PADB - top)} fill={corClasse(it.classe)} opacity={hover && hover.i !== i ? 0.5 : 1} />
          )
        })}
        {/* linha de % acumulado */}
        <polyline points={linePts} fill="none" stroke={COR_ACUM} strokeWidth={1.8} strokeLinejoin="round" />
        {itens.map((it, i) => <circle key={`c${i}`} cx={xc(i)} cy={yPct(it.cumShare)} r={1.6} fill={COR_ACUM} />)}
        {/* rótulos esparsos no eixo X (código do produto) */}
        {itens.map((it, i) => (i % labelEvery === 0 || i === n - 1)
          ? <text key={`x${i}`} x={xc(i)} y={H - 6} textAnchor="middle" fontSize={7.5} fill="#888">{it.codigo || (i + 1)}</text>
          : null)}
      </svg>
      {h && (
        <ChartTip x={hover!.x} y={hover!.y}>
          <b className="text-ink">{h.codigo ? `${h.codigo} · ` : ''}{h.nome}</b><br />
          Faturamento: <b>{reais(h.bruta)}</b><br />
          <span className="text-muted">Individual {pctFixo(h.share)} · Acum. {pctFixo(h.cumShare)}</span><br />
          <span style={{ color: corClasse(h.classe) }}>● Classe {h.classe}</span>
        </ChartTip>
      )}
    </div>
  )
}

/* ============================ Waterfall da DRE ============================ */
function Waterfall({ tot }: { tot: { bruta: number; icms: number; pis: number; cofins: number; ipi: number; icmsSt: number; liquida: number } }) {
  const { ref, dim } = useMedido()
  const { w: W, h: H } = dim
  const PADL = 48, PADR = 12, PADT = 12, PADB = 34
  const [hover, setHover] = useState<{ i: number; x: number; y: number } | null>(null)
  // passos: Receita Bruta (total) → deduções (descem) → Receita Líquida (total)
  const steps = useMemo(() => {
    const ded = [
      { label: 'ICMS', valor: tot.icms }, { label: 'PIS', valor: tot.pis }, { label: 'COFINS', valor: tot.cofins },
      { label: 'IPI', valor: tot.ipi }, { label: 'ICMS ST', valor: tot.icmsSt },
    ]
    const out: { label: string; valor: number; base: number; topo: number; tipo: 'total' | 'ded' }[] = []
    out.push({ label: 'Rec. Bruta', valor: tot.bruta, base: 0, topo: tot.bruta, tipo: 'total' })
    let run = tot.bruta
    for (const d of ded) { out.push({ label: d.label, valor: d.valor, base: run - d.valor, topo: run, tipo: 'ded' }); run -= d.valor }
    out.push({ label: 'Rec. Líq.', valor: tot.liquida, base: 0, topo: tot.liquida, tipo: 'total' })
    return out
  }, [tot])
  const n = steps.length
  const maxVal = Math.max(1, tot.bruta)
  const bw = (W - PADL - PADR) / n
  const y = (v: number) => PADT + (1 - v / maxVal) * (H - PADT - PADB)
  const onMove = (e: ReactMouseEvent) => {
    const r = ref.current!.getBoundingClientRect()
    const mx = e.clientX - r.left, my = e.clientY - r.top
    const i = Math.floor((mx - PADL) / bw)
    setHover(i >= 0 && i < n ? { i, x: mx, y: my } : null)
  }
  const ticks = 3
  const h = hover ? steps[hover.i] : null
  return (
    <div ref={ref} className="relative h-full w-full" onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} style={{ display: 'block' }}>
        {Array.from({ length: ticks + 1 }, (_, i) => {
          const v = (maxVal * i) / ticks
          return (
            <g key={`g${i}`}>
              <line x1={PADL} x2={W - PADR} y1={y(v)} y2={y(v)} stroke="#ececec" strokeWidth={1} />
              <text x={PADL - 5} y={y(v) + 3} textAnchor="end" fontSize={9} fill="#999">{fmtCompacto(v)}</text>
            </g>
          )
        })}
        {steps.map((s, i) => {
          const x = PADL + i * bw + bw * 0.14
          const w = Math.max(1, bw * 0.72)
          const yTop = y(s.topo), yBase = y(s.base)
          const cor = s.tipo === 'total' ? (i === 0 ? COR_BRUTA : COR_LIQ) : COR_IMP
          return (
            <g key={`s${i}`}>
              {/* conector até o próximo passo */}
              {i < n - 1 && <line x1={x + w} x2={PADL + (i + 1) * bw + bw * 0.14} y1={y(steps[i + 1].tipo === 'ded' ? s.base : steps[i + 1].topo)} y2={y(steps[i + 1].tipo === 'ded' ? s.base : steps[i + 1].topo)} stroke="#cbd5e1" strokeWidth={1} strokeDasharray="2 2" />}
              <rect x={x} y={yTop} width={w} height={Math.max(1, yBase - yTop)} rx={1.5} fill={cor} opacity={hover && hover.i !== i ? 0.5 : 1} />
              <text x={x + w / 2} y={yTop - 3} textAnchor="middle" fontSize={8.5} fill="#555">{fmtCompacto(s.valor)}</text>
              <text x={x + w / 2} y={H - 8} textAnchor="middle" fontSize={8.5} fill="#666">{s.label}</text>
            </g>
          )
        })}
      </svg>
      {h && (
        <ChartTip x={hover!.x} y={hover!.y}>
          <b className="text-ink">{h.tipo === 'total' ? h.label : `(−) ${h.label}`}</b><br />
          <b>{reais(h.valor)}</b>{tot.bruta > 0 ? <> <span className="text-muted">({pctFixo(h.valor / tot.bruta)} da Rec. Bruta)</span></> : null}
        </ChartTip>
      )}
    </div>
  )
}

/* ============================ modais de lista ============================ */
function ModalListaMeses({ meses, totalBruta, onClose }: { meses: MesItem[]; totalBruta: number; onClose: () => void }) {
  return (
    <Overlay onClose={onClose} wide>
      <h3 className="text-[15px] font-bold text-ink">Faturamento por mês</h3>
      <p className="mt-0.5 text-[12px] text-muted">{meses.length} {meses.length === 1 ? 'mês' : 'meses'} no período.</p>
      <div className="mt-3 min-h-0 flex-1 overflow-auto rounded-lg border border-line">
        <table className="w-full text-left text-[12.5px]">
          <thead className="sticky top-0 bg-paper text-[11px] uppercase tracking-wide text-muted">
            <tr>
              <th className="px-3 py-2 font-semibold">Mês</th>
              <th className="px-3 py-2 text-right font-semibold">Faturamento</th>
              <th className="px-3 py-2 text-right font-semibold">% do total</th>
              <th className="px-3 py-2 text-right font-semibold">Receita Líquida</th>
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {meses.map((m) => (
              <tr key={m.key} className="border-t border-line/60 hover:bg-paper/50">
                <td className="px-3 py-1.5 text-ink">{m.label}</td>
                <td className="px-3 py-1.5 text-right font-semibold text-ink">{reais(m.bruta)}</td>
                <td className="px-3 py-1.5 text-right text-muted">{totalBruta > 0 ? pctFixo(m.bruta / totalBruta) : '—'}</td>
                <td className="px-3 py-1.5 text-right" style={{ color: COR_LIQ }}>{reais(m.liquida)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-line bg-paper font-bold text-ink">
              <td className="px-3 py-2">Total</td>
              <td className="px-3 py-2 text-right tabular-nums">{reais(meses.reduce((s, m) => s + m.bruta, 0))}</td>
              <td className="px-3 py-2 text-right">{totalBruta > 0 ? '100,0%' : '—'}</td>
              <td className="px-3 py-2 text-right tabular-nums">{reais(meses.reduce((s, m) => s + m.liquida, 0))}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </Overlay>
  )
}

function ModalListaABC({ abc, onClose }: { abc: { itens: ABCItem[]; resumo: ABCResumo[]; totalBruta: number }; onClose: () => void }) {
  const [classe, setClasse] = useState<'A' | 'B' | 'C'>('A')
  const itens = abc.itens.filter((i) => i.classe === classe)
  const resumo = abc.resumo.find((r) => r.classe === classe) ?? { classe, n: 0, bruta: 0, share: 0 }
  return (
    <Overlay onClose={onClose} wide>
      <h3 className="text-[15px] font-bold text-ink">Curva ABC — produtos</h3>
      <div className="mt-2 inline-flex overflow-hidden rounded-md border border-line">
        {(['A', 'B', 'C'] as const).map((c) => (
          <button key={c} onClick={() => setClasse(c)} className={`px-3 py-1 text-[12px] font-semibold transition ${classe === c ? 'text-white' : 'bg-white text-muted hover:bg-paper'}`} style={classe === c ? { background: corClasse(c) } : undefined}>Curva {c}</button>
        ))}
      </div>
      <p className="mt-2 text-[12px] text-muted">
        Classe <b style={{ color: corClasse(classe) }}>{classe}</b>: <b className="text-ink">{fmt0(resumo.n)}</b> produto{resumo.n === 1 ? '' : 's'} · <b className="text-ink">{reais(resumo.bruta)}</b> · {abc.totalBruta > 0 ? pctFixo(resumo.share) : '—'} do faturamento.
      </p>
      <div className="mt-3 min-h-0 flex-1 overflow-auto rounded-lg border border-line">
        <table className="w-full text-left text-[12.5px]">
          <thead className="sticky top-0 bg-paper text-[11px] uppercase tracking-wide text-muted">
            <tr>
              <th className="px-3 py-2 font-semibold">Produto</th>
              <th className="px-3 py-2 text-right font-semibold">Faturamento</th>
              <th className="px-3 py-2 text-right font-semibold">% individual</th>
              <th className="px-3 py-2 text-right font-semibold">% acumulado</th>
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {itens.map((p, i) => (
              <tr key={i} className="border-t border-line/60 hover:bg-paper/50">
                <td className="px-3 py-1.5 max-w-[340px] truncate text-ink" title={`${p.codigo ? p.codigo + ' · ' : ''}${p.nome}`}>{p.codigo && <span className="mr-1 text-muted">{p.codigo}</span>}{p.nome}</td>
                <td className="px-3 py-1.5 text-right font-semibold text-ink">{reais(p.bruta)}</td>
                <td className="px-3 py-1.5 text-right text-muted">{pctFixo(p.share)}</td>
                <td className="px-3 py-1.5 text-right text-muted">{pctFixo(p.cumShare)}</td>
              </tr>
            ))}
            {itens.length === 0 && <tr><td colSpan={4} className="px-3 py-8 text-center text-muted">Nenhum produto nesta classe.</td></tr>}
          </tbody>
        </table>
      </div>
    </Overlay>
  )
}

/* ------- entrada do módulo (registrada no registry como faturamento-omie) ------- */
export function FaturamentoOmie() {
  return <FaturamentoView />
}
