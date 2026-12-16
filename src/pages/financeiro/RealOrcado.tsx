import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../auth/AuthContext'
import { ModuloTopo } from '../../components/ModuloTopo'
import { PainelOpcoes, BotaoOpcoes, SecaoPainel } from '../../components/PainelOpcoes'
import { AcoesModulo } from '../../components/BarraModulo'
import { MESES, z12, build, loadFluxo, loadFluxoOrcado, parseFluxoXlsx, type Lancamento, type Pivot } from './fluxoData'

/* ================================================================== *
 *  Fluxo de Caixa — Real × Orçado (previsto)
 *  Compara a base realizada (fluxo_caixa) com a orçada (fluxo_caixa_orcado),
 *  por mês (filtro de período) e por categoria. Só admin sobe a base orçada.
 *  Sub-aba opt-in: VITE_FLUXO_REAL_ORCADO=1.
 * ================================================================== */

const fmt = (v: number) => (Math.abs(v) < 0.5 ? '—' : v.toLocaleString('pt-BR', { maximumFractionDigits: 0 }))
const fmtSign = (v: number) => (Math.abs(v) < 0.5 ? '—' : `${v > 0 ? '+' : '−'}${Math.abs(v).toLocaleString('pt-BR', { maximumFractionDigits: 0 })}`)
const sum = (a: number[]) => a.reduce((s, x) => s + x, 0)

type Linha = { cat: string; real: number; orc: number; dif: number; pct: number | null }
type Secao = { linhas: Linha[]; totR: number; totO: number; dif: number }
type MesComp = { mes: number; recR: number; recO: number; pagR: number; pagO: number; resR: number; resO: number }

export function RealOrcado() {
  const { user, mode } = useAuth()
  const isAdmin = user?.role === 'admin'
  const [real, setReal] = useState<Lancamento[]>([])
  const [orc, setOrc] = useState<Lancamento[]>([])
  const [mesDe, setMesDe] = useState(0)
  const [mesAte, setMesAte] = useState(11)
  const [painelAberto, setPainelAberto] = useState(false)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [erro, setErro] = useState<string | null>(null)
  const [aviso, setAviso] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const carregar = useCallback(async () => {
    setLoading(true)
    setErro(null)
    if (mode !== 'supabase' || !supabase) { setLoading(false); return }
    const [r, o] = await Promise.all([loadFluxo(supabase), loadFluxoOrcado(supabase)])
    if (r.error) { setErro('Não foi possível carregar a base realizada. Verifique se o Fluxo de Caixa já foi carregado.'); setLoading(false); return }
    setReal(r.rows)
    setOrc(o.rows)
    setLoading(false)
  }, [mode])
  useEffect(() => { carregar() }, [carregar])

  const pReal: Pivot = useMemo(() => build(real), [real])
  const pOrc: Pivot = useMemo(() => build(orc), [orc])

  const comp = useMemo(() => {
    const de = Math.min(mesDe, mesAte)
    const ate = Math.max(mesDe, mesAte)
    const win = (arr?: number[]) => { let s = 0; for (let i = de; i <= ate; i++) s += arr?.[i] ?? 0; return s }
    function secao(bagR: Record<string, number[]>, bagO: Record<string, number[]>): Secao {
      const cats = new Set([...Object.keys(bagR), ...Object.keys(bagO)])
      const linhas: Linha[] = [...cats]
        .map((c) => {
          const r = win(bagR[c])
          const o = win(bagO[c])
          return { cat: c, real: r, orc: o, dif: r - o, pct: Math.abs(o) > 0.5 ? ((r - o) / Math.abs(o)) * 100 : null }
        })
        .filter((x) => Math.abs(x.real) > 0.5 || Math.abs(x.orc) > 0.5)
        .sort((a, b) => Math.max(b.real, b.orc) - Math.max(a.real, a.orc))
      const totR = sum(linhas.map((l) => l.real))
      const totO = sum(linhas.map((l) => l.orc))
      return { linhas, totR, totO, dif: totR - totO }
    }
    const ent = secao(pReal.ent, pOrc.ent)
    const sai = secao(pReal.sai, pOrc.sai)

    // Comparativo MÊS A MÊS (uma linha por mês do período)
    const monthSum = (bag: Record<string, number[]>) => {
      const t = z12()
      for (const c of Object.keys(bag)) for (let i = 0; i < 12; i++) t[i] += bag[c][i]
      return t
    }
    const recR = monthSum(pReal.ent), recO = monthSum(pOrc.ent), pagR = monthSum(pReal.sai), pagO = monthSum(pOrc.sai)
    const mensal: MesComp[] = []
    for (let i = de; i <= ate; i++) {
      mensal.push({ mes: i, recR: recR[i], recO: recO[i], pagR: pagR[i], pagO: pagO[i], resR: recR[i] - pagR[i], resO: recO[i] - pagO[i] })
    }
    return { ent, sai, resReal: ent.totR - sai.totR, resOrc: ent.totO - sai.totO, mensal }
  }, [pReal, pOrc, mesDe, mesAte])

  async function handleFile(file: File) {
    setErro(null); setAviso(null); setBusy(true)
    try {
      const { rows, ignoradas } = await parseFluxoXlsx(file)
      if (mode === 'supabase' && supabase) {
        const payload = rows.map((r) => ({ tipo: r.tipo, descricao: r.desc, categoria: r.cat, valor: r.valor, data: r.data }))
        const { error } = await supabase.rpc('fluxo_caixa_orcado_replace', { p_rows: payload })
        if (error) throw new Error(error.message)
        await carregar()
      } else {
        setOrc(rows)
      }
      setAviso(`Base orçada atualizada: ${rows.length} lançamentos${ignoradas ? ` (${ignoradas} linhas ignoradas)` : ''}.`)
    } catch (e) {
      setErro(`Não consegui ler a planilha: ${(e as Error).message}`)
    } finally {
      setBusy(false)
    }
  }

  const semReal = real.length === 0
  const semOrcado = orc.length === 0
  const filtrosAtivos = mesDe !== 0 || mesAte !== 11 ? 1 : 0
  const resDif = comp.resReal - comp.resOrc

  if (loading) return <div className="grid place-items-center rounded-2xl border border-line bg-surface py-20 text-sm text-muted">Carregando Real × Orçado…</div>

  return (
    <div className="flex flex-col gap-3" style={{ width: '100%' }}>
      <ModuloTopo>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="font-serif text-base font-semibold text-ink">Real × Orçado</h2>
            <p className="text-[12px] text-muted">Realizado vs. previsto por categoria — período {MESES[Math.min(mesDe, mesAte)]} a {MESES[Math.max(mesDe, mesAte)]}</p>
          </div>
          <input ref={fileRef} type="file" accept=".xlsx,.xls" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) handleFile(f); e.target.value = '' }} />
        </div>
        {/* KPIs comparativos */}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <KpiComp lbl="Recebimentos" real={comp.ent.totR} orc={comp.ent.totO} maiorEhBom />
          <KpiComp lbl="Pagamentos" real={comp.sai.totR} orc={comp.sai.totO} maiorEhBom={false} />
          <KpiComp lbl="Resultado de Caixa" real={comp.resReal} orc={comp.resOrc} maiorEhBom />
        </div>
      </ModuloTopo>

      <AcoesModulo>
        <BotaoOpcoes onClick={() => setPainelAberto(true)} ativos={filtrosAtivos} />
      </AcoesModulo>

      <PainelOpcoes aberto={painelAberto} onClose={() => setPainelAberto(false)}>
        <SecaoPainel titulo="Filtros">
          <div>
            <p className="mb-1.5 text-[12px] font-medium text-muted">Período</p>
            <div className="flex items-center gap-1.5 text-[12px]">
              <SelectMes value={mesDe} onChange={setMesDe} />
              <span className="text-muted">até</span>
              <SelectMes value={mesAte} onChange={setMesAte} />
            </div>
          </div>
        </SecaoPainel>
        {isAdmin && (
          <SecaoPainel titulo="Base orçada (previsto)">
            <p className="text-[12px] text-muted">Planilha com as mesmas colunas da base real: TIPO, DESCRIÇÃO, CATEGORIA, VALOR, DATA.</p>
            <button
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-ink px-4 py-2.5 text-[13px] font-bold text-white shadow-brand transition hover:brightness-125 disabled:opacity-50"
              onClick={() => fileRef.current?.click()}
              disabled={busy}
            >
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 21V9" /><path d="m7 14 5-5 5 5" /><path d="M5 3h14" /></svg>
              {busy ? 'Processando…' : 'Atualizar base orçada'}
            </button>
          </SecaoPainel>
        )}
      </PainelOpcoes>

      {erro && <Alerta tipo="erro" texto={erro} onClose={() => setErro(null)} />}
      {aviso && <Alerta tipo="ok" texto={aviso} onClose={() => setAviso(null)} />}

      {semReal ? (
        <Aviso titulo="A base realizada ainda não foi carregada." sub="Carregue o Fluxo de Caixa (realizado) primeiro, na aba Demonstrativo." />
      ) : semOrcado ? (
        <Aviso titulo="A base orçada ainda não foi carregada." sub={isAdmin ? 'Clique em Opções → “Atualizar base orçada” e envie a planilha do previsto.' : 'Assim que um administrador enviar a base orçada, o comparativo aparecerá aqui.'} />
      ) : (
        <div className="flex flex-col gap-4">
          {comp.mensal.length >= 2 && <TabelaMensal meses={comp.mensal} />}
          <TabelaComp titulo={`(+) Recebimentos por categoria${comp.mensal.length >= 2 ? ' · total do período' : ''}`} secao={comp.ent} maiorEhBom />
          <TabelaComp titulo={`(−) Pagamentos por categoria${comp.mensal.length >= 2 ? ' · total do período' : ''}`} secao={comp.sai} maiorEhBom={false} />
          <div className="flex flex-wrap items-center gap-2 text-[12px] text-muted">
            <span className="rounded-full border border-line bg-surface px-2.5 py-1 font-medium">Variação = Realizado − Orçado</span>
            <span className="rounded-full border border-line bg-surface px-2.5 py-1 font-medium">Resultado: Real R$ {fmt(comp.resReal)} · Orçado R$ {fmt(comp.resOrc)} · Variação {fmtSign(resDif)}</span>
            <span className="rounded-full border border-line bg-surface px-2.5 py-1 font-medium">Valores em R$</span>
          </div>
        </div>
      )}
    </div>
  )
}

/* ------------------------------ subcomponentes ------------------------------ */
function corDif(dif: number, maiorEhBom: boolean): string {
  if (Math.abs(dif) < 0.5) return '#64748B'
  const bom = maiorEhBom ? dif > 0 : dif < 0
  return bom ? '#15805A' : '#C0392B'
}

function KpiComp({ lbl, real, orc, maiorEhBom }: { lbl: string; real: number; orc: number; maiorEhBom: boolean }) {
  const dif = real - orc
  const pct = Math.abs(orc) > 0.5 ? (dif / Math.abs(orc)) * 100 : null
  const cor = corDif(dif, maiorEhBom)
  return (
    <div className="flex items-center gap-3 rounded-xl border border-line bg-surface px-3 py-2">
      <div className="min-w-0 flex-1">
        <div className="text-[10px] font-bold uppercase tracking-wider text-muted">{lbl}</div>
        <div className="text-[18px] font-extrabold leading-tight tnum text-ink">R$ {fmt(real)}</div>
        <div className="text-[11px] text-muted tnum">Orçado R$ {fmt(orc)}</div>
      </div>
      <div className="flex-none text-right">
        <div className="text-[13px] font-bold tnum" style={{ color: cor }}>{fmtSign(dif)}</div>
        <div className="text-[10px] tnum" style={{ color: cor }}>{pct === null ? '' : `${pct > 0 ? '+' : ''}${pct.toFixed(0)}%`}</div>
      </div>
    </div>
  )
}

function TabelaMensal({ meses }: { meses: MesComp[] }) {
  const tot = meses.reduce(
    (a, m) => ({ recR: a.recR + m.recR, recO: a.recO + m.recO, pagR: a.pagR + m.pagR, pagO: a.pagO + m.pagO, resR: a.resR + m.resR, resO: a.resO + m.resO }),
    { recR: 0, recO: 0, pagR: 0, pagO: 0, resR: 0, resO: 0 },
  )
  const Cel = ({ real, orc, bom }: { real: number; orc: number; bom: boolean }) => {
    const dif = real - orc
    return (
      <>
        <td className="border-l-2 border-line px-2.5 py-1.5 text-right tnum text-ink">{fmt(real)}</td>
        <td className="px-2.5 py-1.5 text-right tnum text-muted">{fmt(orc)}</td>
        <td className="px-2.5 py-1.5 text-right font-semibold tnum" style={{ color: corDif(dif, bom) }}>{fmtSign(dif)}</td>
      </>
    )
  }
  return (
    <div className="overflow-hidden rounded-2xl border-2 border-line bg-surface shadow-card">
      <div className="flex items-center gap-2 border-b-2 border-line bg-paper px-4 py-3">
        <span className="h-4 w-1.5 rounded-full" style={{ background: 'rgb(var(--brand))' }} />
        <h3 className="text-[15px] font-extrabold tracking-tight text-ink">Comparativo mês a mês</h3>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-[12.5px]">
          <thead>
            <tr className="border-b border-line bg-paper text-[11px] uppercase tracking-wide text-ink">
              <th className="px-4 py-1.5 text-left font-extrabold" rowSpan={2}>Mês</th>
              <th className="border-l-2 border-line px-2.5 py-1.5 text-center font-extrabold" colSpan={3}>Recebimentos</th>
              <th className="border-l-2 border-line px-2.5 py-1.5 text-center font-extrabold" colSpan={3}>Pagamentos</th>
              <th className="border-l-2 border-line px-2.5 py-1.5 text-center font-extrabold" colSpan={3}>Resultado</th>
            </tr>
            <tr className="border-b-2 border-line text-[10px] uppercase tracking-wide text-muted">
              {['Real', 'Orç', 'Var', 'Real', 'Orç', 'Var', 'Real', 'Orç', 'Var'].map((h, i) => (
                <th key={i} className={`px-2.5 py-1 text-right font-semibold ${i % 3 === 0 ? 'border-l-2 border-line' : ''}`}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {meses.map((m) => (
              <tr key={m.mes} className="border-b border-line/60 hover:bg-paper">
                <td className="px-4 py-1.5 font-semibold text-ink">{MESES[m.mes]}</td>
                <Cel real={m.recR} orc={m.recO} bom />
                <Cel real={m.pagR} orc={m.pagO} bom={false} />
                <Cel real={m.resR} orc={m.resO} bom />
              </tr>
            ))}
            <tr className="bg-paper font-bold text-ink">
              <td className="px-4 py-2">TOTAL</td>
              <Cel real={tot.recR} orc={tot.recO} bom />
              <Cel real={tot.pagR} orc={tot.pagO} bom={false} />
              <Cel real={tot.resR} orc={tot.resO} bom />
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  )
}

function TabelaComp({ titulo, secao, maiorEhBom }: { titulo: string; secao: Secao; maiorEhBom: boolean }) {
  return (
    <div className="overflow-hidden rounded-2xl border-2 border-line bg-surface shadow-card">
      <div className="flex items-center justify-between border-b-2 border-line bg-paper px-4 py-3">
        <div className="flex items-center gap-2">
          <span className="h-4 w-1.5 rounded-full" style={{ background: 'rgb(var(--brand))' }} />
          <h3 className="text-[15px] font-extrabold tracking-tight text-ink">{titulo}</h3>
        </div>
        <span className="rounded-full border border-line bg-surface px-2.5 py-0.5 text-[11px] font-bold tnum" style={{ color: corDif(secao.dif, maiorEhBom) }}>Variação {fmtSign(secao.dif)}</span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-[12.5px]">
          <thead>
            <tr className="border-b border-line text-[11px] uppercase tracking-wide text-muted">
              <th className="px-4 py-1.5 text-left font-semibold">Categoria</th>
              <th className="px-3 py-1.5 text-right font-semibold">Realizado</th>
              <th className="px-3 py-1.5 text-right font-semibold">Orçado</th>
              <th className="px-3 py-1.5 text-right font-semibold">Variação</th>
              <th className="px-4 py-1.5 text-right font-semibold">%</th>
            </tr>
          </thead>
          <tbody>
            {secao.linhas.map((l) => {
              const cor = corDif(l.dif, maiorEhBom)
              return (
                <tr key={l.cat} className="border-b border-line/60 hover:bg-paper">
                  <td className="max-w-0 truncate px-4 py-1.5 text-ink" title={l.cat}>{l.cat}</td>
                  <td className="px-3 py-1.5 text-right tnum text-ink">{fmt(l.real)}</td>
                  <td className="px-3 py-1.5 text-right tnum text-muted">{fmt(l.orc)}</td>
                  <td className="px-3 py-1.5 text-right font-semibold tnum" style={{ color: cor }}>{fmtSign(l.dif)}</td>
                  <td className="px-4 py-1.5 text-right tnum" style={{ color: cor }}>{l.pct === null ? '—' : `${l.pct > 0 ? '+' : ''}${l.pct.toFixed(0)}%`}</td>
                </tr>
              )
            })}
            <tr className="bg-paper font-bold text-ink">
              <td className="px-4 py-2">TOTAL</td>
              <td className="px-3 py-2 text-right tnum">{fmt(secao.totR)}</td>
              <td className="px-3 py-2 text-right tnum">{fmt(secao.totO)}</td>
              <td className="px-3 py-2 text-right tnum" style={{ color: corDif(secao.dif, maiorEhBom) }}>{fmtSign(secao.dif)}</td>
              <td className="px-4 py-2 text-right tnum" style={{ color: corDif(secao.dif, maiorEhBom) }}>{Math.abs(secao.totO) > 0.5 ? `${secao.dif > 0 ? '+' : ''}${((secao.dif / Math.abs(secao.totO)) * 100).toFixed(0)}%` : '—'}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  )
}

function SelectMes({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  return (
    <select value={value} onChange={(e) => onChange(Number(e.target.value))} className="rounded-md border border-line bg-white px-2 py-1 text-[12px] font-semibold text-ink outline-none focus:border-brand">
      {MESES.map((mes, i) => <option key={mes} value={i}>{mes}</option>)}
    </select>
  )
}
function Aviso({ titulo, sub }: { titulo: string; sub: string }) {
  return (
    <div className="grid place-items-center gap-2 rounded-2xl border border-dashed border-line bg-surface/60 px-6 py-16 text-center">
      <p className="font-serif text-lg text-ink">{titulo}</p>
      <p className="max-w-md text-sm text-muted">{sub}</p>
    </div>
  )
}
function Alerta({ tipo, texto, onClose }: { tipo: 'erro' | 'ok'; texto: string; onClose: () => void }) {
  const c = tipo === 'erro' ? 'border-neg/30 bg-red-50 text-neg' : 'border-pos/30 bg-emerald-50 text-pos'
  return (
    <div className={`flex items-center justify-between gap-3 rounded-lg border px-4 py-2.5 text-[13px] font-medium ${c}`}>
      <span>{texto}</span>
      <button onClick={onClose} className="opacity-60 hover:opacity-100" aria-label="Fechar">✕</button>
    </div>
  )
}
