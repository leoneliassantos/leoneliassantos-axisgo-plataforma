import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../auth/AuthContext'
import { GuiaUpload } from '../../components/GuiaUpload'
import { GUIA_ORCAMENTO } from '../../components/guiasUpload'
import { PainelOpcoes, BotaoOpcoes, SecaoPainel } from '../../components/PainelOpcoes'
import { resolvePalette } from '../../lib/chartPalette'
import {
  REGIMES, PREMISSAS_META, PREMISSAS_PADRAO, zero12, calcularTodos, calcularCenario, explicarRegime, MESES,
  type BaseOperacional, type Premissas, type Cenario, type RegimeId,
} from './orcamentoMotor'
import { parseOrcamentoFile } from './orcamentoImport'

/* ==================================================================== *
 *  ORÇAMENTO (FP&A) — Kanudos
 *  Versões orçamentárias + simulador de regime tributário. A base
 *  operacional (receita/custos/despesas) e as premissas vêm do banco
 *  (fin-orcamento.sql, semeado pela planilha via orcamentoImport); os 5
 *  cenários são calculados pelo motor (orcamentoMotor) e comparados.
 *  Módulo optIn (VITE_MODULES_EXTRA="orcamento") — isolado dos demais.
 * ==================================================================== */

/* ------------------------------- utils ------------------------------- */
function fmt2(v: number): string { return v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) }
function fmt0(v: number): string { return Math.round(v).toLocaleString('pt-BR', { maximumFractionDigits: 0 }) }
function reais(v: number): string { return `R$ ${fmt2(v)}` }
function pctFixo(v: number): string { return `${(v * 100).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%` }
function fmtCompacto(v: number): string {
  const s = v < 0 ? '-' : ''; const a = Math.abs(v)
  if (a >= 1_000_000) return `${s}R$ ${(a / 1_000_000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mi`
  if (a >= 1_000) return `${s}R$ ${(a / 1_000).toLocaleString('pt-BR', { maximumFractionDigits: 0 })} mil`
  return `${s}R$ ${a.toLocaleString('pt-BR', { maximumFractionDigits: 0 })}`
}

const COR_POS = '#15803d', COR_NEG = '#b91c1c', COR_IMP = '#b45309'
const PAL = resolvePalette(['#5a6be0', '#16b8a6', '#e7a13a', '#d65b98', '#7a6cf0'])
const corRegime = (id: RegimeId) => PAL[REGIMES.findIndex((r) => r.id === id) % PAL.length]

interface Versao { id: number; nome: string; ano: number; descricao: string | null; atualizado_em: string | null }
type View = 'comparativo' | 'cenario' | 'indicadores'

/* ============================ componentes base ============================ */
function Kpi({ lbl, valor, foot, cor }: { lbl: string; valor: string; foot?: string; cor?: string }) {
  return (
    <div className="rounded-xl border border-line bg-surface p-3.5 shadow-card">
      <div className="text-[11px] font-semibold uppercase tracking-wide text-muted">{lbl}</div>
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
function Toggle<T extends string>({ valor, set, ops }: { valor: T; set: (v: T) => void; ops: [T, string][] }) {
  return (
    <div className="inline-flex overflow-hidden rounded-md border border-line">
      {ops.map(([v, txt]) => (
        <button key={v} onClick={() => set(v)} className={`px-2.5 py-1 text-[11px] font-semibold transition ${valor === v ? 'bg-ink text-white' : 'bg-white text-muted hover:bg-paper'}`}>{txt}</button>
      ))}
    </div>
  )
}

/* ================================ TELA ================================ */
function OrcamentoView() {
  const { user, mode } = useAuth()
  const isAdmin = user?.role === 'admin'

  const [versoes, setVersoes] = useState<Versao[]>([])
  const [versaoSel, setVersaoSel] = useState<number | null>(null)
  const [base, setBase] = useState<BaseOperacional | null>(null)
  const [premissas, setPremissas] = useState<Premissas>(PREMISSAS_PADRAO)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [erro, setErro] = useState<string | null>(null)
  const [aviso, setAviso] = useState<string | null>(null)
  const [view, setView] = useState<View>('comparativo')
  const [regimeSel, setRegimeSel] = useState<RegimeId>('lp_com')
  const [painelAberto, setPainelAberto] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const carregarVersoes = useCallback(async () => {
    if (mode !== 'supabase' || !supabase) { setLoading(false); return }
    const { data, error } = await supabase.from('fin_orcamento_versoes')
      .select('id, nome, ano, descricao, atualizado_em').order('atualizado_em', { ascending: false })
    if (error) { setErro('Não foi possível carregar as versões (rode fin-orcamento.sql).'); setLoading(false); return }
    const lista = (data ?? []) as Versao[]
    setVersoes(lista)
    setVersaoSel((prev) => prev ?? (lista[0]?.id ?? null))
    setLoading(false)
  }, [mode])

  const carregarVersao = useCallback(async (id: number | null) => {
    if (!id || mode !== 'supabase' || !supabase) return
    const [rl, rp] = await Promise.all([
      supabase.from('fin_orcamento_linhas').select('linha_chave, mes, valor').eq('versao_id', id),
      supabase.from('fin_orcamento_premissas').select('chave, valor').eq('versao_id', id),
    ])
    const vet = (chave: string) => {
      const a = zero12()
      for (const r of (rl.data ?? []) as { linha_chave: string; mes: number; valor: number | string }[])
        if (r.linha_chave === chave) a[Number(r.mes) - 1] = Number(r.valor) || 0
      return a
    }
    setBase({
      receita: vet('receita'), devolucoes: vet('devolucoes'), outrosCustos: vet('outros_custos'),
      despesasGA: vet('despesas_ga'), financeiro: vet('financeiro'), capex: vet('capex'),
    })
    const prem: Premissas = { ...PREMISSAS_PADRAO }
    for (const r of (rp.data ?? []) as { chave: string; valor: number | string }[])
      if (r.chave in prem) prem[r.chave as keyof Premissas] = Number(r.valor)
    setPremissas(prem)
  }, [mode])

  useEffect(() => { carregarVersoes() }, [carregarVersoes])
  useEffect(() => { carregarVersao(versaoSel) }, [versaoSel, carregarVersao])

  const cenarios = useMemo<Cenario[]>(() => (base ? calcularTodos(base, premissas) : []), [base, premissas])
  const melhor = cenarios[0]
  // mantém o regime selecionado válido (default = melhor)
  useEffect(() => { if (cenarios.length && !cenarios.some((c) => c.regime.id === regimeSel)) setRegimeSel(cenarios[0].regime.id) }, [cenarios, regimeSel])
  const cenarioSel = useMemo(() => (base ? calcularCenario(base, premissas, regimeSel) : null), [base, premissas, regimeSel])

  async function handleImport(file: File) {
    setErro(null); setAviso(null)
    const nome = window.prompt('Nome da versão orçamentária:', 'Budget 2027 v1')
    if (nome === null) return
    setBusy(true)
    try {
      const r = await parseOrcamentoFile(file)
      const ano = 2027
      const linhas: { linha_chave: string; label: string; mes: number; valor: number }[] = []
      const chaves: [string, string, number[]][] = [
        ['receita', 'Receitas', r.base.receita], ['devolucoes', 'Devoluções', r.base.devolucoes],
        ['outros_custos', 'Outros custos diretos', r.base.outrosCustos], ['despesas_ga', 'Despesas G&A', r.base.despesasGA],
        ['financeiro', 'Resultado Financeiro', r.base.financeiro], ['capex', 'CAPEX', r.base.capex],
      ]
      for (const [chave, label, vetor] of chaves) for (let m = 0; m < 12; m++) linhas.push({ linha_chave: chave, label, mes: m + 1, valor: vetor[m] })
      const premPayload = PREMISSAS_META.map((p) => ({ chave: p.chave, valor: r.premissas[p.chave], label: p.label, grupo: p.grupo }))
      if (mode === 'supabase' && supabase) {
        const { data, error } = await supabase.rpc('fin_orcamento_salvar', {
          p_versao_id: null, p_nome: nome, p_ano: ano, p_descricao: null, p_linhas: linhas, p_premissas: premPayload,
        })
        if (error) throw new Error(error.message)
        await carregarVersoes()
        if (typeof data === 'number') { setVersaoSel(data); await carregarVersao(data) }
      } else {
        setBase(r.base); setPremissas(r.premissas)
      }
      setAviso(`Versão “${nome}” importada: receita anual R$ ${fmt2(r.receitaAnual)}.`)
      setPainelAberto(false)
    } catch (e) {
      setErro(`Não consegui importar: ${(e as Error).message}`)
    } finally {
      setBusy(false)
    }
  }

  async function excluirVersao(id: number) {
    const v = versoes.find((x) => x.id === id)
    if (!window.confirm(`Excluir a versão “${v?.nome}”? Esta ação não pode ser desfeita.`)) return
    if (mode === 'supabase' && supabase) {
      const { error } = await supabase.rpc('fin_orcamento_versao_delete', { p_versao_id: id })
      if (error) { setErro(`Não consegui excluir: ${error.message}`); return }
    }
    setVersaoSel(null); setBase(null)
    await carregarVersoes()
    setAviso('Versão excluída.')
  }

  const vazio = !loading && versoes.length === 0 && !base

  if (loading) return <div className="grid place-items-center py-24 text-sm text-muted">Carregando orçamento…</div>

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {base ? <Toggle valor={view} set={setView} ops={[['comparativo', 'Comparativo'], ['cenario', 'DRE por cenário'], ['indicadores', 'Indicadores']]} />
          : <span className="text-sm font-semibold text-ink">Orçamento</span>}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {versoes.length > 0 && (
            <select value={versaoSel ?? ''} onChange={(e) => setVersaoSel(Number(e.target.value))}
              className="rounded-md border border-line bg-white px-2 py-1 text-[12px] font-semibold text-ink outline-none focus:border-ink/40">
              {versoes.map((v) => <option key={v.id} value={v.id}>{v.nome}</option>)}
            </select>
          )}
          <BotaoOpcoes onClick={() => setPainelAberto(true)} ativos={0} />
        </div>
      </div>

      {erro && <Alerta tipo="erro" texto={erro} onClose={() => setErro(null)} />}
      {aviso && <Alerta tipo="ok" texto={aviso} onClose={() => setAviso(null)} />}

      {vazio ? (
        <div className="grid place-items-center gap-2 rounded-2xl border border-dashed border-line bg-surface/60 px-6 py-16 text-center">
          <p className="font-serif text-lg text-ink">Nenhuma versão orçamentária ainda.</p>
          <p className="max-w-md text-sm text-muted">
            {isAdmin ? 'Abra Opções → Importar versão e envie a planilha de budget (aba “DRE”) para criar a primeira versão.'
              : 'Assim que um administrador importar o orçamento, os cenários aparecerão aqui.'}
          </p>
        </div>
      ) : !base ? (
        <div className="grid place-items-center py-16 text-sm text-muted">Selecione uma versão.</div>
      ) : view === 'comparativo' ? (
        <Comparativo cenarios={cenarios} melhor={melhor} />
      ) : view === 'cenario' ? (
        <CenarioView cenarios={cenarios} regimeSel={regimeSel} setRegimeSel={setRegimeSel} cenario={cenarioSel!} premissas={premissas} />
      ) : (
        <Indicadores cenarios={cenarios} />
      )}

      <PainelOpcoes aberto={painelAberto} onClose={() => setPainelAberto(false)}>
        {isAdmin && (
          <SecaoPainel titulo="Versões">
            <button onClick={() => fileRef.current?.click()} disabled={busy}
              className="rounded-lg bg-ink px-3 py-2 text-[12px] font-bold text-white shadow-brand transition hover:brightness-125 disabled:opacity-50">
              {busy ? 'Processando…' : 'Importar versão (planilha)'}
            </button>
            <p className="text-[11px] text-muted">Lê a aba “DRE” da planilha de budget e cria uma nova versão. Os cenários são calculados automaticamente.</p>
            {versaoSel != null && <button onClick={() => excluirVersao(versaoSel)} className="mt-1 text-[11px] font-semibold text-red-700 underline hover:opacity-70">Excluir a versão selecionada</button>}
          </SecaoPainel>
        )}
        <SecaoPainel titulo="Guia">
          <GuiaUpload compact {...GUIA_ORCAMENTO} />
        </SecaoPainel>
      </PainelOpcoes>
      <input ref={fileRef} type="file" accept=".xlsx,.xls" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) handleImport(f); e.target.value = '' }} />
    </div>
  )
}

/* ============================ Comparativo ============================ */
function Comparativo({ cenarios, melhor }: { cenarios: Cenario[]; melhor?: Cenario }) {
  const linhas: { chave: string; label: string; get: (c: Cenario) => number; pct?: boolean; forte?: boolean }[] = [
    { chave: 'receita', label: 'Receita', get: (c) => c.resumo.receita },
    { chave: 'impostos', label: 'Impostos', get: (c) => c.resumo.impostos },
    { chave: 'carga', label: 'Carga tributária', get: (c) => c.resumo.cargaTrib, pct: true },
    { chave: 'rl', label: 'Receita Líquida', get: (c) => c.resumo.receitaLiquida },
    { chave: 'lb', label: 'Lucro Bruto', get: (c) => c.resumo.lucroBruto },
    { chave: 'ebitda', label: 'EBITDA', get: (c) => c.resumo.ebitda },
    { chave: 'margemEbitda', label: 'Margem EBITDA', get: (c) => c.resumo.margemEbitda, pct: true },
    { chave: 'resultado', label: 'Resultado', get: (c) => c.resumo.resultado, forte: true },
    { chave: 'margem', label: 'Margem do Resultado', get: (c) => c.resumo.margem, pct: true, forte: true },
  ]
  return (
    <div className="flex flex-col gap-3">
      {melhor && (
        <div className="flex flex-wrap items-center gap-x-6 gap-y-1 rounded-xl border border-line bg-surface px-4 py-3 shadow-card">
          <div className="flex items-center gap-2">
            <span className="grid h-7 w-7 place-items-center rounded-lg text-[13px] font-bold text-white" style={{ background: corRegime(melhor.regime.id) }}>★</span>
            <div><div className="text-[10px] font-semibold uppercase tracking-wide text-muted">Melhor regime</div>
              <div className="text-[15px] font-bold text-ink">{melhor.regime.label}</div></div>
          </div>
          <div><div className="text-[10px] font-semibold uppercase tracking-wide text-muted">Resultado anual</div>
            <div className="text-[15px] font-bold tabular-nums" style={{ color: COR_POS }}>{reais(melhor.resumo.resultado)}</div></div>
          <div><div className="text-[10px] font-semibold uppercase tracking-wide text-muted">Margem</div>
            <div className="text-[15px] font-bold tabular-nums text-ink">{pctFixo(melhor.resumo.margem)}</div></div>
          <div><div className="text-[10px] font-semibold uppercase tracking-wide text-muted">Carga tributária</div>
            <div className="text-[15px] font-bold tabular-nums" style={{ color: COR_IMP }}>{pctFixo(melhor.resumo.cargaTrib)}</div></div>
        </div>
      )}
      <div className="overflow-x-auto rounded-xl border border-line bg-surface shadow-card">
        <table className="w-full border-collapse text-[12.5px]">
          <thead>
            <tr>
              <th className="sticky left-0 z-10 bg-paper px-4 py-3 text-left text-[11px] font-bold uppercase tracking-wide text-muted">Métrica</th>
              {cenarios.map((c, i) => (
                <th key={c.regime.id} className="whitespace-nowrap px-4 py-3 text-right text-[11px] font-bold" style={{ background: i === 0 ? '#eef7f0' : '#f1f0ec' }}>
                  <span className="inline-flex items-center gap-1.5">{i === 0 && <span style={{ color: COR_POS }}>★</span>}<span style={{ color: corRegime(c.regime.id) }}>●</span> {c.regime.curto}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {linhas.map((l) => (
              <tr key={l.chave} className="border-b border-line/60" style={{ background: l.forte ? '#f6f5f1' : undefined }}>
                <td className="sticky left-0 z-10 whitespace-nowrap px-4 py-2 text-left" style={{ background: l.forte ? '#f6f5f1' : '#fff', fontWeight: l.forte ? 700 : 500, color: '#241f1a' }}>{l.label}</td>
                {cenarios.map((c, i) => {
                  const v = l.get(c)
                  const cor = l.chave === 'resultado' ? (v >= 0 ? COR_POS : COR_NEG) : l.chave === 'impostos' || l.chave === 'carga' ? COR_IMP : '#241f1a'
                  return <td key={c.regime.id} className="whitespace-nowrap px-4 py-2 text-right tabular-nums" style={{ fontWeight: l.forte ? 700 : 400, color: cor, background: i === 0 ? '#f7fbf8' : undefined }}>{l.pct ? pctFixo(v) : reais(v)}</td>
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-[11px] text-muted">Regimes ordenados pelo <b className="text-ink">Resultado</b> anual (maior → menor). Impostos reconciliados com a planilha de budget; Resultado recalculado de forma consistente a partir de uma base única.</p>
    </div>
  )
}

/* ============================ DRE por cenário ============================ */
function CenarioView({ cenarios, regimeSel, setRegimeSel, cenario, premissas }: { cenarios: Cenario[]; regimeSel: RegimeId; setRegimeSel: (r: RegimeId) => void; cenario: Cenario; premissas: Premissas }) {
  const exp = explicarRegime(cenario.regime.id, premissas)
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-1.5">
        {cenarios.map((c) => (
          <button key={c.regime.id} onClick={() => setRegimeSel(c.regime.id)}
            className={`rounded-md border px-2.5 py-1 text-[11.5px] font-semibold transition ${regimeSel === c.regime.id ? 'text-white' : 'bg-white text-muted hover:bg-paper'}`}
            style={regimeSel === c.regime.id ? { background: corRegime(c.regime.id), borderColor: corRegime(c.regime.id) } : { borderColor: '#e4e2ef' }}>
            {c.regime.curto}
          </button>
        ))}
      </div>

      {/* Como funciona a tributação deste cenário — alíquotas vêm das premissas da versão. */}
      <div className="rounded-xl border border-line bg-surface p-4 shadow-card" style={{ borderLeft: `3px solid ${corRegime(cenario.regime.id)}` }}>
        <div className="flex items-center gap-2">
          <span className="grid h-5 w-5 flex-none place-items-center rounded-full text-[11px] font-bold text-white" style={{ background: corRegime(cenario.regime.id) }}>i</span>
          <h3 className="text-[13px] font-bold text-ink">Como funciona a tributação — {cenario.regime.label}</h3>
        </div>
        <p className="mt-1.5 text-[12.5px] leading-relaxed text-muted">{exp.resumo}</p>
        <ul className="mt-2.5 flex flex-col gap-1.5">
          {exp.itens.map((it, i) => (
            <li key={i} className="flex gap-2 text-[12.5px] leading-snug">
              <span className="mt-[3px] h-1.5 w-1.5 flex-none rounded-full" style={{ background: corRegime(cenario.regime.id) }} />
              <span className="text-ink"><b>{it.imposto}:</b> <span className="text-muted">{it.descricao}</span></span>
            </li>
          ))}
        </ul>
        {exp.nota && <p className="mt-2.5 rounded-lg bg-paper px-3 py-2 text-[11.5px] italic leading-snug text-muted">{exp.nota}</p>}
        <p className="mt-2 text-[10.5px] text-muted">As alíquotas acima vêm das <b className="text-ink">premissas desta versão</b> — ao editá-las (próxima fase), a explicação e os cálculos se atualizam juntos.</p>
      </div>
      <div className="overflow-x-auto rounded-xl border border-line bg-surface shadow-card">
        <table className="w-auto border-collapse text-[12px]">
          <thead>
            <tr>
              <th className="sticky left-0 z-10 bg-paper px-3 py-2 text-left text-[10.5px] font-bold uppercase tracking-wide text-muted">{cenario.regime.label}</th>
              {MESES.map((m) => <th key={m} className="whitespace-nowrap bg-paper px-3 py-2 text-right text-[10.5px] font-bold uppercase text-muted">{m}</th>)}
              <th className="whitespace-nowrap bg-[#f1f0ec] px-3 py-2 text-right text-[10.5px] font-bold uppercase text-ink">Anual</th>
              <th className="whitespace-nowrap bg-[#f1f0ec] px-3 py-2 text-right text-[10.5px] font-bold uppercase text-muted">% RL</th>
            </tr>
          </thead>
          <tbody>
            {cenario.linhas.map((l) => {
              const forte = l.tipo === 'subtotal' || l.tipo === 'resultado'
              const bg = l.tipo === 'resultado' ? '#eef1f6' : l.tipo === 'subtotal' ? '#f6f5f1' : undefined
              if (l.chave === 'cbs_absorvido' && Math.abs(l.anual) < 0.005) return null
              if (l.chave === 'outros_custos' && Math.abs(l.anual) < 0.005) return null
              return (
                <tr key={l.chave} className="border-b border-line/50" style={{ background: bg }}>
                  <td className="sticky left-0 z-10 whitespace-nowrap px-3 py-1.5 text-left" style={{ background: bg ?? '#fff', paddingLeft: l.nivel === 1 ? 22 : 12, fontWeight: forte ? 700 : 400, color: forte ? '#1b1815' : '#4a443d' }}>{l.label}</td>
                  {l.valores.map((v, i) => <td key={i} className="whitespace-nowrap px-3 py-1.5 text-right tabular-nums" style={{ color: v < 0 ? COR_NEG : '#6b655d' }}>{fmt0(v)}</td>)}
                  <td className="whitespace-nowrap px-3 py-1.5 text-right tabular-nums" style={{ fontWeight: 700, color: l.tipo === 'resultado' ? (l.anual >= 0 ? COR_POS : COR_NEG) : '#1b1815' }}>{fmt0(l.anual)}</td>
                  <td className="whitespace-nowrap px-3 py-1.5 text-right tabular-nums text-muted">{l.pctRL != null ? pctFixo(l.pctRL) : ''}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <p className="text-[11px] text-muted">Valores mensais em R$ (sem centavos para leitura); a coluna <b className="text-ink">Anual</b> é a soma do ano e <b className="text-ink">% RL</b> é sobre a Receita Líquida.</p>
    </div>
  )
}

/* ============================ Indicadores ============================ */
function Indicadores({ cenarios }: { cenarios: Cenario[] }) {
  const maxRes = Math.max(1, ...cenarios.map((c) => Math.abs(c.resumo.resultado)))
  const maxCarga = Math.max(0.0001, ...cenarios.map((c) => c.resumo.cargaTrib))
  const melhor = cenarios[0]
  return (
    <div className="flex flex-col gap-3">
      {melhor && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Kpi lbl="Melhor resultado" valor={reais(melhor.resumo.resultado)} foot={melhor.regime.curto} cor={COR_POS} />
          <Kpi lbl="Melhor margem" valor={pctFixo(melhor.resumo.margem)} foot={melhor.regime.curto} />
          <Kpi lbl="Menor carga tributária" valor={pctFixo(Math.min(...cenarios.map((c) => c.resumo.cargaTrib)))} foot={[...cenarios].sort((a, b) => a.resumo.cargaTrib - b.resumo.cargaTrib)[0].regime.curto} cor={COR_IMP} />
          <Kpi lbl="Diferença 1º × último" valor={reais(melhor.resumo.resultado - cenarios[cenarios.length - 1].resumo.resultado)} foot="no resultado anual" />
        </div>
      )}
      <div className="grid gap-3 lg:grid-cols-2">
        <BarrasCenario titulo="Resultado anual por regime" cenarios={cenarios} valor={(c) => c.resumo.resultado} max={maxRes} fmt={fmtCompacto} corPos />
        <BarrasCenario titulo="Carga tributária por regime" cenarios={cenarios} valor={(c) => c.resumo.cargaTrib} max={maxCarga} fmt={pctFixo} corImp />
      </div>
    </div>
  )
}

function BarrasCenario({ titulo, cenarios, valor, max, fmt, corPos, corImp }: {
  titulo: string; cenarios: Cenario[]; valor: (c: Cenario) => number; max: number; fmt: (v: number) => string; corPos?: boolean; corImp?: boolean
}) {
  return (
    <div className="rounded-xl border border-line bg-surface p-3.5 shadow-card">
      <h3 className="mb-2 text-[12px] font-bold text-ink">{titulo}</h3>
      <div className="flex flex-col gap-2">
        {cenarios.map((c) => {
          const v = valor(c)
          const w = Math.max(2, (Math.abs(v) / max) * 100)
          const cor = corImp ? COR_IMP : corPos ? (v >= 0 ? COR_POS : COR_NEG) : corRegime(c.regime.id)
          return (
            <div key={c.regime.id} className="flex items-center gap-2">
              <span className="w-28 flex-none truncate text-[11px] text-ink" title={c.regime.label}>{c.regime.curto}</span>
              <div className="relative h-5 flex-1 overflow-hidden rounded bg-paper">
                <div className="h-full rounded" style={{ width: `${w}%`, background: cor, opacity: 0.85 }} />
              </div>
              <span className="w-24 flex-none text-right text-[11.5px] font-semibold tabular-nums" style={{ color: cor }}>{fmt(v)}</span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

/* ------- entrada do módulo (registrada no registry como orcamento) ------- */
export function Orcamento(): ReactNode {
  return <OrcamentoView />
}
