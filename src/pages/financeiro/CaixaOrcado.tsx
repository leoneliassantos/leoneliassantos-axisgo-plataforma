import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { supabase, fetchAllRows } from '../../lib/supabase'
import { useAuth } from '../../auth/AuthContext'
import { GuiaUpload } from '../../components/GuiaUpload'
import { GUIA_CAIXA_ORCADO_OMIE } from '../../components/guiasUpload'
import { FiltrosToggle } from '../../components/FiltrosToggle'
import { resolveColor, resolvePalette } from '../../lib/chartPalette'

/* ==================================================================== *
 *  Fluxo de Caixa ORÇADO — Kanudos
 *  Alimentado pelo Omie, em DUAS bases independentes exportadas em aberto:
 *    • "Contas a Receber" → entradas   • "Contas a Pagar" → saídas
 *  Cada base é subida SEPARADAMENTE e substitui só o seu lado (função
 *  fin_orcado_replace por tipo). Tabelas no Supabase da Kanudos:
 *  fin_orcado_titulos, fin_orcado_abertura, fin_orcado_categoria_map.
 *  Leitura: autenticado; escrita (upload/saldo/de-para): só admin.
 *  Módulo optIn (VITE_MODULES_EXTRA="caixa-orcado") — isolado dos demais.
 * ==================================================================== */

type Gran = 'dia' | 'semana' | 'mes'
type Tipo = 'entrada' | 'saida'

const MESES = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez']
const SEM_CAT = 'Sem categoria'
const COR_IN = '#15803d'   // entradas (verde)
const COR_OUT = '#b91c1c'  // saídas (vermelho)
const COR_PROJECAO = resolveColor('VITE_CHART_POSITIVO', 'rgb(var(--brand))')

/* ------------------------------- utils ------------------------------- */
const pad2 = (n: number) => `${n < 10 ? '0' : ''}${n}`
function fmt2(v: number): string {
  return v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}
function fmt0(v: number): string {
  return Math.round(v).toLocaleString('pt-BR', { maximumFractionDigits: 0 })
}
function reais(v: number): string {
  return `R$ ${fmt2(v)}`
}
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
// Omie exporta datas como SERIAL do Excel (ex.: 46308). Também cobre dd/mm/aaaa e aaaa-mm-dd.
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
// normaliza cabeçalho: upper + sem acento + espaços colapsados
const normHeader = (h: unknown) => (h ?? '').toString().toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim()
function hojeISO(): string {
  const d = new Date()
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}
function bucket(iso: string, g: Gran): { key: string; label: string } {
  const [y, mo, d] = iso.split('-').map(Number)
  if (g === 'mes') return { key: `${y}-${pad2(mo)}`, label: `${MESES[mo - 1]}/${String(y).slice(2)}` }
  if (g === 'dia') return { key: iso, label: `${pad2(d)}/${pad2(mo)}` }
  const dt = new Date(y, mo - 1, d)
  const dow = (dt.getDay() + 6) % 7
  const st = new Date(y, mo - 1, d - dow)
  return { key: `${st.getFullYear()}-${pad2(st.getMonth() + 1)}-${pad2(st.getDate())}`, label: `${pad2(st.getDate())}/${pad2(st.getMonth() + 1)}` }
}

/* ---------------- parser das 2 planilhas do Omie ---------------- *
 * Robusto por NOME de cabeçalho (nunca por letra fixa) — os dois arquivos têm
 * layouts diferentes: "A pagar" tem cabeçalho na linha 1 e valor em "A Pagar";
 * "A receber" tem título na linha 1, cabeçalho na linha 2, coluna Boleto extra
 * e valor em "A Receber". As colunas A/B/C são "Minha Empresa (…)" e NÃO são o
 * participante — por isso o match é EXATO e exclui "MINHA EMPRESA". O tipo
 * (entrada/saida) vem do botão, não do arquivo. */
interface OmieRow {
  tipo: Tipo
  previsao: string      // 'YYYY-MM-DD' | ''
  vencimento: string    // 'YYYY-MM-DD' | ''
  emissao: string
  participante: string
  cnpj: string
  tags: string
  categoriaOmie: string // categoria crua do Omie (liga no de-para)
  conta: string
  notaFiscal: string
  parcela: string
  documento: string
  numero: string
  boleto: string
  pedido: string
  origem: string
  valorConta: number
  valorLiquido: number
  valor: number         // valor em aberto (SEMPRE positivo; o tipo define o sinal na UI)
}

async function parseOmieFile(file: File, tipo: Tipo): Promise<OmieRow[]> {
  const XLSX = await import('xlsx')
  const buf = await file.arrayBuffer()
  const wb = XLSX.read(new Uint8Array(buf), { type: 'array', raw: true })
  const out: OmieRow[] = []

  for (const sheetName of wb.SheetNames) {
    const ws = wb.Sheets[sheetName]
    const aoa = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: true, defval: '' })
    if (!aoa.length) continue

    // Cabeçalho = a 1ª linha (entre as primeiras) que tenha Previsão + Vencimento + Categoria.
    let hi = -1
    let hs: string[] = []
    for (let i = 0; i < Math.min(aoa.length, 8); i++) {
      const c = (aoa[i] as unknown[]).map(normHeader)
      const has = (t: string) => c.some((h) => h.includes(t))
      if (has('PREVISAO') && has('VENCIMENTO') && has('CATEGORIA')) { hi = i; hs = c; break }
    }
    if (hi < 0) continue

    const exact = (name: string) => hs.findIndex((h) => h === name && !h.includes('MINHA EMPRESA'))
    const incl = (t: string) => hs.findIndex((h) => h.includes(t))
    const col = {
      participante: exact('RAZAO SOCIAL'),
      cnpj: exact('CNPJ/CPF'),
      previsao: exact('PREVISAO'),
      vencimento: incl('VENCIMENTO'),      // 1ª ocorrência (há uma coluna "Vencimento" repetida no fim do "A pagar")
      emissao: exact('EMISSAO'),
      categoria: exact('CATEGORIA'),
      conta: exact('CONTA CORRENTE'),
      nf: exact('NOTA FISCAL'),
      parcela: exact('PARCELA'),
      documento: exact('DOCUMENTO'),
      numero: exact('NUMERO'),
      boleto: exact('BOLETO'),
      tags: exact('TAGS'),
      pedido: incl('PEDIDO'),
      origem: exact('ORIGEM'),
      valorConta: exact('VALOR DA CONTA'),
      valorLiquido: exact('VALOR LIQUIDO'),
      // valor em aberto: o cabeçalho (mais à direita) que começa com "A Pagar"/"A Receber".
      valor: (() => { for (let j = hs.length - 1; j >= 0; j--) if (hs[j].startsWith('A PAGAR') || hs[j].startsWith('A RECEBER')) return j; return -1 })(),
    }

    const txt = (row: unknown[], i: number) => (i >= 0 ? (row[i] ?? '').toString().trim() : '')
    const num = (row: unknown[], i: number) => { if (i < 0) return 0; const c = row[i]; return typeof c === 'number' ? c : parseBR((c ?? '') as string) }

    for (let r = hi + 1; r < aoa.length; r++) {
      const row = aoa[r] as unknown[]
      if (!row) continue
      const previsao = toISO(row[col.previsao])
      const vencimento = toISO(row[col.vencimento])
      // Sem NENHUMA data válida ⇒ é o cabeçalho duplicado (no "A pagar") ou a linha de subtotal ⇒ pula.
      if (!previsao && !vencimento) continue
      const participante = txt(row, col.participante)
      if (!participante) continue
      out.push({
        tipo,
        previsao, vencimento,
        emissao: toISO(row[col.emissao]),
        participante,
        cnpj: txt(row, col.cnpj),
        tags: txt(row, col.tags),
        categoriaOmie: txt(row, col.categoria),
        conta: txt(row, col.conta),
        notaFiscal: txt(row, col.nf),
        parcela: txt(row, col.parcela),
        documento: txt(row, col.documento),
        numero: txt(row, col.numero),
        boleto: txt(row, col.boleto),
        pedido: txt(row, col.pedido),
        origem: txt(row, col.origem),
        valorConta: num(row, col.valorConta),
        valorLiquido: num(row, col.valorLiquido),
        valor: Math.abs(num(row, col.valor)),
      })
    }
  }
  if (!out.length) throw new Error('nenhum título válido encontrado. Confira se é o Excel do Omie exportado em aberto (colunas Previsão, Vencimento, Categoria, Razão Social e "A Pagar"/"A Receber").')
  return out
}

/* linha do título já no formato de tela (lida do banco ou do parser). */
interface TituloOrcado extends OmieRow {
  categoria: string     // resolvida pelo de-para (saídas); '' nas entradas
  dataProj: string      // data da projeção: previsão reagendada → previsão → vencimento
  dataNatural: string   // data original do Omie (previsão||vencimento), antes de reagendar
  chave: string         // chave de negócio estável (casa com reagendamentos entre re-uploads)
  reagendado: boolean   // true = a data foi movida manualmente pelo admin
}

/* Chave de negócio ESTÁVEL de um título do Omie — computada IDÊNTICA aqui e no
 * banco (ver fin-orcado-reagendamento.sql). Permite reconhecer o mesmo título
 * depois de um re-upload (que apaga/recria a base). Risco de empate: títulos que
 * compartilham tipo+cnpj+documento+numero+parcela caem na mesma chave e são
 * reagendados juntos — ver nota no relatório. */
function chaveNegocio(tipo: Tipo, cnpj: string, documento: string, numero: string, parcela: string): string {
  const t = (s: string) => (s || '').trim()
  return [tipo, t(cnpj).toLowerCase(), t(documento), t(numero), t(parcela)].join('|')
}

/* Reagendamento manual (admin) — persiste a data nova de um título. */
interface Reagendamento {
  chave: string
  tipo: Tipo
  razaoSocial: string
  documento: string
  numero: string
  parcela: string
  valor: number
  dataOriginal: string
  dataNova: string
  motivo: string
  usuario: string
  criadoEm: string
  aplicado: boolean   // persistido (reconciliação do banco); a tela recalcula "ao vivo" na carga
}

function resolverCategoria(categoriaOmie: string, catMap: Record<string, string>): string {
  const destino = (catMap[categoriaOmie] || '').trim()
  return destino || categoriaOmie || SEM_CAT
}
function montarTitulo(r: OmieRow, catMap: Record<string, string>, reagMap?: Map<string, Reagendamento>): TituloOrcado {
  const dataNatural = r.previsao || r.vencimento
  const chave = chaveNegocio(r.tipo, r.cnpj, r.documento, r.numero, r.parcela)
  const reag = reagMap?.get(chave)
  return {
    ...r,
    categoria: r.tipo === 'saida' ? resolverCategoria(r.categoriaOmie, catMap) : '',
    dataNatural,
    chave,
    reagendado: !!reag,
    // reagendado → usa a data nova (sai de Atrasado se for futura); senão a data natural.
    dataProj: reag ? reag.dataNova : dataNatural,
  }
}
function payloadDe(r: OmieRow) {
  return {
    previsao: r.previsao || null, vencimento: r.vencimento || null, emissao: r.emissao || null,
    razao_social: r.participante, cnpj_cpf: r.cnpj, tags: r.tags, categoria: r.categoriaOmie,
    conta_corrente: r.conta, nota_fiscal: r.notaFiscal, parcela: r.parcela, documento: r.documento,
    numero: r.numero, boleto: r.boleto, pedido_venda: r.pedido, origem: r.origem,
    valor_conta: r.valorConta, valor_liquido: r.valorLiquido, valor_aberto: r.valor,
  }
}

/* ============================ componentes base ============================ */
const HDR = '#f1f0ec', WHITE = '#ffffff', BG_IN = '#e9f7ef', BG_OUT = '#fdecec', BG_SLD = '#eef1f6'
function ValCell({ v, bold, color, onClick }: { v: number; bold?: boolean; color?: string; onClick?: () => void }) {
  if (Number.isNaN(v)) return <td className="whitespace-nowrap px-4 py-2 text-right tabular-nums" style={{ color: '#c3c0bb' }} title="A coluna Atrasado é só para visualizar os vencidos; não entra no saldo.">—</td>
  const zerado = Math.abs(v) < 0.005
  const clicavel = !!onClick && !zerado
  return (
    <td
      className={`whitespace-nowrap px-4 py-2 text-right tabular-nums ${clicavel ? 'cursor-pointer underline decoration-dotted decoration-line underline-offset-2 hover:bg-paper hover:decoration-ink' : ''}`}
      style={{ fontWeight: bold ? 700 : 400, color: zerado ? '#c3c0bb' : color }}
      onClick={clicavel ? onClick : undefined}
      title={clicavel ? 'Clique para ver a composição deste valor' : undefined}
    >{`R$ ${fmt2(v)}`}</td>
  )
}
function LinhaFluxo({ label, children, bg, bold, indent, sub, chevron, open, onToggle }: {
  label: string; children: ReactNode; bg?: string; bold?: boolean; indent?: 1 | 2; sub?: boolean; chevron?: boolean; open?: boolean; onToggle?: () => void
}) {
  const bgc = bg ?? WHITE
  const padLeft = indent === 2 ? 40 : indent === 1 ? 26 : 14
  return (
    <tr style={{ background: bgc }} className="border-b border-line/60">
      <td className="sticky left-0 z-10 whitespace-nowrap py-2 pr-4 text-left"
        style={{ background: bgc, paddingLeft: padLeft, fontWeight: bold ? 700 : sub ? 400 : 500, color: sub ? '#8a8078' : '#241f1a', fontSize: sub ? 11.5 : undefined }}>
        {chevron && <button onClick={onToggle} className="mr-1.5 inline-block w-2.5 text-muted">{open ? '▾' : '▸'}</button>}
        {label}
      </td>
      {children}
    </tr>
  )
}
function Overlay({ children, onClose, wide }: { children: ReactNode; onClose: () => void; wide?: boolean }) {
  return (
    <div className="fixed inset-0 z-[80] grid place-items-center bg-black/40 p-4" onClick={onClose}>
      <div className={`w-full ${wide ? 'max-w-2xl' : 'max-w-sm'} rounded-2xl bg-white p-5 shadow-2xl`} onClick={(e) => e.stopPropagation()}>
        {children}
      </div>
    </div>
  )
}
function Toggle<T extends string>({ valor, set, ops }: { valor: T; set: (v: T) => void; ops: [T, string][] }) {
  return (
    <div className="inline-flex overflow-hidden rounded-md border border-line">
      {ops.map(([v, txt]) => (
        <button key={v} onClick={() => set(v)} className={`px-2.5 py-1 text-[11px] font-semibold transition ${valor === v ? 'bg-ink text-white' : 'bg-white text-muted hover:bg-paper'}`}>{txt}</button>
      ))}
    </div>
  )
}
function DateIn({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return <input type="date" value={value} onChange={(e) => onChange(e.target.value)} className="rounded-md border border-line bg-white px-2 py-1 text-[12px] font-semibold text-ink outline-none focus:border-ink/40" />
}
function MultiSelect({ label, opcoes, value, onChange }: { label: string; opcoes: string[]; value: Set<string> | null; onChange: (s: Set<string> | null) => void }) {
  const [open, setOpen] = useState(false)
  const isAll = value === null
  const has = (c: string) => isAll || value!.has(c)
  const count = isAll ? opcoes.length : value!.size
  function toggle(c: string) {
    const base = isAll ? new Set(opcoes) : new Set(value!)
    if (base.has(c)) base.delete(c); else base.add(c)
    onChange(base.size === opcoes.length ? null : base)
  }
  return (
    <div className="relative text-[12px]">
      <button onClick={() => setOpen((o) => !o)} className="flex items-center gap-1.5 rounded-md border border-line bg-white px-2.5 py-1 font-medium text-ink transition hover:bg-paper">
        <span className="text-muted">{label}</span><b>{isAll ? 'Todos' : `${count}/${opcoes.length}`}</b><span className="text-[9px] text-muted">▼</span>
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div className="absolute left-0 top-8 z-50 max-h-[340px] w-60 overflow-auto rounded-lg border border-line bg-white p-2 shadow-xl">
            <div className="mb-1 flex gap-2 border-b border-line pb-1.5">
              <button className="rounded px-2 py-0.5 text-[11px] font-semibold text-ink hover:bg-paper" onClick={() => onChange(null)}>Todos</button>
              <button className="rounded px-2 py-0.5 text-[11px] font-semibold text-muted hover:bg-paper" onClick={() => onChange(new Set())}>Nenhum</button>
            </div>
            {opcoes.map((c) => (
              <label key={c} className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 hover:bg-paper">
                <input type="checkbox" checked={has(c)} onChange={() => toggle(c)} className="accent-ink" />
                <span className="truncate">{c}</span>
              </label>
            ))}
          </div>
        </>
      )}
    </div>
  )
}
function Kpi({ lbl, valor, foot, tip, cor }: { lbl: string; valor: string; foot?: string; tip: string; cor?: string }) {
  return (
    <div className="rounded-xl border border-line bg-surface p-3.5 shadow-card">
      <div className="flex items-center gap-1"><span className="text-[11px] font-semibold uppercase tracking-wide text-muted">{lbl}</span><Info tip={tip} /></div>
      <div className="mt-1 text-[20px] font-bold tabular-nums" style={{ color: cor ?? '#1b1815' }}>{valor}</div>
      {foot && <div className="mt-0.5 text-[11px] text-muted">{foot}</div>}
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
function Info({ tip }: { tip: string }) {
  return (
    <span title={tip} className="ml-0.5 inline-grid h-3.5 w-3.5 cursor-help place-items-center rounded-full border border-ink/30 align-middle text-[9px] font-bold text-muted">i</span>
  )
}

/* ================================================================== *
 *  ORÇADO — contas a pagar/receber em aberto (Omie). Vencimento/Previsão
 *  antes da data de abertura vira "Atrasado" (só visual, fora do saldo).
 * ================================================================== */
type ViewOrc = 'fluxo' | 'indicadores' | 'titulos' | 'reagendados'

function addMesesISO(iso: string, n: number): string {
  const [y, m, d] = iso.split('-').map(Number)
  const dt = new Date(y, m - 1 + n, 1)
  const dias = new Date(dt.getFullYear(), dt.getMonth() + 1, 0).getDate()
  return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(Math.min(d || 1, dias))}`
}

function OrcadoView() {
  const { user, mode } = useAuth()
  const isAdmin = user?.role === 'admin'
  const hoje = useMemo(() => hojeISO(), [])
  const horizontePadrao = useMemo(() => addMesesISO(hoje, 6), [hoje])

  const [rows, setRows] = useState<TituloOrcado[]>([])
  const [reagendamentos, setReagendamentos] = useState<Reagendamento[]>([])
  const [catMap, setCatMap] = useState<Record<string, string>>({})
  const [aberturaValor, setAberturaValor] = useState(0)
  const [aberturaData, setAberturaData] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [erro, setErro] = useState<string | null>(null)
  const [aviso, setAviso] = useState<string | null>(null)
  const fileEntradaRef = useRef<HTMLInputElement>(null)
  const fileSaidaRef = useRef<HTMLInputElement>(null)

  const [view, setView] = useState<ViewOrc>('fluxo')
  const [gran, setGran] = useState<Gran>('mes')
  const [de, setDe] = useState('')
  const [ate, setAte] = useState('')
  const [selOrigem, setSelOrigem] = useState<Set<string> | null>(null)
  const [selCat, setSelCat] = useState<Set<string> | null>(null)
  const [editCat, setEditCat] = useState(false)
  const [editAbertura, setEditAbertura] = useState(false)
  const [filtrosAbertos, setFiltrosAbertos] = useState(true)
  const [comp, setComp] = useState<CompOrc | null>(null)
  const [reagendando, setReagendando] = useState<TituloOrcado | null>(null)

  useEffect(() => { setDe((prev) => prev || hoje) }, [hoje])
  useEffect(() => { setAte((prev) => prev || horizontePadrao) }, [horizontePadrao])
  useEffect(() => { setAberturaData((prev) => prev || hoje) }, [hoje])

  const carregar = useCallback(async () => {
    setLoading(true); setErro(null)
    if (mode !== 'supabase' || !supabase) { setLoading(false); return }

    // de-para primeiro (para resolver a categoria das saídas ao montar as linhas).
    const cm: Record<string, string> = {}
    const rcat = await supabase.from('fin_orcado_categoria_map').select('categoria_omie, categoria')
    if (!rcat.error && rcat.data) for (const c of rcat.data as { categoria_omie: string; categoria: string | null }[]) {
      if (c.categoria_omie) cm[c.categoria_omie] = (c.categoria ?? '').trim()
    }
    setCatMap(cm)

    const rab = await supabase.from('fin_orcado_abertura').select('data_base, saldo').eq('id', 1).maybeSingle()
    if (!rab.error && rab.data) {
      const a = rab.data as { data_base: string | null; saldo: number | string | null }
      setAberturaValor(Number(a.saldo) || 0)
      if (a.data_base) setAberturaData((a.data_base ?? '').slice(0, 10))
    }

    // Reagendamentos manuais (sobrescrevem a data de projeção, casando pela chave de negócio).
    const reagMap = new Map<string, Reagendamento>()
    const reagLista: Reagendamento[] = []
    const rreag = await supabase.from('fin_orcado_reagendamentos').select('*')
    if (!rreag.error && rreag.data) {
      type R = {
        chave: string; tipo: string | null; razao_social: string | null; documento: string | null; numero: string | null
        parcela: string | null; valor: number | string | null; data_original: string | null; data_nova: string | null
        motivo: string | null; usuario: string | null; criado_em: string | null; aplicado: boolean | null
      }
      for (const x of rreag.data as R[]) {
        const r: Reagendamento = {
          chave: x.chave, tipo: (x.tipo ?? '') === 'entrada' ? 'entrada' : 'saida',
          razaoSocial: (x.razao_social ?? '').toString(), documento: (x.documento ?? '').toString(),
          numero: (x.numero ?? '').toString(), parcela: (x.parcela ?? '').toString(),
          valor: Math.abs(Number(x.valor) || 0), dataOriginal: (x.data_original ?? '').toString().slice(0, 10),
          dataNova: (x.data_nova ?? '').toString().slice(0, 10), motivo: (x.motivo ?? '').toString(),
          usuario: (x.usuario ?? '').toString(), criadoEm: (x.criado_em ?? '').toString(), aplicado: !!x.aplicado,
        }
        reagMap.set(r.chave, r); reagLista.push(r)
      }
    }
    setReagendamentos(reagLista)

    type L = {
      tipo: string | null; previsao: string | null; vencimento: string | null; emissao: string | null
      razao_social: string | null; cnpj_cpf: string | null; tags: string | null; categoria: string | null
      conta_corrente: string | null; nota_fiscal: string | null; parcela: string | null; documento: string | null
      numero: string | null; boleto: string | null; pedido_venda: string | null; origem: string | null
      valor_conta: number | string | null; valor_liquido: number | string | null; valor_aberto: number | string | null
    }
    const COLS = 'tipo, previsao, vencimento, emissao, razao_social, cnpj_cpf, tags, categoria, conta_corrente, nota_fiscal, parcela, documento, numero, boleto, pedido_venda, origem, valor_conta, valor_liquido, valor_aberto'
    const res = await fetchAllRows<L>((from, to) =>
      supabase!.from('fin_orcado_titulos').select(COLS).order('previsao', { nullsFirst: false }).order('id').range(from, to))
    if (res.error) {
      setErro('Não foi possível carregar o Orçado. Verifique se as tabelas foram criadas (fin-orcado.sql).')
      setLoading(false); return
    }

    const mapped: TituloOrcado[] = res.data.map((r) => montarTitulo({
      tipo: (r.tipo ?? '') === 'entrada' ? 'entrada' : 'saida',
      previsao: (r.previsao ?? '').toString().slice(0, 10),
      vencimento: (r.vencimento ?? '').toString().slice(0, 10),
      emissao: (r.emissao ?? '').toString().slice(0, 10),
      participante: (r.razao_social ?? '').toString().trim(),
      cnpj: (r.cnpj_cpf ?? '').toString().trim(),
      tags: (r.tags ?? '').toString().trim(),
      categoriaOmie: (r.categoria ?? '').toString().trim(),
      conta: (r.conta_corrente ?? '').toString().trim(),
      notaFiscal: (r.nota_fiscal ?? '').toString().trim(),
      parcela: (r.parcela ?? '').toString().trim(),
      documento: (r.documento ?? '').toString().trim(),
      numero: (r.numero ?? '').toString().trim(),
      boleto: (r.boleto ?? '').toString().trim(),
      pedido: (r.pedido_venda ?? '').toString().trim(),
      origem: (r.origem ?? '').toString().trim(),
      valorConta: Number(r.valor_conta) || 0,
      valorLiquido: Number(r.valor_liquido) || 0,
      valor: Math.abs(Number(r.valor_aberto) || 0),
    }, cm, reagMap))
    setRows(mapped)
    setLoading(false)
  }, [mode])

  // Reconcilia com o Omie: marca aplicado=true os reagendamentos cuja data nova já
  // bateu com a previsão atual do título (ou seja, o Omie já foi atualizado). Idempotente.
  const reconciliar = useCallback(async () => {
    if (mode !== 'supabase' || !supabase) return
    await supabase.rpc('fin_orcado_reconciliar')
  }, [mode])

  useEffect(() => { carregar() }, [carregar])

  const origensBase = useMemo(() => Array.from(new Set(rows.map((r) => r.origem || 'Recebimentos'))).sort(), [rows])
  const origemOk = useCallback((o: string) => selOrigem === null || selOrigem.has(o), [selOrigem])
  const categorias = useMemo(() => {
    const s = new Set<string>()
    for (const r of rows) if (r.tipo === 'saida') s.add(r.categoria || SEM_CAT)
    return Array.from(s).sort()
  }, [rows])

  /* ============ FLUXO: matriz (linhas = contas, colunas = Atrasado + períodos) ============ *
   * Eventos = títulos em aberto, posicionados pela PREVISÃO (reagendada, ou vencimento se
   * faltar). CORTE vencido × orçado = HOJE (dinâmico): data < hoje entra no bucket "Atrasado"
   * (só visual, fora do saldo). O saldo de abertura (valor) ainda seeda o saldo corrido. */
  const fluxo = useMemo(() => {
    const horizonte = ate || horizontePadrao
    const deFiltro = de || hoje
    type Ev = { date: string; valor: number; tipo: Tipo; canal: string; quem: string; categoria: string; atrasado: boolean; numero: string; item: string; t: TituloOrcado }
    const eventos: Ev[] = []
    for (const r of rows) {
      const canal = r.origem || 'Recebimentos'
      if (!origemOk(canal)) continue
      const date = r.dataProj
      if (!date) continue
      eventos.push({
        date, valor: r.valor, tipo: r.tipo, canal, quem: r.participante || '(sem nome)',
        categoria: r.tipo === 'saida' ? (r.categoria || SEM_CAT) : '', atrasado: date < hoje,
        numero: r.numero || r.documento || '', item: r.parcela || '', t: r,
      })
    }
    const catOk = (c: string) => selCat === null || selCat.has(c || SEM_CAT)
    const dentro = eventos.filter((e) => (e.atrasado || (e.date >= deFiltro && e.date <= horizonte)) && (e.tipo === 'entrada' || catOk(e.categoria)))

    const bset = new Map<string, string>()
    for (const e of dentro) {
      if (e.atrasado) { bset.set('__atrasado__', 'Atrasado'); continue }
      const b = bucket(e.date, gran); bset.set(b.key, b.label)
    }
    const cronologicas = Array.from(bset.keys()).filter((k) => k !== '__atrasado__').sort()
    const cols = [
      ...(bset.has('__atrasado__') ? [{ key: '__atrasado__', label: 'Atrasado' }] : []),
      ...cronologicas.map((key) => ({ key, label: bset.get(key)! })),
    ]
    const zero = () => { const o: Record<string, number> = {}; for (const c of cols) o[c.key] = 0; return o }
    const bucketKey = (e: Ev) => (e.atrasado ? '__atrasado__' : bucket(e.date, gran).key)

    const entMap = new Map<string, Record<string, number>>()
    const catAgg = new Map<string, { vals: Record<string, number>; forn: Map<string, { label: string; vals: Record<string, number> }> }>()
    for (const e of dentro) {
      const bk = bucketKey(e)
      if (e.tipo === 'entrada') {
        let m = entMap.get(e.canal); if (!m) { m = zero(); entMap.set(e.canal, m) }
        m[bk] += e.valor
      } else {
        const c = e.categoria || SEM_CAT
        let ce = catAgg.get(c); if (!ce) { ce = { vals: zero(), forn: new Map() }; catAgg.set(c, ce) }
        ce.vals[bk] += e.valor
        let f = ce.forn.get(e.quem); if (!f) { f = { label: e.quem, vals: zero() }; ce.forn.set(e.quem, f) }
        f.vals[bk] += e.valor
      }
    }
    const soma = (v: Record<string, number>) => cols.reduce((s, c) => s + v[c.key], 0)
    const entradaRows = Array.from(entMap.entries()).map(([nome, vals]) => ({ nome, vals, total: soma(vals) })).sort((a, b) => b.total - a.total)
    const despesaRows = Array.from(catAgg.entries()).map(([nome, e]) => ({
      nome, vals: e.vals, total: soma(e.vals),
      fornecedores: Array.from(e.forn.values()).map((f) => ({ nome: f.label, vals: f.vals, total: soma(f.vals) })).sort((a, b) => b.total - a.total),
    })).sort((a, b) => b.total - a.total)

    const totalEntradas = zero(), totalSaidas = zero(), fluxoOp = zero(), saldoInicial = zero(), saldoFinal = zero()
    let prev = aberturaValor
    for (const c of cols) {
      const te = entradaRows.reduce((s, r) => s + r.vals[c.key], 0)
      const ts = despesaRows.reduce((s, r) => s + r.vals[c.key], 0)
      totalEntradas[c.key] = te; totalSaidas[c.key] = ts; fluxoOp[c.key] = te - ts
      if (c.key === '__atrasado__') { saldoInicial[c.key] = NaN; saldoFinal[c.key] = NaN; continue }
      saldoInicial[c.key] = prev; saldoFinal[c.key] = prev + te - ts; prev = saldoFinal[c.key]
    }
    const eventosDet = dentro.map((e) => ({ colKey: bucketKey(e), tipo: e.tipo, canal: e.canal, categoria: e.categoria || SEM_CAT, quem: e.quem, date: e.date, valor: e.valor, numero: e.numero, item: e.item, t: e.t }))
    return { cols, entradaRows, despesaRows, totalEntradas, totalSaidas, fluxoOp, saldoInicial, saldoFinal, eventos: eventosDet }
  }, [rows, de, ate, horizontePadrao, gran, origemOk, selCat, aberturaValor, hoje])

  // Mapa chave→reagendamento (para re-montar linhas em memória sem perder o reagendado).
  const reagMapState = useMemo(() => new Map(reagendamentos.map((r) => [r.chave, r])), [reagendamentos])

  const kpis = useMemo(() => {
    const atrasadoRec = fluxo.entradaRows.reduce((s, r) => s + (r.vals['__atrasado__'] || 0), 0)
    const atrasadoPag = fluxo.despesaRows.reduce((s, r) => s + (r.vals['__atrasado__'] || 0), 0)
    const futCols = fluxo.cols.filter((c) => c.key !== '__atrasado__')
    const futEntradas = futCols.reduce((s, c) => s + fluxo.totalEntradas[c.key], 0)
    const futSaidas = futCols.reduce((s, c) => s + fluxo.totalSaidas[c.key], 0)
    return { atrasadoRec, atrasadoPag, futEntradas, futSaidas }
  }, [fluxo])

  /* ================= TÍTULOS (lista) ================= */
  const titulosFiltrados = useMemo(() => {
    const horizonte = ate || horizontePadrao
    const deFiltro = de || hoje
    const catOk = (c: string) => selCat === null || selCat.has(c || SEM_CAT)
    return rows
      .filter((r) => origemOk(r.origem || 'Recebimentos'))
      .filter((r) => r.tipo === 'entrada' || catOk(r.categoria))
      .filter((r) => (r.dataProj && r.dataProj < hoje) || (r.dataProj >= deFiltro && r.dataProj <= horizonte))
      .sort((a, b) => a.dataProj.localeCompare(b.dataProj))
  }, [rows, selCat, origemOk, de, ate, horizontePadrao, hoje])

  /* ---------- ações admin ---------- */
  async function handleUpload(file: File, tipo: Tipo) {
    setErro(null); setAviso(null); setBusy(true)
    const titulo = tipo === 'entrada' ? 'ENTRADAS (A Receber)' : 'SAÍDAS (A Pagar)'
    try {
      const novo = await parseOmieFile(file, tipo)
      const total = novo.reduce((s, r) => s + r.valor, 0)
      const ok = window.confirm(
        `ATUALIZAR ${titulo}\n\nIsto substitui APENAS as ${tipo === 'entrada' ? 'entradas' : 'saídas'} atuais pelos ${novo.length} títulos deste arquivo ` +
        `(total em aberto R$ ${fmt2(total)}). O outro lado (${tipo === 'entrada' ? 'saídas' : 'entradas'}) NÃO é tocado.\n\n` +
        `Os reagendamentos manuais ${tipo === 'entrada' ? 'das entradas' : 'das saídas'} também são descartados — a base nova já reflete o Omie.\n\nDeseja continuar?`,
      )
      if (!ok) { setAviso('Atualização cancelada — a base atual foi mantida.'); setBusy(false); return }

      if (mode === 'supabase' && supabase) {
        const payload = novo.map(payloadDe)
        const { error } = await supabase.rpc('fin_orcado_replace', { p_tipo: tipo, p_rows: payload })
        if (error) throw new Error(error.message)
        await reconciliar()   // reconcilia o status dos reagendamentos que restaram (o outro lado).
        await carregar()
      } else {
        // modo demo: substitui só o tipo em memória E descarta os reagendamentos daquele lado.
        const reagRestante = reagendamentos.filter((x) => x.tipo !== tipo)
        setReagendamentos(reagRestante)
        const m = new Map(reagRestante.map((x) => [x.chave, x]))
        setRows((prev) => [
          ...prev.filter((r) => r.tipo !== tipo),
          ...novo.map((r) => montarTitulo(r, catMap, m)),
        ])
      }
      setAviso(`${titulo} atualizadas: ${novo.length} títulos (R$ ${fmt2(total)} em aberto).`)
    } catch (e) {
      setErro(`Não consegui ler o arquivo: ${(e as Error).message}`)
    } finally {
      setBusy(false)
    }
  }

  async function salvarAbertura(data: string, valor: number) {
    const d = data || hoje
    if (mode === 'supabase' && supabase) {
      const { error } = await supabase.from('fin_orcado_abertura').upsert({ id: 1, data_base: d, saldo: valor }, { onConflict: 'id' })
      if (error) { setErro(`Não consegui salvar o saldo de abertura: ${error.message}`); return }
    }
    setAberturaValor(valor); setAberturaData(d); setEditAbertura(false)
    setAviso('Saldo de abertura salvo.')
  }

  async function salvarCategorias(mapa: Record<string, string>) {
    const linhas = Object.entries(mapa).map(([categoria_omie, categoria]) => ({ categoria_omie, categoria: categoria.trim() }))
    if (mode === 'supabase' && supabase) {
      for (const l of linhas) {
        const { error } = await supabase.rpc('fin_orcado_map_upsert', { p_categoria: l.categoria_omie, p_macrogrupo: null, p_categoria_destino: l.categoria, p_obs: null })
        if (error) { setErro(`Não consegui salvar o de-para: ${error.message}`); return }
      }
    }
    const cm = { ...catMap }
    for (const l of linhas) cm[l.categoria_omie] = l.categoria
    setCatMap(cm)
    setRows((prev) => prev.map((r) => montarTitulo(r, cm, reagMapState)))
    setEditCat(false)
    setAviso('Categorias salvas.')
  }

  /* ---------- reagendamento (admin) ---------- */
  async function salvarReagendamento(t: TituloOrcado, dataNova: string, motivo: string) {
    if (!dataNova) { setErro('Informe a nova data da projeção.'); return }
    if (mode === 'supabase' && supabase) {
      const { error } = await supabase.rpc('fin_orcado_reagendar', {
        p_chave: t.chave, p_tipo: t.tipo, p_razao: t.participante, p_documento: t.documento,
        p_numero: t.numero, p_parcela: t.parcela, p_valor: t.valor,
        p_data_original: t.dataNatural || null, p_data_nova: dataNova, p_motivo: motivo || null,
      })
      if (error) { setErro(`Não consegui reagendar: ${error.message}`); return }
      await carregar()
    } else {
      const reag: Reagendamento = {
        chave: t.chave, tipo: t.tipo, razaoSocial: t.participante, documento: t.documento, numero: t.numero,
        parcela: t.parcela, valor: t.valor, dataOriginal: t.dataNatural, dataNova, motivo,
        usuario: user?.email ?? '—', criadoEm: hojeISO(), aplicado: false,
      }
      const lista = [...reagendamentos.filter((x) => x.chave !== t.chave), reag]
      setReagendamentos(lista)
      const m = new Map(lista.map((x) => [x.chave, x]))
      setRows((prev) => prev.map((r) => montarTitulo(r, catMap, m)))
    }
    setReagendando(null)
    setComp(null)   // fecha também a composição (o título saiu daquela célula)
    setAviso(`Título reagendado para ${br(dataNova)}. Lembre de atualizar o Omie e reenviar a base.`)
  }

  async function excluirReagendamento(chave: string) {
    if (!window.confirm('Desfazer este reagendamento? O título volta para a data original do Omie.')) return
    if (mode === 'supabase' && supabase) {
      const { error } = await supabase.rpc('fin_orcado_reagendar_delete', { p_chave: chave })
      if (error) { setErro(`Não consegui desfazer: ${error.message}`); return }
      await carregar()
    } else {
      const lista = reagendamentos.filter((x) => x.chave !== chave)
      setReagendamentos(lista)
      const m = new Map(lista.map((x) => [x.chave, x]))
      setRows((prev) => prev.map((r) => montarTitulo(r, catMap, m)))
    }
    setComp(null)   // fecha a composição (a data do título mudou de volta)
    setAviso('Reagendamento desfeito.')
  }

  // Status "ao vivo" (Aplicado = o Omie já está com a data nova; recalculado em toda carga,
  // independente do flag persistido). Evita escrita no banco por usuário não-admin na carga.
  const reagComStatus = useMemo(() => reagendamentos.map((r) => ({
    ...r,
    aplicadoLive: rows.some((t) => t.chave === r.chave && t.dataNatural === r.dataNova),
  })).sort((a, b) => b.criadoEm.localeCompare(a.criadoEm)), [reagendamentos, rows])

  const vazio = !loading && rows.length === 0

  if (loading) return <div className="grid place-items-center py-24 text-sm text-muted">Carregando projeção…</div>

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {filtrosAbertos ? (
          <Toggle valor={view} set={setView} ops={[
            ['fluxo', 'Fluxo Orçado'], ['indicadores', 'Indicadores'], ['titulos', 'Títulos'],
            ...(isAdmin ? [['reagendados', `Reagendados${reagendamentos.length ? ` (${reagendamentos.length})` : ''}`] as [ViewOrc, string]] : []),
          ]} />
        ) : (
          <span className="text-sm font-semibold text-ink">Fluxo de Caixa Orçado</span>
        )}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {filtrosAbertos && isAdmin && (
            <>
              <button onClick={() => setEditAbertura(true)} className="rounded-lg border border-line bg-surface px-3 py-2 text-[12px] font-bold text-ink transition hover:bg-paper" title="Definir o saldo de caixa de partida da projeção.">
                Saldo de abertura
              </button>
              <button onClick={() => setEditCat(true)} className="rounded-lg border border-line bg-surface px-3 py-2 text-[12px] font-bold text-ink transition hover:bg-paper" title="Reclassificar as categorias do Omie em grupos de despesa (de-para editável).">
                Categorias
              </button>
              <button onClick={() => fileEntradaRef.current?.click()} disabled={busy} className="rounded-lg border border-line bg-surface px-3 py-2 text-[12px] font-bold text-ink shadow-card transition hover:bg-paper disabled:opacity-50" style={{ color: COR_IN }} title="Enviar o Excel do Omie “Contas a Receber” em aberto. Substitui só as entradas.">
                {busy ? 'Processando…' : '↑ Entradas (A Receber)'}
              </button>
              <button onClick={() => fileSaidaRef.current?.click()} disabled={busy} className="rounded-lg border border-line bg-surface px-3 py-2 text-[12px] font-bold shadow-card transition hover:bg-paper disabled:opacity-50" style={{ color: COR_OUT }} title="Enviar o Excel do Omie “Contas a Pagar” em aberto. Substitui só as saídas.">
                {busy ? 'Processando…' : '↑ Saídas (A Pagar)'}
              </button>
              <GuiaUpload compact {...GUIA_CAIXA_ORCADO_OMIE} />
            </>
          )}
          <input ref={fileEntradaRef} type="file" accept=".xlsx,.xls" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) handleUpload(f, 'entrada'); e.target.value = '' }} />
          <input ref={fileSaidaRef} type="file" accept=".xlsx,.xls" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) handleUpload(f, 'saida'); e.target.value = '' }} />
          {!vazio && <FiltrosToggle aberto={filtrosAbertos} onToggle={() => setFiltrosAbertos((v) => !v)} />}
        </div>
      </div>

      {!vazio && filtrosAbertos && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-surface px-3 py-2">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-muted" title='O que está "Atrasado" sempre aparece, independente do período escolhido.'>Período</span>
          <DateIn value={de || hoje} onChange={setDe} />
          <span className="text-muted">até</span>
          <DateIn value={ate || horizontePadrao} onChange={setAte} />
          {origensBase.length > 1 && <MultiSelect label="Canal" opcoes={origensBase} value={selOrigem} onChange={setSelOrigem} />}
          {view !== 'titulos' && (
            <div className="ml-1 flex items-center gap-1.5">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-muted">Ver por</span>
              <Toggle valor={gran} set={setGran} ops={[['dia', 'Dia'], ['semana', 'Semana'], ['mes', 'Mês']]} />
            </div>
          )}
        </div>
      )}

      {erro && <Alerta tipo="erro" texto={erro} onClose={() => setErro(null)} />}
      {aviso && <Alerta tipo="ok" texto={aviso} onClose={() => setAviso(null)} />}

      {vazio ? (
        <div className="grid place-items-center gap-2 rounded-2xl border border-dashed border-line bg-surface/60 px-6 py-16 text-center">
          <p className="font-serif text-lg text-ink">O fluxo orçado ainda não foi carregado.</p>
          <p className="max-w-md text-sm text-muted">
            {isAdmin
              ? 'Exporte no Omie as duas bases em aberto e suba cada uma no seu botão: “Contas a Receber” nas Entradas e “Contas a Pagar” nas Saídas.'
              : 'Assim que um administrador enviar as bases do Omie, a projeção aparecerá aqui.'}
          </p>
        </div>
      ) : view === 'fluxo' ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Kpi lbl="Atrasado a receber" valor={reais(kpis.atrasadoRec)} cor={COR_IN} tip="Entradas vencidas (previsão antes de hoje), ainda em aberto. Ficam isoladas, não entram no saldo." />
            <Kpi lbl="Atrasado a pagar" valor={reais(kpis.atrasadoPag)} cor={COR_OUT} tip="Saídas vencidas (previsão antes de hoje), ainda em aberto. Ficam isoladas, não entram no saldo." />
            <Kpi lbl="A receber (até o horizonte)" valor={reais(kpis.futEntradas)} cor={COR_IN} tip="Soma de entradas projetadas de hoje até o horizonte (não inclui o Atrasado)." />
            <Kpi lbl="A pagar (até o horizonte)" valor={reais(kpis.futSaidas)} cor={COR_OUT} tip="Soma de saídas projetadas de hoje até o horizonte (não inclui o Atrasado)." />
          </div>
          <FluxoViewOrcado f={fluxo} abertura={aberturaData || hoje} onAbrir={setComp} />
        </>
      ) : view === 'indicadores' ? (
        <IndicadoresOrcado f={fluxo} />
      ) : view === 'reagendados' ? (
        <ReagendadosView itens={reagComStatus} onDesfazer={excluirReagendamento} onErro={setErro} onOk={setAviso} />
      ) : (
        <TitulosViewOrcado rows={titulosFiltrados} hoje={hoje} categorias={categorias} selCat={selCat} setSelCat={setSelCat} isAdmin={isAdmin} onReagendar={setReagendando} onDesfazer={excluirReagendamento} />
      )}

      {editAbertura && <ModalAberturaOrcado data={aberturaData || hoje} valor={aberturaValor} onSalvar={salvarAbertura} onClose={() => setEditAbertura(false)} />}
      {editCat && <ModalCategoriasOrcado rows={rows} catMap={catMap} categorias={categorias.filter((c) => c !== SEM_CAT)} onSalvar={salvarCategorias} onClose={() => setEditCat(false)} />}
      {comp && <ModalComposicao comp={comp} isAdmin={isAdmin} onReagendar={setReagendando} onDesfazer={excluirReagendamento} onClose={() => setComp(null)} />}
      {reagendando && <ModalReagendar titulo={reagendando} hoje={hoje} onSalvar={salvarReagendamento} onClose={() => setReagendando(null)} />}
    </div>
  )
}

/* ============================ FLUXO Orçado (matriz) ============================ */
type EvDet = { colKey: string; tipo: Tipo; canal: string; categoria: string; quem: string; date: string; valor: number; numero: string; item: string; t: TituloOrcado }
type CompItem = { nome: string; data: string; valor: number; canal: string; numero: string; t: TituloOrcado }
type CompOrc = { titulo: string; sub: string; total: number; itens: CompItem[] }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function FluxoViewOrcado({ f, abertura, onAbrir }: { f: any; abertura: string; onAbrir: (c: CompOrc) => void }) {
  const [aberto, setAberto] = useState<Set<string>>(new Set())   // categorias de saída expandidas (→ fornecedores)
  const [entAberto, setEntAberto] = useState(false)              // detalhe das entradas (canais)
  const [saiAberto, setSaiAberto] = useState(false)              // detalhe das saídas (categorias)
  const cols = f.cols as { key: string; label: string }[]
  const toggle = (c: string) => setAberto((p) => { const n = new Set(p); n.has(c) ? n.delete(c) : n.add(c); return n })
  const entradaRows = f.entradaRows as { nome: string; vals: Record<string, number>; total: number }[]
  const despesaRows = f.despesaRows as { nome: string; vals: Record<string, number>; total: number; fornecedores: { nome: string; vals: Record<string, number>; total: number }[] }[]

  // Visão resumida: a tabela abre recolhida (só as linhas-mestre) e cada total "explode"
  // no seu detalhe. O botão alterna tudo de uma vez (inclui os fornecedores de cada categoria).
  const algumAberto = entAberto || saiAberto || aberto.size > 0
  const toggleTudo = () => {
    if (algumAberto) { setEntAberto(false); setSaiAberto(false); setAberto(new Set()) }
    else { setEntAberto(true); setSaiAberto(true); setAberto(new Set(despesaRows.map((r) => r.nome))) }
  }

  const abrir = (filtro: (e: EvDet) => boolean, titulo: string, colLabel: string) => {
    const itens = (f.eventos as EvDet[]).filter(filtro)
      .map((e) => ({ nome: e.quem, data: e.date, valor: e.valor, canal: e.canal, numero: e.numero, t: e.t }))
      .sort((a, b) => a.data.localeCompare(b.data) || b.valor - a.valor)
    onAbrir({ titulo, sub: colLabel, itens, total: itens.reduce((s, i) => s + i.valor, 0) })
  }

  if (!cols.length) return <div className="rounded-xl border border-line bg-surface p-12 text-center text-muted">Nenhum título em aberto dentro do horizonte selecionado.</div>

  return (
    <div className="rounded-xl border border-line bg-surface shadow-card">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1 border-b border-line px-4 py-2 text-[11px] text-muted">
        <span className="inline-flex items-center gap-1.5"><span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: '#fef3c7', border: '1px solid #fcd34d' }} /><b style={{ color: '#92400e' }}>Atrasado</b> — vencido (previsão antes de hoje), ainda em aberto. Só para visualizar; não entra no saldo.</span>
        <span className="inline-flex items-center gap-1.5">Saldo inicial = saldo de abertura (<b className="text-ink">{br(abertura)}</b>).</span>
        <span className="inline-flex items-center gap-1.5"><span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: '#fff', border: '1px solid #d9cfc4' }} /><b className="text-ink">Demais colunas</b> — projeção pela previsão (títulos do Omie em aberto, com reagendamentos aplicados).</span>
        <button onClick={toggleTudo} className="ml-auto flex-none rounded-md border border-line bg-white px-2.5 py-1 text-[11px] font-semibold text-ink transition hover:bg-paper" title="Mostrar ou ocultar o detalhe de Entradas e Saídas.">
          {algumAberto ? '▾ Recolher tudo' : '▸ Expandir tudo'}
        </button>
      </div>
      <div className="overflow-x-auto">
      <table className="w-auto border-collapse text-[12.5px]">
        <thead>
          <tr>
            <th className="sticky left-0 z-20 px-4 py-3 text-left text-[11px] font-bold uppercase tracking-wide text-muted" style={{ background: HDR }}>Descrição</th>
            {cols.map((c) => {
              const atrasado = c.key === '__atrasado__'
              return (
                <th key={c.key} className="whitespace-nowrap px-4 py-3 text-right text-[11px] font-bold uppercase tracking-wide" style={{ background: atrasado ? '#fef3c7' : HDR, color: atrasado ? '#92400e' : undefined }}>
                  {c.label}
                </th>
              )
            })}
          </tr>
        </thead>
        <tbody>
          <LinhaFluxo label="Saldo Inicial" bold bg={BG_SLD}>
            {cols.map((c) => <ValCell key={c.key} v={f.saldoInicial[c.key]} bold />)}
          </LinhaFluxo>

          {/* ENTRADAS — o total é a linha-mestre; a seta explode nos canais. */}
          <LinhaFluxo label="Total de Entradas" bold bg={BG_IN} chevron={entradaRows.length > 0} open={entAberto} onToggle={() => setEntAberto((o) => !o)}>
            {cols.map((c) => <ValCell key={c.key} v={f.totalEntradas[c.key]} bold color={COR_IN} onClick={() => abrir((e) => e.tipo === 'entrada' && e.colKey === c.key, 'Total de Entradas', c.label)} />)}
          </LinhaFluxo>
          {entAberto && entradaRows.map((r) => (
            <LinhaFluxo key={r.nome} label={`(+) ${r.nome}`} indent={1}>
              {cols.map((c) => <ValCell key={c.key} v={r.vals[c.key]} color={COR_IN} onClick={() => abrir((e) => e.tipo === 'entrada' && e.canal === r.nome && e.colKey === c.key, `Entradas · ${r.nome}`, c.label)} />)}
            </LinhaFluxo>
          ))}

          {/* SAÍDAS — o total é a linha-mestre; a seta explode nas categorias (e cada uma, nos fornecedores). */}
          <LinhaFluxo label="Total de Saídas" bold bg={BG_OUT} chevron={despesaRows.length > 0} open={saiAberto} onToggle={() => setSaiAberto((o) => !o)}>
            {cols.map((c) => <ValCell key={c.key} v={f.totalSaidas[c.key]} bold color={COR_OUT} onClick={() => abrir((e) => e.tipo === 'saida' && e.colKey === c.key, 'Total de Saídas', c.label)} />)}
          </LinhaFluxo>
          {saiAberto && despesaRows.map((r) => (
            <Fragment key={r.nome}>
              <LinhaFluxo label={`(-) ${r.nome}`} indent={1} chevron={r.fornecedores.length > 0} open={aberto.has(r.nome)} onToggle={() => toggle(r.nome)}>
                {cols.map((c) => <ValCell key={c.key} v={r.vals[c.key]} color={COR_OUT} onClick={() => abrir((e) => e.tipo === 'saida' && e.categoria === r.nome && e.colKey === c.key, r.nome, c.label)} />)}
              </LinhaFluxo>
              {aberto.has(r.nome) && r.fornecedores.map((fo, i) => (
                <LinhaFluxo key={i} label={fo.nome.length > 42 ? `${fo.nome.slice(0, 42)}…` : fo.nome} indent={2} sub>
                  {cols.map((c) => <ValCell key={c.key} v={fo.vals[c.key]} onClick={() => abrir((e) => e.tipo === 'saida' && e.categoria === r.nome && e.quem === fo.nome && e.colKey === c.key, `${r.nome} · ${fo.nome}`, c.label)} />)}
                </LinhaFluxo>
              ))}
            </Fragment>
          ))}

          {/* FECHAMENTO */}
          <LinhaFluxo label="Fluxo Orçado" bold>
            {cols.map((c) => <ValCell key={c.key} v={f.fluxoOp[c.key]} bold color={f.fluxoOp[c.key] >= 0 ? COR_IN : COR_OUT} />)}
          </LinhaFluxo>
          <LinhaFluxo label="Saldo Final Projetado" bold bg={BG_SLD}>
            {cols.map((c) => <ValCell key={c.key} v={f.saldoFinal[c.key]} bold />)}
          </LinhaFluxo>
        </tbody>
      </table>
      </div>
    </div>
  )
}

function ModalComposicao({ comp, isAdmin, onReagendar, onDesfazer, onClose }: {
  comp: CompOrc; isAdmin: boolean; onReagendar: (t: TituloOrcado) => void; onDesfazer: (chave: string) => void; onClose: () => void
}) {
  return (
    <Overlay onClose={onClose} wide>
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-[15px] font-bold text-ink">{comp.titulo}</h3>
          <p className="mt-0.5 text-[12px] text-muted">Composição em <b className="text-ink">{comp.sub}</b> · {comp.itens.length} lançamento{comp.itens.length === 1 ? '' : 's'}</p>
        </div>
        <button onClick={onClose} className="text-muted transition hover:text-ink" aria-label="Fechar">✕</button>
      </div>
      {comp.itens.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted">Sem lançamentos nesta célula.</p>
      ) : (
        <div className="mt-3 max-h-[62vh] overflow-auto rounded-lg border border-line">
          <table className="min-w-full border-collapse text-[12.5px]">
            <thead>
              <tr className="sticky top-0 bg-paper text-[11px] uppercase tracking-wide text-muted">
                <th className="px-3 py-2 text-left font-bold">Participante</th>
                <th className="px-3 py-2 text-left font-bold">Previsão</th>
                <th className="px-3 py-2 text-left font-bold">Canal</th>
                <th className="px-3 py-2 text-left font-bold">Nº doc.</th>
                <th className="px-3 py-2 text-right font-bold">Valor</th>
                {isAdmin && <th className="px-3 py-2 text-right font-bold" />}
              </tr>
            </thead>
            <tbody>
              {comp.itens.map((it, i) => (
                <tr key={i} className="border-t border-line hover:bg-paper/60">
                  <td className="px-3 py-1.5 text-ink">
                    {it.nome}
                    {it.t.reagendado && <span className="ml-1.5 cursor-help rounded bg-amber-100 px-1 text-[10px] font-bold text-amber-800" title={`Reagendado: ${br(it.t.dataNatural)} → ${br(it.t.dataProj)}. Lembre de atualizar o Omie.`}>↻</span>}
                  </td>
                  <td className="px-3 py-1.5 text-muted">{br(it.data)}</td>
                  <td className="px-3 py-1.5 text-muted">{it.canal}</td>
                  <td className="px-3 py-1.5 text-muted">{it.numero || '—'}</td>
                  <td className="px-3 py-1.5 text-right font-semibold tabular-nums text-ink">{`R$ ${fmt2(it.valor)}`}</td>
                  {isAdmin && (
                    <td className="whitespace-nowrap px-3 py-1.5 text-right">
                      <button onClick={() => onReagendar(it.t)} className="text-[11px] font-semibold text-ink underline hover:opacity-70">reagendar</button>
                      {it.t.reagendado && <button onClick={() => onDesfazer(it.t.chave)} className="ml-2 text-[11px] font-semibold text-red-700 underline hover:opacity-70">desfazer</button>}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-line bg-paper font-bold text-ink">
                <td className="px-3 py-2" colSpan={4}>Total</td>
                <td className="px-3 py-2 text-right tabular-nums">{`R$ ${fmt2(comp.total)}`}</td>
                {isAdmin && <td className="px-3 py-2" />}
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </Overlay>
  )
}

/* ============================ INDICADORES Orçado (painel de gráficos) ============================ */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function IndicadoresOrcado({ f }: { f: any }) {
  const cols = f.cols as { key: string; label: string }[]
  const futCols = useMemo(() => cols.filter((c) => c.key !== '__atrasado__'), [cols])
  const serie = useMemo(() => futCols.map((c) => ({
    label: c.label, ent: f.totalEntradas[c.key] || 0, sai: f.totalSaidas[c.key] || 0, saldo: f.saldoFinal[c.key] || 0,
  })), [futCols, f])
  const despesas = useMemo(() => (f.despesaRows as { nome: string; vals: Record<string, number> }[])
    .map((r) => ({ nome: r.nome, valor: futCols.reduce((s, c) => s + (r.vals[c.key] || 0), 0) }))
    .filter((x) => x.valor > 0.005)
    .sort((a, b) => b.valor - a.valor), [f, futCols])

  const totEnt = useMemo(() => serie.reduce((s, p) => s + p.ent, 0), [serie])
  const totSai = useMemo(() => serie.reduce((s, p) => s + p.sai, 0), [serie])
  const saldoFim = serie.length ? serie[serie.length - 1].saldo : 0
  const menorSaldo = serie.length ? Math.min(...serie.map((p) => p.saldo)) : 0

  const wrapRef = useRef<HTMLDivElement>(null)
  const [altura, setAltura] = useState<number | undefined>(undefined)
  const calcAltura = useCallback(() => {
    const el = wrapRef.current; if (!el) return
    const top = el.getBoundingClientRect().top
    setAltura(Math.max(340, Math.min(window.innerHeight - top - 14, window.innerHeight)))
  }, [])
  useLayoutEffect(() => { calcAltura() })
  useEffect(() => { window.addEventListener('resize', calcAltura); return () => window.removeEventListener('resize', calcAltura) }, [calcAltura])

  if (!serie.length) return <div className="rounded-xl border border-line bg-surface p-12 text-center text-muted">Sem projeção no período selecionado. Ajuste o período/horizonte.</div>

  return (
    <div ref={wrapRef} style={{ height: altura, overflow: 'hidden' }} className="flex flex-col gap-2">
      <div className="grid flex-none grid-cols-2 gap-2 lg:grid-cols-4">
        <Kpi lbl="Entradas projetadas" valor={reais(totEnt)} cor={COR_IN} tip="Soma das entradas projetadas da data de abertura até o horizonte (não inclui o Atrasado)." />
        <Kpi lbl="Saídas projetadas" valor={reais(totSai)} cor={COR_OUT} tip="Soma das saídas projetadas da data de abertura até o horizonte (não inclui o Atrasado)." />
        <Kpi lbl="Saldo final projetado" valor={reais(saldoFim)} cor={saldoFim >= 0 ? COR_IN : COR_OUT} tip="Saldo de caixa projetado ao fim do horizonte, partindo do saldo de abertura." />
        <Kpi lbl="Menor saldo no período" valor={reais(menorSaldo)} cor={menorSaldo >= 0 ? COR_IN : COR_OUT} tip="Ponto mais baixo da curva de caixa no período — alerta de risco. Negativo indica necessidade de caixa." />
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 grid-rows-2 gap-2 lg:grid-cols-3">
        <TileC className="min-h-0 lg:col-span-2" titulo="Entradas × Saídas no tempo" tip="Entradas (verde) e saídas (vermelho) projetadas em cada período, pela granularidade escolhida. O Atrasado não entra.">
          <EntradasSaidasChart serie={serie} />
        </TileC>
        <TileC className="min-h-0 lg:col-span-1 lg:row-span-2" titulo="Concentração de despesas" tip="Participação de cada categoria de despesa projetada no total (rosca). As menores entram em “Outros”.">
          <DonutDespesas itens={despesas} />
        </TileC>
        <TileC className="min-h-0 lg:col-span-2" titulo="Curva do saldo de caixa" tip="Saldo de caixa projetado ao fim de cada período, partindo do saldo de abertura. Abaixo de zero indica falta de caixa.">
          <SaldoCurvaChart serie={serie} />
        </TileC>
      </div>
    </div>
  )
}

function TileC({ titulo, tip, className, children }: { titulo: string; tip: string; className?: string; children: ReactNode }) {
  return (
    <div className={`flex min-h-0 flex-col rounded-xl border border-line bg-surface p-3 shadow-card ${className ?? ''}`}>
      <div className="mb-1 flex flex-none items-center gap-1">
        <h3 className="text-[12px] font-bold text-ink">{titulo}</h3>
        <Info tip={tip} />
      </div>
      <div className="relative min-h-0 flex-1">{children}</div>
    </div>
  )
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

function EntradasSaidasChart({ serie }: { serie: { label: string; ent: number; sai: number }[] }) {
  const { ref, dim } = useMedido()
  const { w: W, h: H } = dim
  const PADL = 48, PADR = 12, PADT = 8, PADB = 22
  const n = serie.length
  const max = Math.max(1, ...serie.map((p) => Math.max(p.ent, p.sai)))
  const x = (i: number) => (n <= 1 ? PADL + (W - PADL - PADR) / 2 : PADL + (i * (W - PADL - PADR)) / (n - 1))
  const y = (v: number) => PADT + (1 - v / max) * (H - PADT - PADB)
  const entLine = serie.map((p, i) => `${x(i)},${y(p.ent)}`).join(' ')
  const saiLine = serie.map((p, i) => `${x(i)},${y(p.sai)}`).join(' ')
  const entArea = `${x(0)},${y(0)} ${entLine} ${x(n - 1)},${y(0)}`
  const ticks = 3
  const step = Math.max(1, Math.ceil(n / 8))
  return (
    <div ref={ref} className="relative h-full w-full">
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
        <polygon points={entArea} fill={COR_IN} opacity={0.1} />
        <polyline points={entLine} fill="none" stroke={COR_IN} strokeWidth={2.2} strokeLinejoin="round" />
        <polyline points={saiLine} fill="none" stroke={COR_OUT} strokeWidth={2.2} strokeLinejoin="round" />
        {serie.map((p, i) => (
          <g key={i}>
            <circle cx={x(i)} cy={y(p.ent)} r={2.4} fill={COR_IN}><title>{`${p.label}\nEntradas: ${reais(p.ent)}`}</title></circle>
            <circle cx={x(i)} cy={y(p.sai)} r={2.4} fill={COR_OUT}><title>{`${p.label}\nSaídas: ${reais(p.sai)}`}</title></circle>
            {(i === 0 || i === n - 1 || i % step === 0) && <text x={x(i)} y={H - 6} textAnchor="middle" fontSize={10} fill="#666">{p.label}</text>}
          </g>
        ))}
      </svg>
      <div className="pointer-events-none absolute right-1 top-0 flex gap-3 text-[10px]">
        <span style={{ color: COR_IN }}>● Entradas</span>
        <span style={{ color: COR_OUT }}>● Saídas</span>
      </div>
    </div>
  )
}

function SaldoCurvaChart({ serie }: { serie: { label: string; saldo: number }[] }) {
  const { ref, dim } = useMedido()
  const { w: W, h: H } = dim
  const PADL = 48, PADR = 12, PADT = 8, PADB = 22
  const n = serie.length
  const saldos = serie.map((p) => p.saldo)
  const min = Math.min(0, ...saldos), max = Math.max(0, ...saldos)
  const span = max - min || 1
  const x = (i: number) => (n <= 1 ? PADL + (W - PADL - PADR) / 2 : PADL + (i * (W - PADL - PADR)) / (n - 1))
  const y = (v: number) => PADT + (1 - (v - min) / span) * (H - PADT - PADB)
  const line = serie.map((p, i) => `${x(i)},${y(p.saldo)}`).join(' ')
  const area = `${x(0)},${y(min)} ${line} ${x(n - 1)},${y(min)}`
  const y0 = y(0)
  const ticks = 3
  const step = Math.max(1, Math.ceil(n / 8))
  return (
    <div ref={ref} className="h-full w-full">
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} style={{ display: 'block' }}>
        {Array.from({ length: ticks + 1 }, (_, i) => {
          const v = min + (span * i) / ticks
          return (
            <g key={i}>
              <line x1={PADL} x2={W - PADR} y1={y(v)} y2={y(v)} stroke="#ececec" strokeWidth={1} />
              <text x={PADL - 6} y={y(v) + 3} textAnchor="end" fontSize={10} fill="#888">{fmtCompacto(v)}</text>
            </g>
          )
        })}
        {min < 0 && <line x1={PADL} x2={W - PADR} y1={y0} y2={y0} stroke="#bbb" strokeWidth={1} strokeDasharray="3 3" />}
        <polygon points={area} fill={COR_PROJECAO} opacity={0.1} />
        <polyline points={line} fill="none" stroke={COR_PROJECAO} strokeWidth={2.2} strokeLinejoin="round" />
        {serie.map((p, i) => (
          <g key={i}>
            <circle cx={x(i)} cy={y(p.saldo)} r={i === 0 ? 3.5 : 2.6} fill={p.saldo < 0 ? COR_OUT : COR_PROJECAO}><title>{`${p.label}\nSaldo: ${reais(p.saldo)}`}</title></circle>
            {(i === 0 || i === n - 1 || i % step === 0) && <text x={x(i)} y={H - 6} textAnchor="middle" fontSize={10} fill="#666">{p.label}</text>}
          </g>
        ))}
      </svg>
    </div>
  )
}

const PAL_DESP = resolvePalette(['#5a6be0', '#16b8a6', '#e5484d', '#e7a13a', '#7a6cf0', '#22a7c4', '#d65b98', '#64748b'])
function DonutDespesas({ itens }: { itens: { nome: string; valor: number }[] }) {
  const total = itens.reduce((s, i) => s + i.valor, 0)
  if (!total) return <p className="grid h-full place-items-center text-sm text-muted">Sem despesas projetadas no período.</p>
  const top = itens.slice(0, 6)
  const outros = itens.slice(6).reduce((s, i) => s + i.valor, 0)
  const dados = outros > 0.005 ? [...top, { nome: 'Outros', valor: outros }] : top
  const size = 200, cxy = 100, r = 66, sw = 26, C = 2 * Math.PI * r
  let off = 0
  const segs = dados.map((d, i) => {
    const len = (d.valor / total) * C
    const el = (
      <circle key={i} cx={cxy} cy={cxy} r={r} fill="none" stroke={PAL_DESP[i % PAL_DESP.length]} strokeWidth={sw}
        strokeDasharray={`${len} ${C - len}`} strokeDashoffset={-off} transform={`rotate(-90 ${cxy} ${cxy})`}>
        <title>{`${d.nome}\n${reais(d.valor)}\n${Math.round((d.valor / total) * 100)}%`}</title>
      </circle>
    )
    off += len
    return el
  })
  return (
    <div className="flex h-full flex-col items-center gap-2">
      <div className="flex-none" style={{ height: 'min(56%, 190px)', aspectRatio: '1 / 1' }}>
        <svg viewBox={`0 0 ${size} ${size}`} width="100%" height="100%">
          {segs}
          <text x={cxy} y={cxy - 3} textAnchor="middle" fontSize={11} fill="#64748B">Despesas</text>
          <text x={cxy} y={cxy + 14} textAnchor="middle" fontSize={15} fontWeight={700} fill={COR_OUT}>{fmtCompacto(total)}</text>
        </svg>
      </div>
      <div className="flex min-h-0 w-full flex-1 flex-col gap-0.5 overflow-auto">
        {dados.map((d, i) => (
          <div key={i} className="flex items-center gap-1.5 text-[11px]">
            <span className="inline-block h-2.5 w-2.5 flex-none rounded-sm" style={{ background: PAL_DESP[i % PAL_DESP.length] }} />
            <span className="min-w-0 flex-1 truncate text-ink" title={d.nome}>{d.nome}</span>
            <span className="flex-none font-semibold tabular-nums text-ink">{reais(d.valor)}</span>
            <span className="flex-none w-9 text-right tabular-nums text-muted">{Math.round((d.valor / total) * 100)}%</span>
          </div>
        ))}
      </div>
    </div>
  )
}

/* ============================ TÍTULOS Orçado (lista) ============================ */
function TitulosViewOrcado({ rows, hoje, categorias, selCat, setSelCat, isAdmin, onReagendar, onDesfazer }: {
  rows: TituloOrcado[]; hoje: string; categorias: string[]; selCat: Set<string> | null; setSelCat: (s: Set<string> | null) => void
  isAdmin: boolean; onReagendar: (t: TituloOrcado) => void; onDesfazer: (chave: string) => void
}) {
  const LIM = 800
  const totais = useMemo(() => {
    let ent = 0, sai = 0
    for (const r of rows) { if (r.tipo === 'entrada') ent += r.valor; else sai += r.valor }
    return { ent, sai, n: rows.length }
  }, [rows])
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {categorias.length > 1 && <MultiSelect label="Categoria" opcoes={categorias} value={selCat} onChange={setSelCat} />}
        <div className="ml-auto flex gap-4 text-[12px]">
          <span className="text-muted">Títulos: <b className="text-ink">{fmt0(totais.n)}</b></span>
          <span style={{ color: COR_IN }}>A receber: <b>{reais(totais.ent)}</b></span>
          <span style={{ color: COR_OUT }}>A pagar: <b>{reais(totais.sai)}</b></span>
        </div>
      </div>
      <div className="overflow-x-auto rounded-xl border border-line bg-surface shadow-card">
        <table className="w-full text-left text-[12px]">
          <thead>
            <tr className="border-b border-line text-[11px] uppercase tracking-wide text-muted">
              <th className="px-3 py-2 font-semibold">Canal</th>
              <th className="px-3 py-2 font-semibold">Participante</th>
              <th className="px-3 py-2 font-semibold">Documento</th>
              <th className="px-3 py-2 font-semibold">Categoria</th>
              <th className="px-3 py-2 text-right font-semibold">Previsão</th>
              <th className="px-3 py-2 text-right font-semibold">Valor</th>
              <th className="px-3 py-2 text-center font-semibold">Situação</th>
              {isAdmin && <th className="px-3 py-2 text-right font-semibold" />}
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {rows.slice(0, LIM).map((r, i) => {
              const ent = r.tipo === 'entrada'
              const atrasado = !!r.dataProj && r.dataProj < hoje
              return (
                <tr key={i} className="border-b border-line/60 last:border-0 hover:bg-paper/50">
                  <td className="px-3 py-1.5 text-muted">{r.origem || (ent ? 'Recebimentos' : '—')}</td>
                  <td className="px-3 py-1.5 max-w-[220px] truncate text-ink" title={r.participante}>{r.participante || '—'}</td>
                  <td className="px-3 py-1.5 text-muted">{r.numero || r.documento || '—'}{r.parcela && r.parcela !== '001/001' ? ` (${r.parcela})` : ''}</td>
                  <td className="px-3 py-1.5"><span className={ent ? 'text-muted' : r.categoria ? 'text-ink' : 'text-muted'}>{ent ? '—' : (r.categoria || SEM_CAT)}</span></td>
                  <td className="px-3 py-1.5 text-right text-ink">
                    {br(r.dataProj)}
                    {r.reagendado && <span className="ml-1.5 cursor-help rounded bg-amber-100 px-1 text-[10px] font-bold text-amber-800" title={`Reagendado: ${br(r.dataNatural)} → ${br(r.dataProj)}. Lembre de atualizar o Omie.`}>↻</span>}
                  </td>
                  <td className="px-3 py-1.5 text-right font-semibold" style={{ color: ent ? COR_IN : COR_OUT }}>{ent ? '' : '−'}{fmt2(r.valor)}</td>
                  <td className="px-3 py-1.5 text-center">
                    <span className="rounded-full px-2 py-0.5 text-[11px] font-semibold" style={atrasado ? { background: '#fef3c7', color: '#92400e' } : { background: '#dbeafe', color: '#1e40af' }}>{atrasado ? 'Atrasado' : 'A vencer'}</span>
                  </td>
                  {isAdmin && (
                    <td className="whitespace-nowrap px-3 py-1.5 text-right">
                      <button onClick={() => onReagendar(r)} className="text-[11px] font-semibold text-ink underline hover:opacity-70">reagendar</button>
                      {r.reagendado && <button onClick={() => onDesfazer(r.chave)} className="ml-2 text-[11px] font-semibold text-red-700 underline hover:opacity-70">desfazer</button>}
                    </td>
                  )}
                </tr>
              )
            })}
            {rows.length === 0 && <tr><td colSpan={isAdmin ? 8 : 7} className="px-3 py-8 text-center text-muted">Nenhum título com esses filtros.</td></tr>}
          </tbody>
        </table>
      </div>
      {rows.length > LIM && (
        <p className="text-center text-[12px] text-muted">Mostrando os primeiros {LIM} de {fmt0(rows.length)} títulos.</p>
      )}
    </div>
  )
}

/* ============================ REAGENDADOS (relatório p/ atualizar o Omie) ============================ */
type ReagStatus = Reagendamento & { aplicadoLive: boolean }
function ReagendadosView({ itens, onDesfazer, onErro, onOk }: {
  itens: ReagStatus[]; onDesfazer: (chave: string) => void; onErro: (s: string | null) => void; onOk: (s: string | null) => void
}) {
  const total = useMemo(() => itens.reduce((s, r) => s + r.valor, 0), [itens])
  const pendentes = useMemo(() => itens.filter((r) => !r.aplicadoLive).length, [itens])

  async function copiar() {
    const head = ['Tipo', 'Fornecedor/Cliente', 'Documento', 'Parcela', 'Valor', 'Data original', 'Data nova', 'Motivo', 'Alterado por', 'Em', 'Status']
    const linhas = itens.map((r) => [
      r.tipo === 'entrada' ? 'Entrada' : 'Saída', r.razaoSocial, r.documento || r.numero, r.parcela,
      fmt2(r.valor), br(r.dataOriginal), br(r.dataNova), r.motivo, r.usuario,
      (r.criadoEm || '').slice(0, 10).split('-').reverse().join('/'), r.aplicadoLive ? 'Aplicado no Omie' : 'Pendente no Omie',
    ])
    const tsv = [head, ...linhas].map((l) => l.join('\t')).join('\n')
    try {
      await navigator.clipboard.writeText(tsv)
      onOk('Relatório copiado — cole numa planilha para atualizar o Omie.')
    } catch {
      onErro('Não consegui copiar automaticamente. Selecione a tabela manualmente.')
    }
  }

  if (!itens.length) return (
    <div className="grid place-items-center gap-2 rounded-2xl border border-dashed border-line bg-surface/60 px-6 py-16 text-center">
      <p className="font-serif text-lg text-ink">Nenhum título reagendado.</p>
      <p className="max-w-md text-sm text-muted">Na aba <b>Títulos</b>, use <b>“reagendar”</b> para mover a data de um título. Os reagendamentos aparecem aqui para você atualizar o Omie.</p>
    </div>
  )

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex gap-4 text-[12px]">
          <span className="text-muted">Reagendados: <b className="text-ink">{fmt0(itens.length)}</b></span>
          <span className="text-muted">Pendentes no Omie: <b style={{ color: '#92400e' }}>{fmt0(pendentes)}</b></span>
          <span className="text-muted">Total: <b className="text-ink">{reais(total)}</b></span>
        </div>
        <button onClick={copiar} className="ml-auto rounded-lg border border-line bg-surface px-3 py-1.5 text-[12px] font-bold text-ink transition hover:bg-paper" title="Copiar como tabela (TSV) para colar numa planilha e atualizar o Omie.">
          Copiar / Exportar
        </button>
      </div>
      <div className="overflow-x-auto rounded-xl border border-line bg-surface shadow-card">
        <table className="w-full text-left text-[12px]">
          <thead>
            <tr className="border-b border-line text-[11px] uppercase tracking-wide text-muted">
              <th className="px-3 py-2 font-semibold">Tipo</th>
              <th className="px-3 py-2 font-semibold">Fornecedor/Cliente</th>
              <th className="px-3 py-2 font-semibold">Documento</th>
              <th className="px-3 py-2 text-right font-semibold">Valor</th>
              <th className="px-3 py-2 text-right font-semibold">Data original</th>
              <th className="px-3 py-2 text-right font-semibold">Data nova</th>
              <th className="px-3 py-2 font-semibold">Alterado por</th>
              <th className="px-3 py-2 text-right font-semibold">Em</th>
              <th className="px-3 py-2 text-center font-semibold">Status</th>
              <th className="px-3 py-2 font-semibold" />
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {itens.map((r) => (
              <tr key={r.chave} className="border-b border-line/60 last:border-0 hover:bg-paper/50">
                <td className="px-3 py-1.5" style={{ color: r.tipo === 'entrada' ? COR_IN : COR_OUT }}>{r.tipo === 'entrada' ? 'Entrada' : 'Saída'}</td>
                <td className="px-3 py-1.5 max-w-[220px] truncate text-ink" title={`${r.razaoSocial}${r.motivo ? `\nMotivo: ${r.motivo}` : ''}`}>{r.razaoSocial || '—'}</td>
                <td className="px-3 py-1.5 text-muted">{r.documento || r.numero || '—'}{r.parcela && r.parcela !== '001/001' ? ` (${r.parcela})` : ''}</td>
                <td className="px-3 py-1.5 text-right font-semibold text-ink">{fmt2(r.valor)}</td>
                <td className="px-3 py-1.5 text-right text-muted">{br(r.dataOriginal)}</td>
                <td className="px-3 py-1.5 text-right font-semibold text-ink">{br(r.dataNova)}</td>
                <td className="px-3 py-1.5 max-w-[160px] truncate text-muted" title={r.usuario}>{r.usuario || '—'}</td>
                <td className="px-3 py-1.5 text-right text-muted">{(r.criadoEm || '').slice(0, 10).split('-').reverse().join('/') || '—'}</td>
                <td className="px-3 py-1.5 text-center">
                  <span className="rounded-full px-2 py-0.5 text-[11px] font-semibold" style={r.aplicadoLive ? { background: '#dcfce7', color: '#166534' } : { background: '#fef3c7', color: '#92400e' }}>{r.aplicadoLive ? 'Aplicado no Omie' : 'Pendente no Omie'}</span>
                </td>
                <td className="whitespace-nowrap px-3 py-1.5 text-right">
                  <button onClick={() => onDesfazer(r.chave)} className="text-[11px] font-semibold text-red-700 underline hover:opacity-70">desfazer</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-[11px] text-muted">
        <b>Pendente no Omie</b> = você mudou a data aqui, mas o Omie ainda tem a data antiga. Depois de atualizar o Omie e reenviar a base, vira <b>Aplicado</b> automaticamente.
      </p>
    </div>
  )
}

function ModalReagendar({ titulo, hoje, onSalvar, onClose }: { titulo: TituloOrcado; hoje: string; onSalvar: (t: TituloOrcado, dataNova: string, motivo: string) => void; onClose: () => void }) {
  const [data, setData] = useState(titulo.dataProj || hoje)
  const [motivo, setMotivo] = useState('')
  const ent = titulo.tipo === 'entrada'
  return (
    <Overlay onClose={onClose}>
      <h3 className="text-[15px] font-bold text-ink">Reagendar título</h3>
      <p className="mt-1 text-[12px] text-muted">Move a data de projeção deste título. Ele sai de “Atrasado” se a nova data for futura e entra no relatório de <b>Reagendados</b> para você atualizar o Omie depois.</p>
      <div className="mt-3 rounded-lg border border-line bg-paper/40 p-3 text-[12px]">
        <div className="flex justify-between gap-3"><span className="text-muted">Participante</span><b className="truncate text-ink" title={titulo.participante}>{titulo.participante || '—'}</b></div>
        <div className="mt-1 flex justify-between gap-3"><span className="text-muted">Documento</span><span className="text-ink">{titulo.numero || titulo.documento || '—'}{titulo.parcela ? ` (${titulo.parcela})` : ''}</span></div>
        <div className="mt-1 flex justify-between gap-3"><span className="text-muted">Valor</span><b style={{ color: ent ? COR_IN : COR_OUT }}>{ent ? '' : '−'}{reais(titulo.valor)}</b></div>
        <div className="mt-1 flex justify-between gap-3"><span className="text-muted">Data original (Omie)</span><span className="text-ink">{br(titulo.dataNatural)}</span></div>
      </div>
      <label className="mt-4 block text-[12px] font-semibold text-ink">Nova data da projeção
        <input type="date" value={data} onChange={(e) => setData(e.target.value)} className="mt-1 w-full rounded-md border border-line bg-white px-2 py-1.5 text-[13px] text-ink outline-none focus:border-ink/40" />
      </label>
      <label className="mt-3 block text-[12px] font-semibold text-ink">Motivo (opcional)
        <input value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Ex.: negociado novo vencimento com o fornecedor" className="mt-1 w-full rounded-md border border-line bg-white px-2 py-1.5 text-[13px] text-ink outline-none focus:border-ink/40" />
      </label>
      <div className="mt-5 flex justify-end gap-2">
        <button onClick={onClose} className="rounded-lg border border-line px-3 py-1.5 text-[12px] font-semibold text-muted hover:bg-paper">Cancelar</button>
        <button onClick={() => onSalvar(titulo, data, motivo)} className="rounded-lg bg-ink px-4 py-1.5 text-[12px] font-bold text-white hover:brightness-125">Reagendar</button>
      </div>
    </Overlay>
  )
}

/* ============================ modais do Orçado ============================ */
function ModalAberturaOrcado({ data, valor, onSalvar, onClose }: { data: string; valor: number; onSalvar: (d: string, v: number) => void; onClose: () => void }) {
  const [d, setD] = useState(data)
  const [v, setV] = useState(valor ? fmt2(valor) : '')
  return (
    <Overlay onClose={onClose}>
      <h3 className="text-[15px] font-bold text-ink">Saldo de abertura (Orçado)</h3>
      <p className="mt-1 text-[12px] text-muted">Ponto de partida da projeção — normalmente o seu saldo de caixa na data informada. A projeção corre desta data em diante; o que venceu antes dela fica na coluna “Atrasado”, só para visualizar, sem entrar no saldo.</p>
      <label className="mt-4 block text-[12px] font-semibold text-ink">Data do saldo
        <input type="date" value={d} onChange={(e) => setD(e.target.value)} className="mt-1 w-full rounded-md border border-line bg-white px-2 py-1.5 text-[13px] text-ink outline-none focus:border-ink/40" />
      </label>
      <label className="mt-3 block text-[12px] font-semibold text-ink">Saldo (R$)
        <input value={v} onChange={(e) => setV(e.target.value)} placeholder="0,00" inputMode="decimal" className="mt-1 w-full rounded-md border border-line bg-white px-2 py-1.5 text-[13px] text-ink outline-none focus:border-ink/40" />
      </label>
      <div className="mt-5 flex justify-end gap-2">
        <button onClick={onClose} className="rounded-lg border border-line px-3 py-1.5 text-[12px] font-semibold text-muted hover:bg-paper">Cancelar</button>
        <button onClick={() => onSalvar(d, parseBR(v))} className="rounded-lg bg-ink px-4 py-1.5 text-[12px] font-bold text-white hover:brightness-125">Salvar</button>
      </div>
    </Overlay>
  )
}

function ModalCategoriasOrcado({ rows, catMap, categorias, onSalvar, onClose }: {
  rows: TituloOrcado[]; catMap: Record<string, string>; categorias: string[]
  onSalvar: (m: Record<string, string>) => void; onClose: () => void
}) {
  // agrupa pelas categorias CRUAS do Omie das saídas (é o que o de-para mapeia).
  const categoriasOmie = useMemo(() => {
    const acc = new Map<string, number>()
    for (const r of rows) if (r.tipo === 'saida' && r.categoriaOmie) acc.set(r.categoriaOmie, (acc.get(r.categoriaOmie) || 0) + r.valor)
    return Array.from(acc.entries()).map(([nome, total]) => ({ nome, total })).sort((a, b) => b.total - a.total)
  }, [rows])
  const [busca, setBusca] = useState('')
  const [local, setLocal] = useState<Record<string, string>>(() => ({ ...catMap }))
  const visiveis = categoriasOmie.filter((p) => {
    if (!busca) return true
    const q = busca.toLowerCase()
    return p.nome.toLowerCase().includes(q) || (local[p.nome] || '').toLowerCase().includes(q)
  })
  const preenchidos = categoriasOmie.filter((p) => (local[p.nome] || '').trim()).length
  return (
    <Overlay onClose={onClose} wide>
      <div className="flex items-center gap-2">
        <h3 className="text-[15px] font-bold text-ink">Categorias de despesa (Orçado)</h3>
        <span className="text-[12px] text-muted">{preenchidos}/{categoriasOmie.length} reclassificadas</span>
      </div>
      <p className="mt-1 text-[12px] text-muted">Reclassifique cada categoria do Omie em um grupo de despesa seu. Quem ficar em branco mantém o nome original do Omie. Os maiores valores vêm primeiro.</p>
      <input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar categoria…" className="mt-3 w-full rounded-md border border-line bg-white px-2.5 py-1.5 text-[13px] text-ink outline-none focus:border-ink/40" />
      <datalist id="cats-existentes-orc">{categorias.map((c) => <option key={c} value={c} />)}</datalist>
      <div className="mt-3 max-h-[46vh] overflow-y-auto rounded-lg border border-line">
        <table className="w-full text-left text-[12px]">
          <thead className="sticky top-0 bg-paper">
            <tr className="text-[11px] uppercase tracking-wide text-muted">
              <th className="px-3 py-2 font-semibold">Categoria do Omie</th>
              <th className="px-3 py-2 text-right font-semibold">Valor em aberto</th>
              <th className="px-3 py-2 font-semibold">Reclassificar como</th>
            </tr>
          </thead>
          <tbody>
            {visiveis.map((p) => (
              <tr key={p.nome} className="border-t border-line/60">
                <td className="px-3 py-1.5 max-w-[280px] truncate text-ink" title={p.nome}>{p.nome}</td>
                <td className="px-3 py-1.5 text-right tabular-nums text-muted">{reais(p.total)}</td>
                <td className="px-3 py-1.5">
                  <input list="cats-existentes-orc" value={local[p.nome] || ''} onChange={(e) => setLocal((s) => ({ ...s, [p.nome]: e.target.value }))}
                    placeholder={p.nome} className="w-full rounded border border-line bg-white px-2 py-1 text-[12px] text-ink outline-none focus:border-ink/40" />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-4 flex justify-end gap-2">
        <button onClick={onClose} className="rounded-lg border border-line px-3 py-1.5 text-[12px] font-semibold text-muted hover:bg-paper">Cancelar</button>
        <button onClick={() => onSalvar(local)} className="rounded-lg bg-ink px-4 py-1.5 text-[12px] font-bold text-white hover:brightness-125">Salvar categorias</button>
      </div>
    </Overlay>
  )
}

/* ------- entrada do módulo (registrada no registry como caixa-orcado) ------- */
export function CaixaOrcado() {
  return <OrcadoView />
}
