import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { supabase, fetchAllRows } from '../../lib/supabase'
import { useAuth } from '../../auth/AuthContext'
import { GuiaUpload } from '../../components/GuiaUpload'
import { GUIA_FATURAMENTO_BLING } from '../../components/guiasUpload'
import { PainelOpcoes, BotaoOpcoes, SecaoPainel } from '../../components/PainelOpcoes'
import { BarraModulo, AcoesModulo } from '../../components/BarraModulo'
import { CLIENT } from '../../config/client'
import { resolveColor, resolvePalette } from '../../lib/chartPalette'

/* ==================================================================== *
 *  Faturamento — MM Company (Notas Fiscais emitidas, Bling)
 *  Duas empresas: 'rpa' (aba MM-COMPANY) e 'simples' (aba MM-UNIFORMES),
 *  subidas uma de cada vez (um botão por empresa). Conta só autorizadas.
 *  Tabela no Supabase da MM: fin_faturamento_nf. Escrita: só admin.
 *  Layout Power BI: aba "Indicadores" cabe 100% na tela; aba "Lista" rola.
 * ==================================================================== */

type Empresa = 'simples' | 'rpa'
type Aba = 'indicadores' | 'lista'
const EMP_LABEL: Record<Empresa, string> = { simples: 'Simples', rpa: 'RPA' }

const MESES = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez']

// Paleta moderna — padrão MC Distribuidora (degradê quente laranja → amarelo).
const MARCA = CLIENT.brand || '#FB5403'
const COR_TOTAL = resolveColor('VITE_CHART_POSITIVO', MARCA) // barras de faturamento (cor da marca)
const COR_RPA = '#FB5403' // laranja MC/MM
const COR_SIMPLES = '#17B890' // verde-água moderno (contraste com o laranja)
const COR_NEUTRA = '#64748B'
const PAL_QUENTE = resolvePalette(['#F5390A', '#FB5403', '#FD7E14', '#FE9F2E', '#FFBF4D', '#FFD466', '#FFE38C'])

const pad2 = (n: number) => `${n < 10 ? '0' : ''}${n}`
function fmt2(v: number) { return v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) }
function fmt0(v: number) { return Math.round(v).toLocaleString('pt-BR', { maximumFractionDigits: 0 }) }
function reais(v: number) { return `R$ ${fmt2(v)}` }
function fmtCompacto(v: number) {
  const s = v < 0 ? '-' : ''; const a = Math.abs(v)
  if (a >= 1_000_000) return `${s}R$ ${(a / 1_000_000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mi`
  if (a >= 1_000) return `${s}R$ ${(a / 1_000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mil`
  return `${s}R$ ${a.toLocaleString('pt-BR', { maximumFractionDigits: 0 })}`
}
function parseBR(s: string | number): number {
  if (typeof s === 'number') return s
  let t = (s || '').toString().trim().replace(/\s|R\$/g, '')
  if (t === '') return 0
  t = t.replace(/\./g, '').replace(',', '.')
  const n = parseFloat(t); return isNaN(n) ? 0 : n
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
const br = (iso: string) => (iso ? iso.split('-').reverse().join('/') : '—')
const normH = (h: unknown) => (h ?? '').toString().toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim()
/** Situação que conta no faturamento (autorizada). */
const autorizada = (s: string) => /emitid|autoriz/i.test(s)

interface NF { empresa: Empresa; numero: string; data: string; cliente: string; situacao: string; valor: number }

/** Reconhece a empresa pela ABA (MM-UNIFORMES = Simples, MM-COMPANY = RPA); senão usa o botão. */
function empresaDaAba(sheetName: string, fallback: Empresa): Empresa {
  const n = normH(sheetName)
  if (n.includes('UNIFORME')) return 'simples'
  if (n.includes('COMPANY')) return 'rpa'
  return fallback
}

/* ----------- leitor do relatório do Bling "Notas Fiscais Emitidas" -----------
 * Colunas: Número · Data emissão · Cliente · Situação · Valor. A última linha é
 * um "Total" (sem número) — ignorada por não ter número. Lê todas as abas. */
async function parseBlingNF(file: File, fallback: Empresa): Promise<NF[]> {
  const XLSX = await import('xlsx')
  const buf = await file.arrayBuffer()
  const wb = XLSX.read(new Uint8Array(buf), { type: 'array', cellDates: true })
  const out: NF[] = []
  for (const sn of wb.SheetNames) {
    const aoa = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[sn], { header: 1, raw: true, defval: '' })
    let hi = -1
    let col: Record<string, number> = {}
    for (let i = 0; i < Math.min(aoa.length, 12); i++) {
      const hs = (aoa[i] as unknown[]).map(normH)
      const iNum = hs.findIndex((h) => h.includes('NUMERO'))
      const iVal = hs.findIndex((h) => h.includes('VALOR'))
      if (iNum >= 0 && iVal >= 0) {
        hi = i
        col = {
          numero: iNum, valor: iVal,
          data: hs.findIndex((h) => h.includes('EMISS') || h.includes('DATA')),
          cliente: hs.findIndex((h) => h.includes('CLIENTE')),
          situacao: hs.findIndex((h) => h.includes('SITUA')),
        }
        break
      }
    }
    if (hi < 0) continue
    const empresa = empresaDaAba(sn, fallback)
    const get = (row: unknown[], i: number) => (i >= 0 ? row[i] : '')
    for (let r = hi + 1; r < aoa.length; r++) {
      const row = aoa[r] as unknown[]
      if (!row) continue
      const numero = (get(row, col.numero) ?? '').toString().trim()
      if (!numero) continue // pula o rodapé "Total" e linhas vazias
      const vcell = get(row, col.valor)
      out.push({
        empresa,
        numero,
        data: toISO(get(row, col.data)),
        cliente: (get(row, col.cliente) ?? '').toString().trim(),
        situacao: (get(row, col.situacao) ?? '').toString().trim(),
        valor: typeof vcell === 'number' ? vcell : parseBR(vcell as string),
      })
    }
  }
  if (!out.length) throw new Error('nenhuma NF encontrada. Confira se é o relatório "Notas Fiscais Emitidas" do Bling (colunas Número, Data emissão, Cliente, Situação, Valor).')
  return out
}

/* ------------------------------ componentes base ------------------------------ */
function KpiChip({ cor, lbl, valor, foot }: { cor: string; lbl: string; valor: string; foot?: string }) {
  return (
    <div className="flex items-start gap-2.5 rounded-xl border border-line bg-surface px-3 py-2.5 shadow-card">
      <span className="mt-0.5 grid h-8 w-8 flex-none place-items-center rounded-lg" style={{ background: `color-mix(in srgb, ${cor} 16%, white)` }}>
        <span className="h-2.5 w-2.5 rounded-full" style={{ background: cor }} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[10px] font-bold uppercase tracking-wider text-muted">{lbl}</div>
        <div className="mt-0.5 text-[17px] font-extrabold leading-tight tabular-nums text-ink">{valor}</div>
        {foot && <div className="truncate text-[10px] text-muted">{foot}</div>}
      </div>
    </div>
  )
}
function Tile({ titulo, className, children }: { titulo: string; className?: string; children: ReactNode }) {
  return (
    <div className={`flex min-h-0 flex-col rounded-xl border border-line bg-surface p-3 shadow-card ${className ?? ''}`}>
      <h3 className="mb-1.5 flex-none text-[12px] font-bold text-ink">{titulo}</h3>
      <div className="relative min-h-0 flex-1">{children}</div>
    </div>
  )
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
function useMedido() {
  const ref = useRef<HTMLDivElement>(null)
  const [dim, setDim] = useState({ w: 600, h: 220 })
  useLayoutEffect(() => {
    const el = ref.current; if (!el) return
    const u = () => setDim({ w: Math.max(240, el.clientWidth), h: Math.max(120, el.clientHeight) })
    u(); const raf = requestAnimationFrame(u)
    const ro = new ResizeObserver(u); ro.observe(el)
    return () => { cancelAnimationFrame(raf); ro.disconnect() }
  }, [])
  return { ref, dim }
}

/* --------------------------------- gráficos --------------------------------- */
function BarrasMes({ serie }: { serie: { label: string; valor: number }[] }) {
  const { ref, dim } = useMedido()
  const { w: W, h: H } = dim
  const PADL = 48, PADR = 10, PADT = 10, PADB = 22
  const n = serie.length
  const max = Math.max(1, ...serie.map((p) => p.valor))
  const bw = n ? (W - PADL - PADR) / n : 0
  const y = (v: number) => PADT + (1 - v / max) * (H - PADT - PADB)
  const ticks = 3
  return (
    <div ref={ref} className="h-full w-full">
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} style={{ display: 'block' }}>
        {Array.from({ length: ticks + 1 }, (_, i) => {
          const v = (max * i) / ticks
          return <g key={i}><line x1={PADL} x2={W - PADR} y1={y(v)} y2={y(v)} stroke="#ececec" /><text x={PADL - 6} y={y(v) + 3} textAnchor="end" fontSize={10} fill="#888">{fmtCompacto(v)}</text></g>
        })}
        {serie.map((p, i) => {
          const x = PADL + i * bw, top = y(p.valor)
          return (
            <g key={i}>
              <rect x={x + bw * 0.15} y={top} width={bw * 0.7} height={Math.max(0, H - PADB - top)} rx={2} fill={COR_TOTAL} opacity={0.9}><title>{`${p.label}\n${reais(p.valor)}`}</title></rect>
              <text x={x + bw / 2} y={H - 6} textAnchor="middle" fontSize={10} fill="#666">{p.label}</text>
            </g>
          )
        })}
      </svg>
    </div>
  )
}

function DonutEmpresa({ itens }: { itens: { nome: string; valor: number; cor: string }[] }) {
  const total = itens.reduce((s, i) => s + i.valor, 0)
  if (!total) return <p className="grid h-full place-items-center text-sm text-muted">Sem faturamento no período.</p>
  const size = 200, cxy = 100, r = 66, sw = 26, C = 2 * Math.PI * r
  let off = 0
  const segs = itens.filter((d) => d.valor > 0).map((d, i) => {
    const len = (d.valor / total) * C
    const el = <circle key={i} cx={cxy} cy={cxy} r={r} fill="none" stroke={d.cor} strokeWidth={sw} strokeDasharray={`${len} ${C - len}`} strokeDashoffset={-off} transform={`rotate(-90 ${cxy} ${cxy})`}><title>{`${d.nome}\n${reais(d.valor)}\n${Math.round((d.valor / total) * 100)}%`}</title></circle>
    off += len; return el
  })
  return (
    <div className="flex h-full flex-col items-center gap-2">
      <div className="flex-none" style={{ height: 'min(60%, 200px)', aspectRatio: '1 / 1' }}>
        <svg viewBox={`0 0 ${size} ${size}`} width="100%" height="100%">
          {segs}
          <text x={cxy} y={cxy - 3} textAnchor="middle" fontSize={11} fill="#64748B">Faturamento</text>
          <text x={cxy} y={cxy + 14} textAnchor="middle" fontSize={14} fontWeight={700} fill={COR_TOTAL}>{fmtCompacto(total)}</text>
        </svg>
      </div>
      <div className="flex w-full flex-col gap-1">
        {itens.map((d, i) => (
          <div key={i} className="flex items-center gap-1.5 text-[11px]">
            <span className="inline-block h-2.5 w-2.5 flex-none rounded-sm" style={{ background: d.cor }} />
            <span className="min-w-0 flex-1 truncate text-ink">{d.nome}</span>
            <span className="flex-none font-semibold tabular-nums text-ink">{reais(d.valor)}</span>
            <span className="w-9 flex-none text-right tabular-nums text-muted">{total ? Math.round((d.valor / total) * 100) : 0}%</span>
          </div>
        ))}
      </div>
    </div>
  )
}

/** Ranking dos maiores clientes como LISTA (nº, nome, barra quente, valor, %). Preenche a altura. */
function RankingClientes({ itens, total }: { itens: { nome: string; valor: number }[]; total: number }) {
  if (!itens.length) return <p className="grid h-full place-items-center text-[12px] text-muted">Sem clientes no período.</p>
  const max = itens[0].valor || 1
  return (
    <div className="flex h-full flex-col">
      {itens.map((c, i) => (
        <div key={c.nome} className="flex min-h-0 flex-1 items-center gap-2 text-[11px]">
          <span className="w-4 flex-none text-right font-semibold tabular-nums text-muted">{i + 1}</span>
          <span className="w-[34%] flex-none truncate text-ink" title={c.nome}>{c.nome}</span>
          <div className="hidden h-3 flex-1 overflow-hidden rounded-full bg-paper sm:block">
            <div className="h-full rounded-full" style={{ width: `${(c.valor / max) * 100}%`, background: PAL_QUENTE[i % PAL_QUENTE.length], minWidth: 2 }} />
          </div>
          <span className="w-[78px] flex-none text-right font-semibold tabular-nums text-ink">{fmtCompacto(c.valor)}</span>
          <span className="w-9 flex-none text-right tabular-nums text-muted">{total ? Math.round((c.valor / total) * 100) : 0}%</span>
        </div>
      ))}
    </div>
  )
}

/* ------- painel de indicadores: mede a altura e cabe 100% na tela (sem scroll) ------- */
function PainelIndicadores({
  kpis, porMes, ranking, recalcKey,
}: {
  kpis: { total: number; n: number; ticket: number; simples: number; rpa: number }
  porMes: { label: string; valor: number }[]
  ranking: { nome: string; valor: number }[]
  recalcKey: string
}) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const [altura, setAltura] = useState<number | undefined>(undefined)
  useLayoutEffect(() => {
    let raf = 0
    function calc() {
      const el = wrapRef.current; if (!el) return
      const top = el.getBoundingClientRect().top
      const disponivel = window.innerHeight - top - 24
      setAltura(Math.max(430, Math.min(disponivel, window.innerHeight)))
    }
    calc()
    raf = requestAnimationFrame(calc)
    window.addEventListener('resize', calc)
    return () => { cancelAnimationFrame(raf); window.removeEventListener('resize', calc) }
  }, [recalcKey])

  const pct = (v: number) => (kpis.total ? `${Math.round((v / kpis.total) * 100)}% do total` : undefined)

  return (
    <div ref={wrapRef} style={{ height: altura, overflow: 'hidden' }} className="flex flex-col gap-2">
      <div className="grid flex-none grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
        <KpiChip cor={COR_TOTAL} lbl="Faturamento total" valor={reais(kpis.total)} foot={`${fmt0(kpis.n)} notas autorizadas`} />
        <KpiChip cor={COR_SIMPLES} lbl="Simples" valor={reais(kpis.simples)} foot={pct(kpis.simples)} />
        <KpiChip cor={COR_RPA} lbl="RPA" valor={reais(kpis.rpa)} foot={pct(kpis.rpa)} />
        <KpiChip cor={COR_NEUTRA} lbl="Ticket médio" valor={reais(kpis.ticket)} foot="por nota" />
        <KpiChip cor={COR_NEUTRA} lbl="Nº de notas" valor={fmt0(kpis.n)} foot="no período" />
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-12 grid-rows-2 gap-2">
        <Tile className="col-span-12 lg:col-span-5 lg:row-span-2" titulo="Faturamento por mês">
          {porMes.length ? <BarrasMes serie={porMes} /> : <p className="grid h-full place-items-center text-sm text-muted">Sem notas no período.</p>}
        </Tile>
        <Tile className="col-span-12 lg:col-span-3 lg:row-span-2" titulo="Por empresa">
          <DonutEmpresa itens={[{ nome: 'Simples', valor: kpis.simples, cor: COR_SIMPLES }, { nome: 'RPA', valor: kpis.rpa, cor: COR_RPA }]} />
        </Tile>
        <Tile className="col-span-12 lg:col-span-4 lg:row-span-2" titulo="Maiores clientes (top 10)">
          <RankingClientes itens={ranking} total={kpis.total} />
        </Tile>
      </div>
    </div>
  )
}

/* ============================== componente ============================== */
function FaturamentoView() {
  const { user, mode } = useAuth()
  const isAdmin = user?.role === 'admin'

  const [rows, setRows] = useState<NF[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [erro, setErro] = useState<string | null>(null)
  const [aviso, setAviso] = useState<string | null>(null)
  const fileSimplesRef = useRef<HTMLInputElement>(null)
  const fileRpaRef = useRef<HTMLInputElement>(null)

  const [aba, setAba] = useState<Aba>('indicadores')
  const [de, setDe] = useState('')
  const [ate, setAte] = useState('')
  const [empresaFiltro, setEmpresaFiltro] = useState<Empresa | 'todas'>('todas')
  const [painelAberto, setPainelAberto] = useState(false)

  const carregar = useCallback(async () => {
    setLoading(true); setErro(null)
    if (mode !== 'supabase' || !supabase) { setLoading(false); return }
    type L = { empresa: string; numero: string | null; data_emissao: string | null; cliente: string | null; situacao: string | null; valor: number | string | null }
    const res = await fetchAllRows<L>((from, to) =>
      supabase!.from('fin_faturamento_nf').select('empresa, numero, data_emissao, cliente, situacao, valor').order('data_emissao', { ascending: false }).order('id').range(from, to))
    if (res.error) { setErro('Não foi possível carregar o Faturamento. Verifique se a tabela foi criada (fin-faturamento-bling.sql).'); setLoading(false); return }
    setRows((res.data).map((r) => ({
      empresa: (r.empresa === 'simples' ? 'simples' : 'rpa') as Empresa,
      numero: (r.numero ?? '').toString(), data: (r.data_emissao ?? '').toString().slice(0, 10),
      cliente: (r.cliente ?? '').toString(), situacao: (r.situacao ?? '').toString(), valor: Number(r.valor) || 0,
    })))
    setLoading(false)
  }, [mode])
  useEffect(() => { carregar() }, [carregar])

  async function handleFile(file: File, fallbackEmpresa: Empresa) {
    setErro(null); setAviso(null); setBusy(true)
    try {
      const nfs = await parseBlingNF(file, fallbackEmpresa)
      const validas = nfs.filter((n) => autorizada(n.situacao))
      if (!validas.length) throw new Error('nenhuma nota autorizada (Emitida DANFE) no arquivo.')
      // Substitui CADA empresa presente no arquivo (reconhecida pela aba, senão o botão).
      const empresas = (['simples', 'rpa'] as Empresa[]).filter((e) => validas.some((n) => n.empresa === e))
      const resumo = empresas.map((e) => { const rs = validas.filter((n) => n.empresa === e); return { e, n: rs.length, total: rs.reduce((s, r) => s + r.valor, 0) } })
      const ok = window.confirm(
        `ATUALIZAR FATURAMENTO\n\nReconheci ${validas.length} notas autorizadas${nfs.length !== validas.length ? ` (ignorando ${nfs.length - validas.length} não autorizadas)` : ''}:\n` +
        resumo.map((r) => `• ${EMP_LABEL[r.e]}: ${r.n} notas — R$ ${fmt2(r.total)}`).join('\n') +
        `\n\nIsto substitui ${empresas.length > 1 ? 'as empresas acima' : `a empresa "${EMP_LABEL[empresas[0]]}"`}; as demais ficam intactas.\n\nDeseja continuar?`,
      )
      if (!ok) { setAviso('Atualização cancelada — a base atual foi mantida.'); setBusy(false); return }
      if (mode === 'supabase' && supabase) {
        for (const e of empresas) {
          const { error: eDel } = await supabase.from('fin_faturamento_nf').delete().eq('empresa', e)
          if (eDel) throw new Error(eDel.message)
          const payload = validas.filter((n) => n.empresa === e).map((n) => ({ empresa: e, numero: n.numero, data_emissao: n.data || null, cliente: n.cliente, situacao: n.situacao, valor: n.valor }))
          if (payload.length) { const { error } = await supabase.from('fin_faturamento_nf').insert(payload); if (error) throw new Error(error.message) }
        }
        await carregar()
      } else {
        setRows((prev) => [...prev.filter((r) => !empresas.includes(r.empresa)), ...validas])
      }
      setAviso(`Atualizado — ${resumo.map((r) => `${EMP_LABEL[r.e]}: ${r.n} notas (R$ ${fmt2(r.total)})`).join(' · ')}.`)
    } catch (e) {
      setErro(`Não consegui ler a planilha: ${(e as Error).message}`)
    } finally { setBusy(false) }
  }

  // só autorizadas + filtros de período/empresa
  const nfs = useMemo(() => rows.filter((r) =>
    autorizada(r.situacao) &&
    (empresaFiltro === 'todas' || r.empresa === empresaFiltro) &&
    (!de || (r.data && r.data >= de)) &&
    (!ate || (r.data && r.data <= ate)),
  ), [rows, empresaFiltro, de, ate])

  const kpis = useMemo(() => {
    const total = nfs.reduce((s, n) => s + n.valor, 0)
    const porEmp: Record<Empresa, number> = { simples: 0, rpa: 0 }
    for (const n of nfs) porEmp[n.empresa] += n.valor
    return { total, n: nfs.length, ticket: nfs.length ? total / nfs.length : 0, simples: porEmp.simples, rpa: porEmp.rpa }
  }, [nfs])

  const porMes = useMemo(() => {
    const m = new Map<string, number>()
    for (const n of nfs) { if (!n.data) continue; const k = n.data.slice(0, 7); m.set(k, (m.get(k) || 0) + n.valor) }
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([k, v]) => {
      const [y, mo] = k.split('-').map(Number); return { label: `${MESES[mo - 1]}/${String(y).slice(2)}`, valor: v }
    })
  }, [nfs])

  const ranking = useMemo(() => {
    const m = new Map<string, number>()
    for (const n of nfs) { const c = n.cliente || '(sem cliente)'; m.set(c, (m.get(c) || 0) + n.valor) }
    return [...m.entries()].map(([nome, valor]) => ({ nome, valor })).sort((a, b) => b.valor - a.valor).slice(0, 10)
  }, [nfs])

  const notasOrdenadas = useMemo(() => [...nfs].sort((a, b) => b.data.localeCompare(a.data) || b.valor - a.valor), [nfs])

  const filtrosAtivos = (empresaFiltro !== 'todas' ? 1 : 0) + ((de || ate) ? 1 : 0)
  const vazio = !loading && rows.length === 0
  const recalcKey = `${aba}|${!!erro}|${!!aviso}|${de}|${ate}|${empresaFiltro}`

  const abas: { id: Aba; label: string }[] = [{ id: 'indicadores', label: 'Indicadores' }, { id: 'lista', label: 'Lista' }]
  const tabs = (
    <div className="flex items-center gap-0.5 rounded-lg bg-paper p-0.5">
      {abas.map((t) => (
        <button
          key={t.id}
          onClick={() => setAba(t.id)}
          className={`rounded-md px-3 py-1 text-[13px] font-semibold transition ${aba === t.id ? 'bg-ink text-white shadow-sm' : 'text-muted hover:text-ink'}`}
        >
          {t.label}
        </button>
      ))}
    </div>
  )

  if (loading) return <div className="grid place-items-center py-24 text-sm text-muted">Carregando faturamento…</div>

  return (
    <BarraModulo left={tabs}>
      <AcoesModulo><BotaoOpcoes onClick={() => setPainelAberto(true)} ativos={filtrosAtivos} /></AcoesModulo>
      <input ref={fileSimplesRef} type="file" accept=".xlsx,.xls" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) handleFile(f, 'simples'); e.target.value = '' }} />
      <input ref={fileRpaRef} type="file" accept=".xlsx,.xls" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) handleFile(f, 'rpa'); e.target.value = '' }} />

      {erro && <Alerta tipo="erro" texto={erro} onClose={() => setErro(null)} />}
      {aviso && <Alerta tipo="ok" texto={aviso} onClose={() => setAviso(null)} />}

      {vazio ? (
        <div className="grid place-items-center gap-2 rounded-2xl border border-dashed border-line bg-surface/60 px-6 py-16 text-center">
          <p className="font-serif text-lg text-ink">O faturamento ainda não foi carregado.</p>
          <p className="max-w-md text-sm text-muted">
            {isAdmin ? 'Abra Opções → Atualizar base e suba o relatório de Notas Fiscais Emitidas do Bling de cada empresa (Simples e RPA).'
              : 'Assim que um administrador subir as bases do Bling, os indicadores aparecerão aqui.'}
          </p>
        </div>
      ) : aba === 'indicadores' ? (
        <PainelIndicadores kpis={kpis} porMes={porMes} ranking={ranking} recalcKey={recalcKey} />
      ) : (
        <div className="overflow-x-auto rounded-xl border border-line bg-surface shadow-card">
          <table className="w-full text-left text-[12px]">
            <thead>
              <tr className="border-b border-line text-[11px] uppercase tracking-wide text-muted">
                <th className="px-3 py-2 font-semibold">Empresa</th>
                <th className="px-3 py-2 font-semibold">Nº NF</th>
                <th className="px-3 py-2 font-semibold">Emissão</th>
                <th className="px-3 py-2 font-semibold">Cliente</th>
                <th className="px-3 py-2 text-right font-semibold">Valor</th>
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {notasOrdenadas.slice(0, 500).map((n, i) => (
                <tr key={i} className="border-b border-line/60 last:border-0 hover:bg-paper/50">
                  <td className="px-3 py-1.5"><span className="rounded-full px-2 py-0.5 text-[11px] font-semibold" style={{ background: n.empresa === 'rpa' ? '#ffece0' : '#d7f5ec', color: n.empresa === 'rpa' ? '#9a3412' : '#0f766e' }}>{EMP_LABEL[n.empresa]}</span></td>
                  <td className="px-3 py-1.5 text-muted">{n.numero}</td>
                  <td className="px-3 py-1.5 text-ink">{br(n.data)}</td>
                  <td className="px-3 py-1.5 max-w-[320px] truncate text-ink" title={n.cliente}>{n.cliente || '—'}</td>
                  <td className="px-3 py-1.5 text-right font-semibold text-ink">{fmt2(n.valor)}</td>
                </tr>
              ))}
              {notasOrdenadas.length === 0 && <tr><td colSpan={5} className="px-3 py-8 text-center text-muted">Nenhuma nota com esses filtros.</td></tr>}
            </tbody>
          </table>
          {notasOrdenadas.length > 500 && <p className="px-3 py-2 text-center text-[12px] text-muted">Mostrando as 500 mais recentes de {fmt0(notasOrdenadas.length)} notas.</p>}
        </div>
      )}

      <PainelOpcoes aberto={painelAberto} onClose={() => setPainelAberto(false)}>
        {!vazio && (
          <SecaoPainel titulo="Filtros">
            <div>
              <p className="mb-1.5 text-[12px] font-medium text-muted">Período (emissão)</p>
              <div className="flex items-center gap-1.5">
                <input type="date" value={de} onChange={(e) => setDe(e.target.value)} className="rounded-md border border-line bg-white px-2 py-1.5 text-[13px] text-ink outline-none focus:border-ink/40" />
                <span className="text-[12px] text-muted">até</span>
                <input type="date" value={ate} onChange={(e) => setAte(e.target.value)} className="rounded-md border border-line bg-white px-2 py-1.5 text-[13px] text-ink outline-none focus:border-ink/40" />
              </div>
              {(de || ate) && <button onClick={() => { setDe(''); setAte('') }} className="mt-1.5 text-[12px] font-semibold text-brand hover:underline">Todo o período</button>}
            </div>
            <div>
              <p className="mb-1.5 text-[12px] font-medium text-muted">Empresa</p>
              <select value={empresaFiltro} onChange={(e) => setEmpresaFiltro(e.target.value as Empresa | 'todas')} className="w-full rounded-md border border-line bg-white px-2 py-1.5 text-[13px] text-ink outline-none focus:border-ink/40">
                <option value="todas">Todas</option>
                <option value="simples">Simples</option>
                <option value="rpa">RPA</option>
              </select>
            </div>
          </SecaoPainel>
        )}
        {isAdmin && (
          <SecaoPainel titulo="Atualizar base (Bling · NF emitidas)">
            <button onClick={() => fileSimplesRef.current?.click()} disabled={busy} style={{ color: COR_SIMPLES }} className="w-full rounded-lg border border-line bg-surface px-3 py-2.5 text-[13px] font-bold shadow-card transition hover:bg-paper disabled:opacity-50" title="Suba o relatório de NF emitidas do Bling: o arquivo só do Simples OU o combinado com as 2 abas (reconhece a empresa pela aba).">{busy ? 'Processando…' : '↑ Base do Simples'}</button>
            <button onClick={() => fileRpaRef.current?.click()} disabled={busy} style={{ color: COR_RPA }} className="w-full rounded-lg border border-line bg-surface px-3 py-2.5 text-[13px] font-bold shadow-card transition hover:bg-paper disabled:opacity-50" title="Suba o relatório de NF emitidas do Bling: o arquivo só do RPA OU o combinado com as 2 abas (reconhece a empresa pela aba).">{busy ? 'Processando…' : '↑ Base do RPA'}</button>
            <GuiaUpload {...GUIA_FATURAMENTO_BLING} className="w-full justify-center" />
          </SecaoPainel>
        )}
      </PainelOpcoes>
    </BarraModulo>
  )
}

/* ------- entrada do módulo (registrada no registry como faturamento-bling) ------- */
export function FaturamentoBling() {
  return <FaturamentoView />
}
