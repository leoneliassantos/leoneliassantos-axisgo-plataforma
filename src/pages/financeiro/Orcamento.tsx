import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../auth/AuthContext'
import { GuiaUpload } from '../../components/GuiaUpload'
import { GUIA_ORCAMENTO } from '../../components/guiasUpload'
import { PainelOpcoes, BotaoOpcoes, SecaoPainel } from '../../components/PainelOpcoes'
import { resolvePalette } from '../../lib/chartPalette'
import {
  REGIMES, PREMISSAS_META, PREMISSAS_PADRAO, zero12, montarBase, calcularTodos, calcularCenario, explicarRegime, resumoFolha, MESES,
  type Premissas, type Cenario, type RegimeId, type LinhaDetalhe, type MetaBeneficio, type TributoOficialReforma,
} from './orcamentoMotor'
import { parseOrcamentoFile } from './orcamentoImport'
import TributosOficial from './TributosOficial'
import { carregarLiquidoOficialDRE, type LiquidoOficial } from './tributosOficialDRE'

// opt-in (só Kanudos): simulador tributário oficial da Reforma dentro do Comparativo
const TRIBUTOS_REFORMA = import.meta.env.VITE_ORC_TRIBUTOS_REFORMA === '1'

/* Conta = uma linha do detalhe (editável), com os 12 meses pivotados. */
interface Conta { bloco: string; grupo: string | null; linha_chave: string; label: string; ordem: number; valores: number[]; quantidade?: number; meta?: MetaBeneficio | null }
const contasParaDetalhe = (contas: Conta[]): LinhaDetalhe[] =>
  contas.map((c) => ({ bloco: c.bloco, grupo: c.grupo, linha_chave: c.linha_chave, quantidade: c.quantidade, valores: c.valores, meta: c.meta }))
// blocos editáveis nos ambientes de preenchimento (slug → rótulo)
const AMBIENTES: { bloco: string; nome: string }[] = [
  { bloco: 'receita', nome: 'Receita' },
  { bloco: 'custo', nome: 'Custos' },
  { bloco: 'folha', nome: 'Folha' },
  { bloco: 'despesa', nome: 'Despesas G&A' },
  { bloco: 'capex', nome: 'Investimentos' },
  { bloco: 'financeiro', nome: 'Financeiro' },
]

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
function mil(v: number): string { return Math.abs(v) < 0.5 ? '' : Math.round(v / 1000).toLocaleString('pt-BR') }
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
type View = 'comparativo' | 'cenario' | 'indicadores' | 'preencher'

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
  const [contas, setContas] = useState<Conta[] | null>(null)
  const [premissas, setPremissas] = useState<Premissas>(PREMISSAS_PADRAO)
  const [sujo, setSujo] = useState(false)   // há edições não salvas
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [erro, setErro] = useState<string | null>(null)
  const [aviso, setAviso] = useState<string | null>(null)
  const [view, setView] = useState<View>('comparativo')
  const [regimeSel, setRegimeSel] = useState<RegimeId>('lp_sem')
  const [painelAberto, setPainelAberto] = useState(false)
  const [logRefresh, setLogRefresh] = useState(0)  // bump → recarrega o histórico de premissas
  const [oficial, setOficial] = useState<LiquidoOficial | null>(null)  // Fase B: CBS/IBS líquido oficial (reforma)
  const fileRef = useRef<HTMLInputElement>(null)
  const premissasBase = useRef<Premissas>(PREMISSAS_PADRAO)  // baseline carregado (p/ diff de auditoria)

  const base = useMemo(() => (contas ? montarBase(contasParaDetalhe(contas), premissas) : null), [contas, premissas])
  const detalhada = useMemo(() => !!contas && contas.some((c) => c.bloco === 'folha' || c.bloco === 'despesa'), [contas])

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
      supabase.from('fin_orcamento_linhas').select('bloco, grupo, linha_chave, label, ordem, mes, valor, quantidade, meta').eq('versao_id', id),
      supabase.from('fin_orcamento_premissas').select('chave, valor').eq('versao_id', id),
    ])
    // pivota as linhas (uma por mês) em contas (12 meses por linha)
    type Row = { bloco: string | null; grupo: string | null; linha_chave: string; label: string | null; ordem: number | null; mes: number; valor: number | string; quantidade: number | string | null; meta: MetaBeneficio | null }
    const mapa = new Map<string, Conta>()
    for (const r of (rl.data ?? []) as Row[]) {
      let c = mapa.get(r.linha_chave)
      if (!c) { c = { bloco: (r.bloco ?? '').toString(), grupo: r.grupo, linha_chave: r.linha_chave, label: (r.label ?? r.linha_chave).toString(), ordem: Number(r.ordem) || 0, valores: zero12(), quantidade: r.quantidade == null ? 1 : Number(r.quantidade) || 0, meta: r.meta ?? null }; mapa.set(r.linha_chave, c) }
      const mi = Number(r.mes) - 1
      if (mi >= 0 && mi < 12) c.valores[mi] = Number(r.valor) || 0
    }
    setContas(Array.from(mapa.values()).sort((a, b) => a.ordem - b.ordem))
    setSujo(false)
    const prem: Premissas = { ...PREMISSAS_PADRAO }
    for (const r of (rp.data ?? []) as { chave: string; valor: number | string }[])
      if (r.chave in prem) prem[r.chave as keyof Premissas] = Number(r.valor)
    setPremissas(prem)
    premissasBase.current = prem  // baseline p/ o diff de auditoria
  }, [mode])

  useEffect(() => { carregarVersoes() }, [carregarVersoes])
  useEffect(() => { carregarVersao(versaoSel) }, [versaoSel, carregarVersao])

  // Fase B: busca o CBS/IBS líquido oficial (débito−crédito) p/ alimentar os
  // regimes de reforma na DRE. Só Kanudos (TRIBUTOS_REFORMA). Recalcula quando a
  // receita/MP orçada muda. Base creditável = MP (mp_pct × receita) — ver helper.
  useEffect(() => {
    if (!TRIBUTOS_REFORMA || !base) { setOficial(null); return }
    const receitaBrutaAnual = base.receita.reduce((s, v) => s + v, 0)
    if (!(receitaBrutaAnual > 0)) { setOficial(null); return }
    const mpAnual = receitaBrutaAnual * premissas.mp_pct
    // alíquota efetiva da reforma 2027 vem da premissa (editável/auditável), aplicada
    // como CBS efetivo (IBS 0). Dirige o cálculo oficial E a desinflação no motor.
    const cbsNominal = premissas.repasse_cbs_ibs * 100
    let vivo = true
    carregarLiquidoOficialDRE({ receitaBrutaAnual, mpAnual, cbsNominal, ibsNominal: 0 }).then((r) => { if (vivo) setOficial(r) })
    return () => { vivo = false }
  }, [base, premissas.mp_pct, premissas.repasse_cbs_ibs])

  // só repassa ao motor quando o cálculo oficial deu certo (senão fallback = premissa).
  const oficialMotor = useMemo<TributoOficialReforma | null>(
    () => (oficial?.ok ? { liquidoAnual: oficial.liquidoAnual } : null),
    [oficial?.ok, oficial?.liquidoAnual],
  )

  const cenarios = useMemo<Cenario[]>(() => (base ? calcularTodos(base, premissas, oficialMotor) : []), [base, premissas, oficialMotor])
  const melhor = cenarios[0]
  // mantém o regime selecionado válido (default = melhor)
  useEffect(() => { if (cenarios.length && !cenarios.some((c) => c.regime.id === regimeSel)) setRegimeSel(cenarios[0].regime.id) }, [cenarios, regimeSel])
  const cenarioSel = useMemo(() => (base ? calcularCenario(base, premissas, regimeSel, oficialMotor) : null), [base, premissas, regimeSel, oficialMotor])

  const premPayload = (p: Premissas) => PREMISSAS_META.map((m) => ({ chave: m.chave, valor: p[m.chave], label: m.label, grupo: m.grupo }))
  const linhasPayload = (cs: Conta[]) =>
    cs.flatMap((c) => c.valores.map((v, i) => ({ bloco: c.bloco, grupo: c.grupo, linha_chave: c.linha_chave, label: c.label, ordem: c.ordem, mes: i + 1, valor: v, quantidade: c.quantidade ?? 1, meta: c.meta ?? null })))

  // Persiste uma versão (nova se p_versao_id=null). Retorna o id salvo (ou null em erro).
  async function persistir(versaoId: number | null, nome: string, cs: Conta[], p: Premissas): Promise<number | null> {
    if (mode !== 'supabase' || !supabase) { setContas(cs); setPremissas(p); setSujo(false); return versaoId }
    const ano = versoes.find((v) => v.id === versaoId)?.ano ?? 2027
    const { data, error } = await supabase.rpc('fin_orcamento_salvar', {
      p_versao_id: versaoId, p_nome: nome, p_ano: ano, p_descricao: null, p_linhas: linhasPayload(cs), p_premissas: premPayload(p),
    })
    if (error) { setErro(`Não consegui salvar: ${error.message}`); return null }
    await carregarVersoes()
    return typeof data === 'number' ? data : versaoId
  }

  async function handleImport(file: File) {
    setErro(null); setAviso(null)
    const nome = window.prompt('Nome da versão orçamentária:', 'Budget 2027 v1')
    if (nome === null) return
    setBusy(true)
    try {
      const r = await parseOrcamentoFile(file)
      if (mode === 'supabase' && supabase) {
        const { data, error } = await supabase.rpc('fin_orcamento_salvar', {
          p_versao_id: null, p_nome: nome, p_ano: 2027, p_descricao: null,
          p_linhas: r.linhas, p_premissas: premPayload(r.premissas),
        })
        if (error) throw new Error(error.message)
        await carregarVersoes()
        if (typeof data === 'number') { setVersaoSel(data); await carregarVersao(data) }
      }
      setAviso(`Versão “${nome}” importada: ${r.nContas} contas, receita anual R$ ${fmt2(r.receitaAnual)}.`)
      setPainelAberto(false)
    } catch (e) {
      setErro(`Não consegui importar: ${(e as Error).message}`)
    } finally {
      setBusy(false)
    }
  }

  // Auditoria (Fase 3): grava o diff (de→para) das premissas que mudaram vs o baseline carregado.
  // Não bloqueia o save — se o log falhar, só avisa no console.
  async function registrarLogPremissas(versaoId: number, base: Premissas, atual: Premissas) {
    if (mode !== 'supabase' || !supabase) return
    const itens = PREMISSAS_META
      .filter((m) => Number(base[m.chave]) !== Number(atual[m.chave]))
      .map((m) => ({ chave: m.chave, label: m.label, grupo: m.grupo, valor_de: base[m.chave], valor_para: atual[m.chave] }))
    if (!itens.length) return
    const { error } = await supabase.rpc('fin_orcamento_premissa_log_registrar', { p_versao_id: versaoId, p_itens: itens })
    if (error) console.warn('Não consegui registrar o log de premissas:', error.message)
  }

  async function salvar() {
    if (!contas || versaoSel == null) return
    const nome = versoes.find((v) => v.id === versaoSel)?.nome ?? 'Versão'
    setBusy(true); setErro(null)
    const id = await persistir(versaoSel, nome, contas, premissas)
    if (id != null) {
      await registrarLogPremissas(versaoSel, premissasBase.current, premissas)
      premissasBase.current = { ...premissas }
      setLogRefresh((n) => n + 1)
      setSujo(false); setAviso('Alterações salvas na versão.')
    }
    setBusy(false)
  }

  async function salvarComoNova() {
    if (!contas) return
    const nome = window.prompt('Nome da nova versão:', 'Budget 2027 v2')
    if (nome === null) return
    setBusy(true); setErro(null)
    const id = await persistir(null, nome, contas, premissas)
    if (id != null) { setVersaoSel(id); await carregarVersao(id); setAviso(`Nova versão “${nome}” criada.`) }
    setBusy(false)
  }

  async function excluirVersao(id: number) {
    const v = versoes.find((x) => x.id === id)
    if (!window.confirm(`Excluir a versão “${v?.nome}”? Esta ação não pode ser desfeita.`)) return
    if (mode === 'supabase' && supabase) {
      const { error } = await supabase.rpc('fin_orcamento_versao_delete', { p_versao_id: id })
      if (error) { setErro(`Não consegui excluir: ${error.message}`); return }
    }
    setVersaoSel(null); setContas(null)
    await carregarVersoes()
    setAviso('Versão excluída.')
  }

  // altera o valor de uma conta (um mês) — marca a versão como "suja".
  const editarConta = useCallback((chave: string, mes: number, valor: number) => {
    setContas((cs) => cs && cs.map((c) => (c.linha_chave === chave ? { ...c, valores: c.valores.map((v, i) => (i === mes ? valor : v)) } : c)))
    setSujo(true)
  }, [])
  const editarContaTodos = useCallback((chave: string, valores: number[]) => {
    setContas((cs) => cs && cs.map((c) => (c.linha_chave === chave ? { ...c, valores } : c)))
    setSujo(true)
  }, [])
  const renomearConta = useCallback((chave: string, label: string) => {
    setContas((cs) => cs && cs.map((c) => (c.linha_chave === chave ? { ...c, label } : c)))
    setSujo(true)
  }, [])
  const editarDestino = useCallback((chave: string, destino: string) => {
    setContas((cs) => cs && cs.map((c) => (c.linha_chave === chave ? { ...c, grupo: destino } : c)))
    setSujo(true)
  }, [])
  const editarQtd = useCallback((chave: string, qtd: number) => {
    setContas((cs) => cs && cs.map((c) => (c.linha_chave === chave ? { ...c, quantidade: qtd } : c)))
    setSujo(true)
  }, [])
  const editarMeta = useCallback((chave: string, meta: Partial<MetaBeneficio>) => {
    setContas((cs) => cs && cs.map((c) => (c.linha_chave === chave ? { ...c, meta: { ...(c.meta ?? {}), ...meta } } : c)))
    setSujo(true)
  }, [])
  const removerConta = useCallback((chave: string) => {
    setContas((cs) => cs && cs.filter((c) => c.linha_chave !== chave)); setSujo(true)
  }, [])
  const adicionarConta = useCallback((bloco: string, grupo: string | null) => {
    setContas((cs) => {
      if (!cs) return cs
      const ordem = Math.max(0, ...cs.map((c) => c.ordem)) + 1
      const chave = `nova-${ordem}`
      return [...cs, { bloco, grupo, linha_chave: chave, label: 'Nova conta', ordem, valores: zero12() }]
    })
    setSujo(true)
  }, [])
  const editarPremissa = useCallback((chave: keyof Premissas, valor: number) => {
    setPremissas((p) => ({ ...p, [chave]: valor })); setSujo(true)
  }, [])

  const vazio = !loading && versoes.length === 0 && !contas

  if (loading) return <div className="grid place-items-center py-24 text-sm text-muted">Carregando orçamento…</div>

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {contas ? <Toggle valor={view} set={setView} ops={[
          ['comparativo', 'Comparativo'], ['cenario', 'DRE por cenário'], ['indicadores', 'Indicadores'],
          ...(isAdmin ? [['preencher', `Preencher${sujo ? ' •' : ''}`] as [View, string]] : []),
        ]} />
          : <span className="text-sm font-semibold text-ink">Orçamento</span>}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {versoes.length > 0 && (
            <select value={versaoSel ?? ''} onChange={(e) => setVersaoSel(Number(e.target.value))}
              className="rounded-md border border-line bg-white px-2 py-1 text-[12px] font-semibold text-ink outline-none focus:border-ink/40">
              {versoes.map((v) => <option key={v.id} value={v.id}>{v.nome}</option>)}
            </select>
          )}
          {isAdmin && versaoSel != null && (
            <button onClick={() => excluirVersao(versaoSel)} title="Excluir esta versão"
              className="inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2 py-1.5 text-[12px] font-semibold text-red-700 transition hover:border-red-300 hover:bg-red-50">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14" /></svg>
              Excluir versão
            </button>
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
      ) : !contas || !base ? (
        <div className="grid place-items-center py-16 text-sm text-muted">Selecione uma versão.</div>
      ) : view === 'preencher' ? (
        <Preencher
          contas={contas} premissas={premissas} detalhada={detalhada} sujo={sujo} busy={busy}
          versaoId={versaoSel} logRefresh={logRefresh}
          onEditar={editarConta} onEditarTodos={editarContaTodos} onRenomear={renomearConta}
          onRemover={removerConta} onAdicionar={adicionarConta} onPremissa={editarPremissa} onDestino={editarDestino}
          onQtd={editarQtd} onMeta={editarMeta}
          onSalvar={salvar} onSalvarNova={salvarComoNova} onReimportar={() => fileRef.current?.click()}
        />
      ) : view === 'comparativo' ? (
        <Comparativo cenarios={cenarios} melhor={melhor} oficial={oficial} />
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
            <p className="text-[11px] text-muted">Lê a aba “DRE” da planilha de budget e cria uma nova versão. Os cenários são calculados automaticamente. Para excluir, use o botão “Excluir versão” no topo.</p>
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
function Comparativo({ cenarios, melhor, oficial }: { cenarios: Cenario[]; melhor?: Cenario; oficial?: LiquidoOficial | null }) {
  const linhas: { chave: string; label: string; get: (c: Cenario) => number; pct?: boolean; forte?: boolean }[] = [
    { chave: 'receita', label: 'Receita', get: (c) => c.resumo.receita },
    { chave: 'impostos', label: 'Impostos', get: (c) => c.resumo.impostos },
    { chave: 'cbs_abs', label: 'CBS/IBS absorvido (reforma)', get: (c) => c.resumo.cbsAbsorvido },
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
      <div className="overflow-hidden rounded-xl border border-line bg-surface shadow-card">
        <table className="w-full border-collapse text-[12.5px]">
          <thead>
            <tr>
              <th className="sticky left-0 top-0 z-30 bg-paper px-4 py-3 text-left text-[11px] font-bold uppercase tracking-wide text-muted">Métrica</th>
              {cenarios.map((c, i) => (
                <th key={c.regime.id} className="sticky top-0 z-20 whitespace-nowrap px-4 py-3 text-right text-[11px] font-bold" style={{ background: i === 0 ? '#eef7f0' : '#f1f0ec' }}>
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
                  const cor = l.chave === 'resultado' ? (v >= 0 ? COR_POS : COR_NEG) : l.chave === 'impostos' || l.chave === 'carga' || l.chave === 'cbs_abs' ? COR_IMP : '#241f1a'
                  return <td key={c.regime.id} className="whitespace-nowrap px-4 py-2 text-right tabular-nums" style={{ fontWeight: l.forte ? 700 : 400, color: cor, background: i === 0 ? '#f7fbf8' : undefined }}>{l.pct ? pctFixo(v) : reais(v)}</td>
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-[11px] text-muted">Regimes ordenados pelo <b className="text-ink">Resultado</b> anual (maior → menor). Impostos reconciliados com a planilha de budget; Resultado recalculado de forma consistente a partir de uma base única.</p>
      {TRIBUTOS_REFORMA && oficial && (
        oficial.ok ? (
          <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-[11px] leading-relaxed text-emerald-800">
            ✅ <b>Reforma com imposto oficial (2027).</b> Os cenários de reforma usam o CBS/IBS <b>líquido oficial</b> (débito − crédito):
            débito {reais(oficial.debitoAnual)} − crédito {reais(oficial.creditoAnual)} = <b>{reais(oficial.liquidoAnual)}</b>/ano
            {oficial.baseDebito > 0 && <> · alíquota efetiva <b>{pctFixo(oficial.debitoAnual / oficial.baseDebito)}</b></>}
            {oficial.familia && <> · família <b>{oficial.familia}</b></>}. Crédito só sobre MP/embalagem ({reais(oficial.baseCredito)}); folha é CLT (não credita).
          </p>
        ) : (
          <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] leading-relaxed text-amber-800">
            ⚠️ <b>Reforma na aproximação</b> (imposto oficial indisponível: {oficial.erro}). Os cenários de reforma seguem o cálculo aproximado da premissa até o oficial responder.
          </p>
        )
      )}
      {TRIBUTOS_REFORMA && <TributosOficial receitaAnual={cenarios[0]?.resumo.receita ?? 0} />}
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
        <p className="mt-2 text-[10.5px] text-muted">As alíquotas acima vêm das <b className="text-ink">premissas desta versão</b> — ao editá-las em <b className="text-ink">Preencher → Premissas</b>, a explicação e os cálculos se atualizam juntos, e a mudança fica registrada no histórico (quem/quando).</p>
      </div>
      <div className="rounded-xl border border-line bg-surface shadow-card">
        <table className="w-full table-fixed border-collapse text-[10px]">
          <colgroup><col style={{ width: '15%' }} />{MESES.map((m) => <col key={m} />)}<col style={{ width: '7.5%' }} /><col style={{ width: '5.5%' }} /></colgroup>
          <thead>
            <tr>
              <th className="sticky left-0 top-0 z-30 bg-paper px-2 py-2 text-left text-[9.5px] font-bold uppercase tracking-wide text-muted">{cenario.regime.curto}</th>
              {MESES.map((m) => <th key={m} className="sticky top-0 z-20 bg-paper px-1 py-2 text-right text-[9.5px] font-bold uppercase text-muted">{m}</th>)}
              <th className="sticky top-0 z-20 bg-[#f1f0ec] px-1.5 py-2 text-right text-[9.5px] font-bold uppercase text-ink">Anual</th>
              <th className="sticky top-0 z-20 bg-[#f1f0ec] px-1.5 py-2 text-right text-[9.5px] font-bold uppercase text-muted">% RL</th>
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
                  <td className="sticky left-0 z-10 overflow-hidden text-ellipsis whitespace-nowrap px-2 py-1.5 text-left" title={l.label} style={{ background: bg ?? '#fff', paddingLeft: l.nivel === 1 ? 16 : 8, fontWeight: forte ? 700 : 400, color: forte ? '#1b1815' : '#4a443d' }}>{l.label}</td>
                  {l.valores.map((v, i) => <td key={i} className="overflow-hidden px-1 py-1.5 text-right tabular-nums" style={{ color: v < 0 ? COR_NEG : '#6b655d' }}>{mil(v)}</td>)}
                  <td className="overflow-hidden px-1.5 py-1.5 text-right tabular-nums" style={{ fontWeight: 700, color: l.tipo === 'resultado' ? (l.anual >= 0 ? COR_POS : COR_NEG) : '#1b1815' }}>{mil(l.anual)}</td>
                  <td className="overflow-hidden px-1.5 py-1.5 text-right tabular-nums text-muted">{l.pctRL != null ? pctFixo(l.pctRL) : ''}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <p className="text-[11px] text-muted">Valores em <b className="text-ink">R$ mil</b> (÷1.000, para caber na tela). <b className="text-ink">Anual</b> = soma do ano; <b className="text-ink">% RL</b> = sobre a Receita Líquida. Cabeçalho fixo ao rolar.</p>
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

/* ============================ Preencher (edição no detalhe) ============================ */
const fmtCell = (v: number) => (v === 0 ? '' : v.toLocaleString('pt-BR', { maximumFractionDigits: 2 }))
const parseCell = (s: string) => { const t = s.trim().replace(/\s|R\$/g, '').replace(/\./g, '').replace(',', '.'); const n = parseFloat(t); return isNaN(n) ? 0 : n }

function CelulaNum({ valor, onCommit }: { valor: number; onCommit: (v: number) => void }) {
  const [raw, setRaw] = useState<string | null>(null)
  return (
    <input
      value={raw ?? fmtCell(valor)}
      onFocus={(e) => { setRaw(valor ? String(valor).replace('.', ',') : ''); requestAnimationFrame(() => e.target.select()) }}
      onChange={(e) => setRaw(e.target.value)}
      onBlur={() => { if (raw !== null) { onCommit(parseCell(raw)); setRaw(null) } }}
      onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
      className="w-full rounded border border-transparent bg-transparent px-1 py-0.5 text-right text-[10px] tabular-nums outline-none hover:border-line focus:border-ink/40 focus:bg-white"
    />
  )
}

interface PreencherProps {
  contas: Conta[]; premissas: Premissas; detalhada: boolean; sujo: boolean; busy: boolean
  versaoId: number | null; logRefresh: number
  onEditar: (chave: string, mes: number, valor: number) => void
  onEditarTodos: (chave: string, valores: number[]) => void
  onRenomear: (chave: string, label: string) => void
  onRemover: (chave: string) => void
  onAdicionar: (bloco: string, grupo: string | null) => void
  onPremissa: (chave: keyof Premissas, valor: number) => void
  onDestino: (chave: string, destino: string) => void
  onQtd: (chave: string, qtd: number) => void
  onMeta: (chave: string, meta: Partial<MetaBeneficio>) => void
  onSalvar: () => void; onSalvarNova: () => void; onReimportar: () => void
}
function Preencher(p: PreencherProps) {
  const [amb, setAmb] = useState<string>('despesa')
  const cenarios = useMemo(() => calcularTodos(montarBase(contasParaDetalhe(p.contas), p.premissas), p.premissas), [p.contas, p.premissas])

  if (!p.detalhada) {
    return (
      <div className="grid place-items-center gap-3 rounded-2xl border border-dashed border-line bg-surface/60 px-6 py-14 text-center">
        <p className="font-serif text-lg text-ink">Esta versão está no formato antigo (só totais).</p>
        <p className="max-w-md text-sm text-muted">Para editar conta a conta, reimporte a planilha — ela passa a guardar o detalhe (despesas, folha, investimentos…).</p>
        <button onClick={p.onReimportar} className="rounded-lg bg-ink px-3 py-2 text-[12px] font-bold text-white shadow-brand transition hover:brightness-125">Reimportar planilha</button>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-3 pb-16">
      <div className="flex flex-wrap items-center gap-1.5">
        {AMBIENTES.map((a) => (
          <button key={a.bloco} onClick={() => setAmb(a.bloco)}
            className={`rounded-md border px-2.5 py-1 text-[11.5px] font-semibold transition ${amb === a.bloco ? 'border-ink bg-ink text-white' : 'border-line bg-white text-muted hover:bg-paper'}`}>{a.nome}</button>
        ))}
        <button onClick={() => setAmb('premissas')}
          className={`rounded-md border px-2.5 py-1 text-[11.5px] font-semibold transition ${amb === 'premissas' ? 'border-ink bg-ink text-white' : 'border-line bg-white text-muted hover:bg-paper'}`}>Premissas</button>
      </div>

      {amb === 'premissas' ? (
        <PremissasEditor premissas={p.premissas} onPremissa={p.onPremissa} versaoId={p.versaoId} logRefresh={p.logRefresh} />
      ) : amb === 'folha' ? (
        <FolhaAmbiente contas={p.contas} premissas={p.premissas} onEditar={p.onEditar} onEditarTodos={p.onEditarTodos} onRenomear={p.onRenomear} onRemover={p.onRemover} onAdicionar={p.onAdicionar} onDestino={p.onDestino} onQtd={p.onQtd} onMeta={p.onMeta} />
      ) : (
        <GradeMensal bloco={amb} contas={p.contas.filter((c) => c.bloco === amb)} onEditar={p.onEditar} onEditarTodos={p.onEditarTodos} onRenomear={p.onRenomear} onRemover={p.onRemover} onAdicionar={p.onAdicionar} />
      )}

      {/* Prévia viva do resultado por regime */}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1 rounded-xl border border-line bg-surface px-4 py-2 text-[11.5px]">
        <span className="font-semibold uppercase tracking-wide text-muted">Prévia (Resultado anual)</span>
        {cenarios.map((c) => (
          <span key={c.regime.id} className="tabular-nums"><span style={{ color: corRegime(c.regime.id) }}>●</span> {c.regime.curto}: <b style={{ color: c.resumo.resultado >= 0 ? COR_POS : COR_NEG }}>{fmtCompacto(c.resumo.resultado)}</b></span>
        ))}
      </div>

      {/* Barra de salvar (fixa no rodapé) */}
      <div className="fixed inset-x-0 bottom-0 z-30 flex items-center gap-2 border-t border-line bg-white/95 px-4 py-2 shadow-[0_-4px_12px_-8px_rgba(0,0,0,.3)] backdrop-blur">
        <span className="text-[12px] text-muted">{p.sujo ? 'Há alterações não salvas.' : 'Tudo salvo.'}</span>
        <div className="ml-auto flex gap-2">
          <button onClick={p.onSalvar} disabled={!p.sujo || p.busy} className="rounded-lg bg-ink px-3 py-1.5 text-[12px] font-bold text-white transition hover:brightness-125 disabled:opacity-40">Salvar</button>
          <button onClick={p.onSalvarNova} disabled={p.busy} className="rounded-lg border border-line bg-surface px-3 py-1.5 text-[12px] font-bold text-ink transition hover:bg-paper disabled:opacity-40">Salvar como nova versão</button>
        </div>
      </div>
    </div>
  )
}

/* Ambiente Folha: Salários (cargo+qtd, com encargos) + Benefícios (atribuíveis, sem encargos) + resumo. */
function FolhaAmbiente({ contas, premissas, onEditar, onEditarTodos, onRenomear, onRemover, onAdicionar, onDestino, onQtd, onMeta }: {
  contas: Conta[]; premissas: Premissas
  onEditar: PreencherProps['onEditar']; onEditarTodos: PreencherProps['onEditarTodos']; onRenomear: PreencherProps['onRenomear']
  onRemover: PreencherProps['onRemover']; onAdicionar: PreencherProps['onAdicionar']; onDestino: PreencherProps['onDestino']
  onQtd: PreencherProps['onQtd']; onMeta: PreencherProps['onMeta']
}) {
  const folha = contas.filter((c) => c.bloco === 'folha')
  const benef = contas.filter((c) => c.bloco === 'beneficio')
  // base só da folha (p/ o resumo refletir qtd × unit + benefícios distribuídos)
  const base = montarBase(contasParaDetalhe([...folha, ...benef]), premissas)
  const salAnual = base.folhaCusto.concat(base.folhaDespesa).reduce((s, x) => s + x, 0)
  const benAnual = base.beneficioCusto.concat(base.beneficioDespesa).reduce((s, x) => s + x, 0)
  return (
    <div className="flex flex-col gap-2">
      <h4 className="text-[11px] font-bold uppercase tracking-wide text-muted">Salários <span className="font-normal normal-case">(cargo, quantidade e salário unitário; os encargos são calculados)</span></h4>
      <SalarioGrade contas={folha} onEditar={onEditar} onEditarTodos={onEditarTodos} onRenomear={onRenomear} onRemover={onRemover} onAdicionar={onAdicionar} onDestino={onDestino} onQtd={onQtd} />
      <h4 className="mt-2 text-[11px] font-bold uppercase tracking-wide text-muted">Benefícios <span className="font-normal normal-case">(VT, VR, cesta… valor unitário por pessoa; marque quem recebe)</span></h4>
      <BeneficioGrade contas={benef} cargos={folha} onEditar={onEditar} onEditarTodos={onEditarTodos} onRenomear={onRenomear} onRemover={onRemover} onAdicionar={onAdicionar} onMeta={onMeta} />
      <div className="mt-1"><FolhaResumo salarioAnual={salAnual} beneficioAnual={benAnual} premissas={premissas} /></div>
    </div>
  )
}

const reajustarConta = (c: Conta, onEditarTodos: PreencherProps['onEditarTodos']) => {
  const ps = window.prompt('Reajuste de quantos % (ex.: 5)?', '5'); if (ps === null) return
  const ms = window.prompt('A partir de qual mês? (1 = Jan … 12 = Dez)', '6'); if (ms === null) return
  const pct = parseCell(ps) / 100; const de = Math.max(1, Math.min(12, Math.round(parseCell(ms)))) - 1
  onEditarTodos(c.linha_chave, c.valores.map((v, i) => (i >= de ? Math.round(v * (1 + pct) * 100) / 100 : v)))
}

/* Salários: cargo + destino + QUANTIDADE + salário unitário (mês a mês). Folha bruta = qtd × unit. */
function SalarioGrade({ contas, onEditar, onEditarTodos, onRenomear, onRemover, onAdicionar, onDestino, onQtd }: {
  contas: Conta[]
  onEditar: PreencherProps['onEditar']; onEditarTodos: PreencherProps['onEditarTodos']; onRenomear: PreencherProps['onRenomear']
  onRemover: PreencherProps['onRemover']; onAdicionar: PreencherProps['onAdicionar']; onDestino: PreencherProps['onDestino']; onQtd: PreencherProps['onQtd']
}) {
  const totCusto = zero12(), totDesp = zero12()
  for (const c of contas) { const q = c.quantidade ?? 1; c.valores.forEach((v, i) => { (c.grupo === 'despesa' ? totDesp : totCusto)[i] += q * v }) }
  return (
    <div className="overflow-hidden rounded-xl border border-line bg-surface shadow-card">
      <table className="w-full table-fixed border-collapse text-[10px]">
        <colgroup><col style={{ width: '18%' }} /><col style={{ width: '5%' }} />{MESES.map((m) => <col key={m} />)}<col style={{ width: '8%' }} /><col style={{ width: '4%' }} /></colgroup>
        <thead>
          <tr>
            <th className="sticky left-0 top-0 z-30 bg-paper px-2 py-2 text-left text-[9.5px] font-bold uppercase tracking-wide text-muted">Cargo / destino</th>
            <th className="sticky top-0 z-20 bg-paper px-1 py-2 text-right text-[9.5px] font-bold uppercase text-muted">Qtd</th>
            {MESES.map((m) => <th key={m} className="sticky top-0 z-20 bg-paper px-1 py-2 text-right text-[9.5px] font-bold uppercase text-muted">{m}</th>)}
            <th className="sticky top-0 z-20 bg-[#f1f0ec] px-1.5 py-2 text-right text-[9.5px] font-bold uppercase text-ink">Bruta/ano</th>
            <th className="sticky top-0 z-20 bg-paper px-1 py-2" />
          </tr>
        </thead>
        <tbody>
          {contas.map((c) => {
            const q = c.quantidade ?? 1
            return (
              <tr key={c.linha_chave} className="border-b border-line/50 hover:bg-paper/40">
                <td className="sticky left-0 z-10 bg-surface px-2 py-1 text-left">
                  <input value={c.label} onChange={(e) => onRenomear(c.linha_chave, e.target.value)} placeholder="Nome / cargo (ex.: Masseiro)" className="block w-full rounded border border-transparent bg-transparent px-1 py-0.5 text-[10.5px] font-medium text-ink outline-none hover:border-line focus:border-ink/40 focus:bg-white" />
                  <select value={c.grupo === 'despesa' ? 'despesa' : 'custo'} onChange={(e) => onDestino(c.linha_chave, e.target.value)} className="mt-0.5 w-full rounded border border-line bg-white px-1 py-0.5 text-[9.5px] font-semibold text-muted outline-none focus:border-ink/40">
                    <option value="custo">→ Custo (fábrica)</option>
                    <option value="despesa">→ Despesas SG&amp;A</option>
                  </select>
                </td>
                <td className="px-0.5 py-0.5 text-right"><CelulaNum valor={q} onCommit={(nv) => onQtd(c.linha_chave, nv)} /></td>
                {c.valores.map((v, i) => <td key={i} className="px-0.5 py-0.5 text-right"><CelulaNum valor={v} onCommit={(nv) => onEditar(c.linha_chave, i, nv)} /></td>)}
                <td className="overflow-hidden px-1.5 py-1 text-right font-semibold tabular-nums text-ink">{fmt0(q * c.valores.reduce((s, x) => s + x, 0))}</td>
                <td className="whitespace-nowrap px-1 py-1 text-right">
                  <button onClick={() => onEditarTodos(c.linha_chave, Array(12).fill(c.valores[0] || 0))} title="Repetir Janeiro nos 12 meses" className="px-0.5 text-muted hover:text-ink">↔</button>
                  <button onClick={() => reajustarConta(c, onEditarTodos)} title="Reajuste % a partir de um mês" className="px-0.5 text-muted hover:text-ink">%</button>
                  <button onClick={() => onRemover(c.linha_chave)} title="Remover cargo" className="px-0.5 text-red-600 hover:text-red-800">✕</button>
                </td>
              </tr>
            )
          })}
          <tr><td className="sticky left-0 z-10 bg-surface px-2 py-1.5" colSpan={2}><button onClick={() => onAdicionar('folha', 'custo')} className="text-[11.5px] font-semibold text-ink underline decoration-dotted hover:opacity-70">+ adicionar cargo</button></td><td colSpan={13} /></tr>
          <tr className="border-t border-line bg-paper/70 font-semibold" style={{ color: COR_POS }}>
            <td className="sticky left-0 z-10 bg-paper/70 px-2 py-1.5 text-left text-[11px]" colSpan={2}>Folha bruta → Custo (fábrica)</td>
            {totCusto.map((v, i) => <td key={i} className="px-1 py-1.5 text-right tabular-nums">{fmt0(v)}</td>)}
            <td className="px-1.5 py-1.5 text-right tabular-nums">{fmt0(totCusto.reduce((s, x) => s + x, 0))}</td><td />
          </tr>
          <tr className="bg-paper/70 font-semibold" style={{ color: COR_IMP }}>
            <td className="sticky left-0 z-10 bg-paper/70 px-2 py-1.5 text-left text-[11px]" colSpan={2}>Folha bruta → Despesas SG&A</td>
            {totDesp.map((v, i) => <td key={i} className="px-1 py-1.5 text-right tabular-nums">{fmt0(v)}</td>)}
            <td className="px-1.5 py-1.5 text-right tabular-nums">{fmt0(totDesp.reduce((s, x) => s + x, 0))}</td><td />
          </tr>
        </tbody>
      </table>
    </div>
  )
}

/* Benefícios: nome + unidade (mês/dia) + desconto% + valor unitário/pessoa (mês a mês) +
 * "Aplicar a…" (modal com os cargos). Distribuição automática no motor (montarBase). */
function BeneficioGrade({ contas, cargos, onEditar, onEditarTodos, onRenomear, onRemover, onAdicionar, onMeta }: {
  contas: Conta[]; cargos: Conta[]
  onEditar: PreencherProps['onEditar']; onEditarTodos: PreencherProps['onEditarTodos']; onRenomear: PreencherProps['onRenomear']
  onRemover: PreencherProps['onRemover']; onAdicionar: PreencherProps['onAdicionar']; onMeta: PreencherProps['onMeta']
}) {
  const [modal, setModal] = useState<string | null>(null)
  const benefModal = contas.find((c) => c.linha_chave === modal)
  const toggleCargo = (benefChave: string, cargoChave: string, aplic: string[]) => {
    const novo = aplic.includes(cargoChave) ? aplic.filter((x) => x !== cargoChave) : [...aplic, cargoChave]
    onMeta(benefChave, { aplicaveis: novo })
  }
  return (
    <div className="overflow-hidden rounded-xl border border-line bg-surface shadow-card">
      <table className="w-full table-fixed border-collapse text-[10px]">
        <colgroup><col style={{ width: '22%' }} />{MESES.map((m) => <col key={m} />)}<col style={{ width: '8%' }} /><col style={{ width: '4%' }} /></colgroup>
        <thead>
          <tr>
            <th className="sticky left-0 top-0 z-30 bg-paper px-2 py-2 text-left text-[9.5px] font-bold uppercase tracking-wide text-muted">Benefício</th>
            {MESES.map((m) => <th key={m} className="sticky top-0 z-20 bg-paper px-1 py-2 text-right text-[9.5px] font-bold uppercase text-muted">{m}</th>)}
            <th className="sticky top-0 z-20 bg-[#f1f0ec] px-1.5 py-2 text-right text-[9.5px] font-bold uppercase text-ink">Unit/ano</th>
            <th className="sticky top-0 z-20 bg-paper px-1 py-2" />
          </tr>
        </thead>
        <tbody>
          {contas.map((c) => {
            const meta = c.meta ?? {}
            const aplic = meta.aplicaveis ?? []
            return (
              <tr key={c.linha_chave} className="border-b border-line/50 hover:bg-paper/40">
                <td className="sticky left-0 z-10 bg-surface px-2 py-1 text-left">
                  <input value={c.label} onChange={(e) => onRenomear(c.linha_chave, e.target.value)} placeholder="Ex.: Vale-transporte" className="block w-full rounded border border-transparent bg-transparent px-1 py-0.5 text-[10.5px] font-medium text-ink outline-none hover:border-line focus:border-ink/40 focus:bg-white" />
                  <div className="mt-0.5 flex items-center gap-1">
                    <select value={meta.unidade ?? 'mes'} onChange={(e) => onMeta(c.linha_chave, { unidade: e.target.value as 'mes' | 'dia' })} className="rounded border border-line bg-white px-0.5 py-0.5 text-[9px] text-muted outline-none focus:border-ink/40" title="Unidade do valor: por mês ou por dia (× dias úteis)">
                      <option value="mes">/mês</option>
                      <option value="dia">/dia</option>
                    </select>
                    <span className="text-[9px] text-muted" title="Desconto do funcionário (ex.: VT 6% do salário)">desc</span>
                    <input defaultValue={((meta.desconto_pct ?? 0) * 100).toLocaleString('pt-BR')} onBlur={(e) => onMeta(c.linha_chave, { desconto_pct: parseCell(e.target.value) / 100 })} className="w-7 rounded border border-line bg-white px-0.5 py-0.5 text-right text-[9px] text-muted outline-none focus:border-ink/40" title="Desconto do funcionário (%)" />
                    <span className="text-[9px] text-muted">%</span>
                    <button onClick={() => setModal(c.linha_chave)} className="ml-auto rounded border border-line bg-paper px-1 py-0.5 text-[9px] font-semibold text-ink hover:bg-white" title="Escolher quais cargos recebem">Aplicar a ({aplic.length})</button>
                  </div>
                </td>
                {c.valores.map((v, i) => <td key={i} className="px-0.5 py-0.5 text-right"><CelulaNum valor={v} onCommit={(nv) => onEditar(c.linha_chave, i, nv)} /></td>)}
                <td className="overflow-hidden px-1.5 py-1 text-right font-semibold tabular-nums text-ink">{fmt0(c.valores.reduce((s, x) => s + x, 0))}</td>
                <td className="whitespace-nowrap px-1 py-1 text-right">
                  <button onClick={() => onEditarTodos(c.linha_chave, Array(12).fill(c.valores[0] || 0))} title="Repetir Janeiro nos 12 meses" className="px-0.5 text-muted hover:text-ink">↔</button>
                  <button onClick={() => onRemover(c.linha_chave)} title="Remover benefício" className="px-0.5 text-red-600 hover:text-red-800">✕</button>
                </td>
              </tr>
            )
          })}
          <tr><td className="sticky left-0 z-10 bg-surface px-2 py-1.5"><button onClick={() => onAdicionar('beneficio', 'custo')} className="text-[11.5px] font-semibold text-ink underline decoration-dotted hover:opacity-70">+ adicionar benefício</button></td><td colSpan={14} /></tr>
        </tbody>
      </table>
      {benefModal && (
        <div className="fixed inset-0 z-[80] grid place-items-center bg-black/40 p-4">
          <div className="flex max-h-[80vh] w-full max-w-md flex-col rounded-2xl bg-white p-5 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <h3 className="text-[14px] font-bold text-ink">Quem recebe: {benefModal.label || 'benefício'}</h3>
              <button onClick={() => setModal(null)} className="text-muted hover:text-ink" aria-label="Fechar">✕</button>
            </div>
            <p className="mt-0.5 text-[11.5px] text-muted">Marque os cargos que têm direito. O custo é distribuído por pessoa (× quantidade), com o desconto configurado.</p>
            <div className="mt-3 min-h-0 flex-1 overflow-auto rounded-lg border border-line">
              {cargos.length === 0 && <p className="p-4 text-center text-[12px] text-muted">Cadastre os cargos em Salários primeiro.</p>}
              {cargos.map((cg) => {
                const aplic = benefModal.meta?.aplicaveis ?? []
                const on = aplic.includes(cg.linha_chave)
                return (
                  <label key={cg.linha_chave} className="flex cursor-pointer items-center gap-2 border-b border-line/60 px-3 py-1.5 text-[12.5px] hover:bg-paper last:border-0">
                    <input type="checkbox" checked={on} onChange={() => toggleCargo(benefModal.linha_chave, cg.linha_chave, aplic)} className="accent-ink" />
                    <span className="flex-1 text-ink">{cg.label || '(sem nome)'}</span>
                    <span className="text-[11px] text-muted">{cg.quantidade ?? 1} pess. · {cg.grupo === 'despesa' ? 'SG&A' : 'Custo'}</span>
                  </label>
                )
              })}
            </div>
            <div className="mt-3 flex justify-end"><button onClick={() => setModal(null)} className="rounded-lg bg-ink px-3 py-1.5 text-[12px] font-bold text-white hover:brightness-125">Fechar</button></div>
          </div>
        </div>
      )}
    </div>
  )
}

function GradeMensal({ bloco, contas, rotuloItem = 'conta', onEditar, onEditarTodos, onRenomear, onRemover, onAdicionar }: {
  bloco: string; contas: Conta[]; rotuloItem?: string
  onEditar: PreencherProps['onEditar']; onEditarTodos: PreencherProps['onEditarTodos']; onRenomear: PreencherProps['onRenomear']
  onRemover: PreencherProps['onRemover']; onAdicionar: PreencherProps['onAdicionar']
}) {
  const colLabel = rotuloItem.charAt(0).toUpperCase() + rotuloItem.slice(1)
  // agrupa preservando a ordem de aparição do grupo
  const grupos: { nome: string | null; linhas: Conta[] }[] = []
  for (const c of contas) {
    let g = grupos.find((x) => x.nome === (c.grupo ?? null))
    if (!g) { g = { nome: c.grupo ?? null, linhas: [] }; grupos.push(g) }
    g.linhas.push(c)
  }
  const totalBloco = zero12()
  for (const c of contas) c.valores.forEach((v, i) => { totalBloco[i] += v })
  const grupoPadrao = bloco === 'folha' ? 'Folha' : bloco === 'capex' ? 'Investimentos' : bloco === 'financeiro' ? 'Financeiro' : bloco === 'custo' ? 'Custos diretos' : null

  const replicar = (c: Conta) => onEditarTodos(c.linha_chave, Array(12).fill(c.valores[0] || 0))
  const reajustar = (c: Conta) => {
    const ps = window.prompt('Reajuste de quantos % (ex.: 5)?', '5'); if (ps === null) return
    const ms = window.prompt('A partir de qual mês? (1 = Jan … 12 = Dez)', '6'); if (ms === null) return
    const pct = parseCell(ps) / 100; const de = Math.max(1, Math.min(12, Math.round(parseCell(ms)))) - 1
    onEditarTodos(c.linha_chave, c.valores.map((v, i) => (i >= de ? Math.round(v * (1 + pct) * 100) / 100 : v)))
  }

  return (
    <div className="overflow-hidden rounded-xl border border-line bg-surface shadow-card">
      <table className="w-full table-fixed border-collapse text-[10px]">
        <colgroup><col style={{ width: '17%' }} />{MESES.map((m) => <col key={m} />)}<col style={{ width: '7.5%' }} /><col style={{ width: '4%' }} /></colgroup>
        <thead>
          <tr>
            <th className="sticky left-0 top-0 z-30 bg-paper px-2 py-2 text-left text-[9.5px] font-bold uppercase tracking-wide text-muted">{colLabel}</th>
            {MESES.map((m) => <th key={m} className="sticky top-0 z-20 bg-paper px-1 py-2 text-right text-[9.5px] font-bold uppercase text-muted">{m}</th>)}
            <th className="sticky top-0 z-20 bg-[#f1f0ec] px-1.5 py-2 text-right text-[9.5px] font-bold uppercase text-ink">Anual</th>
            <th className="sticky top-0 z-20 bg-paper px-1 py-2" />
          </tr>
        </thead>
        <tbody>
          {grupos.map((g) => {
            const subt = zero12(); g.linhas.forEach((c) => c.valores.forEach((v, i) => { subt[i] += v }))
            return (
              <Fragment key={g.nome ?? '—'}>
                {g.nome && (
                  <tr className="bg-paper">
                    <td className="sticky left-0 z-10 whitespace-nowrap bg-paper px-3 py-1 text-left text-[10.5px] font-bold uppercase tracking-wide text-ink">{g.nome}</td>
                    <td colSpan={13} className="bg-paper" />
                  </tr>
                )}
                {g.linhas.map((c) => (
                  <tr key={c.linha_chave} className="border-b border-line/50 hover:bg-paper/40">
                    <td className="sticky left-0 z-10 bg-surface px-2 py-1 text-left">
                      <input value={c.label} onChange={(e) => onRenomear(c.linha_chave, e.target.value)} className="w-full rounded border border-transparent bg-transparent px-1 py-0.5 text-[10px] text-ink outline-none hover:border-line focus:border-ink/40 focus:bg-white" />
                    </td>
                    {c.valores.map((v, i) => <td key={i} className="px-0.5 py-0.5 text-right"><CelulaNum valor={v} onCommit={(nv) => onEditar(c.linha_chave, i, nv)} /></td>)}
                    <td className="overflow-hidden px-1.5 py-1 text-right font-semibold tabular-nums text-ink">{fmt0(c.valores.reduce((s, x) => s + x, 0))}</td>
                    <td className="whitespace-nowrap px-2 py-1 text-right">
                      <button onClick={() => replicar(c)} title="Repetir o valor de Janeiro nos 12 meses" className="px-1 text-muted hover:text-ink">↔</button>
                      <button onClick={() => reajustar(c)} title="Reajuste % a partir de um mês" className="px-1 text-muted hover:text-ink">%</button>
                      <button onClick={() => onRemover(c.linha_chave)} title="Remover conta" className="px-1 text-red-600 hover:text-red-800">✕</button>
                    </td>
                  </tr>
                ))}
                <tr><td className="sticky left-0 z-10 whitespace-nowrap bg-surface px-3 py-1"><button onClick={() => onAdicionar(bloco, g.nome)} className="text-[11px] font-semibold text-ink underline decoration-dotted hover:opacity-70">+ adicionar {rotuloItem}{g.nome && rotuloItem === 'conta' ? ` em ${g.nome}` : ''}</button></td><td colSpan={13} /></tr>
              </Fragment>
            )
          })}
          {grupos.length === 0 && (
            <tr><td className="sticky left-0 z-10 whitespace-nowrap bg-surface px-3 py-2"><button onClick={() => onAdicionar(bloco, grupoPadrao)} className="text-[11.5px] font-semibold text-ink underline decoration-dotted hover:opacity-70">+ adicionar {rotuloItem}</button></td><td colSpan={13} /></tr>
          )}
          <tr className="border-t-2 border-line bg-paper font-bold text-ink">
            <td className="sticky left-0 z-10 bg-paper px-3 py-2 text-left">Total</td>
            {totalBloco.map((v, i) => <td key={i} className="px-2 py-2 text-right tabular-nums">{fmt0(v)}</td>)}
            <td className="px-3 py-2 text-right tabular-nums">{fmt0(totalBloco.reduce((s, x) => s + x, 0))}</td>
            <td />
          </tr>
        </tbody>
      </table>
    </div>
  )
}

function FolhaResumo({ salarioAnual, beneficioAnual, premissas: p }: { salarioAnual: number; beneficioAnual: number; premissas: Premissas }) {
  const r = resumoFolha(salarioAnual, beneficioAnual, p)
  const fatorLP = (1 + p.decimo_pct + p.ferias_pct) * (1 + p.fgts_pct + p.patronal_pct + p.rat_pct * p.fap + p.terceiros_pct)
  const fatorSimples = (1 + p.decimo_pct + p.ferias_pct) * (1 + p.fgts_pct)
  const Item = ({ lbl, v, cor, bold }: { lbl: string; v: string; cor?: string; bold?: boolean }) => (
    <div className="flex items-center justify-between gap-3 border-b border-line/50 py-1 text-[12px] last:border-0">
      <span style={{ color: bold ? '#1b1815' : '#8a8078', fontWeight: bold ? 700 : 400 }}>{lbl}</span>
      <span className="tabular-nums" style={{ color: cor ?? '#1b1815', fontWeight: bold ? 700 : 600 }}>{v}</span>
    </div>
  )
  return (
    <div className="grid gap-3 lg:grid-cols-2">
      <div className="rounded-xl border border-line bg-surface p-3.5 shadow-card">
        <h3 className="mb-1.5 text-[12px] font-bold text-ink">Composição do custo <span className="font-normal text-muted">(ano)</span></h3>
        <Item lbl="Salários (folha bruta)" v={reais(r.salario)} />
        <Item lbl={`13º — provisão (${pctFixo(p.decimo_pct)})`} v={reais(r.decimo)} />
        <Item lbl={`Férias + 1/3 — provisão (${pctFixo(p.ferias_pct)})`} v={reais(r.ferias)} />
        <Item lbl="= Base com provisões" v={reais(r.baseProv)} bold />
        <Item lbl={`FGTS (${pctFixo(p.fgts_pct)}) — todos`} v={reais(r.fgts)} />
        <Item lbl={`INSS patronal (${pctFixo(p.patronal_pct)}) — só LP/Real`} v={reais(r.inss)} cor={COR_IMP} />
        <Item lbl={`RAT×FAP (${pctFixo(p.rat_pct * p.fap)}) — só LP/Real`} v={reais(r.rat)} cor={COR_IMP} />
        <Item lbl={`Terceiros (${pctFixo(p.terceiros_pct)}) — só LP/Real`} v={reais(r.terceiros)} cor={COR_IMP} />
        <Item lbl="Benefícios (VT/VR/cesta) — sem encargos" v={reais(r.beneficio)} />
      </div>
      <div className="rounded-xl border border-line bg-surface p-3.5 shadow-card">
        <h3 className="mb-1.5 text-[12px] font-bold text-ink">Custo total da folha <span className="font-normal text-muted">(ano)</span></h3>
        <Item lbl="Simples (só FGTS + benefícios)" v={reais(r.custoSimples)} cor={COR_POS} bold />
        <Item lbl="Lucro Presumido / Real (todos os encargos)" v={reais(r.custoLpReal)} cor={COR_POS} bold />
        <p className="mt-2 text-[11px] leading-snug text-muted">Fator de custo sobre o salário: <b className="text-ink">{fatorLP.toLocaleString('pt-BR', { maximumFractionDigits: 2 })}×</b> no LP/Real e <b className="text-ink">{fatorSimples.toLocaleString('pt-BR', { maximumFractionDigits: 2 })}×</b> no Simples (encargos compõem sobre a base com provisões). No <b className="text-ink">Simples</b> o INSS patronal está no DAS. Alíquotas em <b className="text-ink">Premissas</b>.</p>
      </div>
    </div>
  )
}

// % das premissas que são percentuais (p/ formatar o histórico de forma consistente).
const PREM_PCT = new Set(PREMISSAS_META.filter((m) => m.pct).map((m) => m.chave as string))
const fmtPremValor = (chave: string, v: number | null) =>
  v == null ? '—' : PREM_PCT.has(chave) ? pctFixo(v) : v.toLocaleString('pt-BR', { maximumFractionDigits: 4 })

interface PremLog { chave: string; label: string | null; grupo: string | null; valor_de: number | null; valor_para: number | null; alterado_por: string | null; alterado_em: string | null }

function PremissasEditor({ premissas, onPremissa, versaoId, logRefresh }: { premissas: Premissas; onPremissa: (c: keyof Premissas, v: number) => void; versaoId: number | null; logRefresh: number }) {
  const grupos = Array.from(new Set(PREMISSAS_META.map((m) => m.grupo)))
  const [log, setLog] = useState<PremLog[]>([])
  const [logErro, setLogErro] = useState(false)

  useEffect(() => {
    let vivo = true
    ;(async () => {
      if (versaoId == null || !supabase) { setLog([]); return }
      const { data, error } = await supabase.from('fin_orcamento_premissa_log')
        .select('chave, label, grupo, valor_de, valor_para, alterado_por, alterado_em')
        .eq('versao_id', versaoId).order('alterado_em', { ascending: false }).limit(50)
      if (!vivo) return
      if (error) { setLogErro(true); setLog([]); return }
      setLogErro(false); setLog((data ?? []) as PremLog[])
    })()
    return () => { vivo = false }
  }, [versaoId, logRefresh])

  const fmtQuando = (iso: string | null) => {
    if (!iso) return ''
    const d = new Date(iso)
    return isNaN(d.getTime()) ? '' : d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {grupos.map((g) => (
          <div key={g} className="rounded-xl border border-line bg-surface p-3 shadow-card">
            <h3 className="mb-2 text-[12px] font-bold text-ink">{g}</h3>
            <div className="flex flex-col gap-1.5">
              {PREMISSAS_META.filter((m) => m.grupo === g).map((m) => {
                const val = premissas[m.chave]
                return (
                  <label key={m.chave} className="flex items-center gap-2 text-[11.5px]">
                    <span className="min-w-0 flex-1 text-muted">{m.label}</span>
                    <input
                      defaultValue={m.pct ? (val * 100).toLocaleString('pt-BR', { maximumFractionDigits: 4 }) : String(val).replace('.', ',')}
                      onBlur={(e) => { const n = parseCell(e.target.value); onPremissa(m.chave, m.pct ? n / 100 : n) }}
                      className="w-20 rounded border border-line bg-white px-1.5 py-0.5 text-right tabular-nums outline-none focus:border-ink/40" />
                    <span className="w-3 text-[10px] text-muted">{m.pct ? '%' : ''}</span>
                  </label>
                )
              })}
            </div>
          </div>
        ))}
      </div>

      {/* Histórico de alterações (auditoria) — quem/quando/de→para. Registrado ao Salvar. */}
      <div className="rounded-xl border border-line bg-surface p-3.5 shadow-card">
        <div className="flex items-center gap-2">
          <h3 className="text-[12px] font-bold text-ink">Histórico de alterações</h3>
          <span className="text-[10.5px] text-muted">quem alterou cada premissa, quando e o valor anterior → novo</span>
        </div>
        {logErro ? (
          <p className="mt-2 text-[11.5px] text-muted">Rode <code className="rounded bg-paper px-1">fin-orcamento-auditoria.sql</code> no Supabase para ativar o log.</p>
        ) : log.length === 0 ? (
          <p className="mt-2 text-[11.5px] text-muted">Nenhuma alteração registrada nesta versão ainda. As próximas edições de premissas aparecem aqui ao salvar.</p>
        ) : (
          <div className="mt-2 overflow-x-auto">
            <table className="w-full border-collapse text-[11.5px]">
              <thead>
                <tr className="text-left text-[10px] font-bold uppercase tracking-wide text-muted">
                  <th className="px-2 py-1.5">Quando</th>
                  <th className="px-2 py-1.5">Quem</th>
                  <th className="px-2 py-1.5">Premissa</th>
                  <th className="px-2 py-1.5 text-right">De</th>
                  <th className="px-2 py-1.5 text-right">Para</th>
                </tr>
              </thead>
              <tbody>
                {log.map((l, i) => (
                  <tr key={i} className="border-t border-line/60">
                    <td className="whitespace-nowrap px-2 py-1.5 tabular-nums text-muted">{fmtQuando(l.alterado_em)}</td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-ink">{l.alterado_por ?? '—'}</td>
                    <td className="px-2 py-1.5 text-ink">{l.label ?? l.chave}{l.grupo ? <span className="text-muted"> · {l.grupo}</span> : null}</td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-right tabular-nums text-muted">{fmtPremValor(l.chave, l.valor_de)}</td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-right font-semibold tabular-nums text-ink">{fmtPremValor(l.chave, l.valor_para)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}

/* ------- entrada do módulo (registrada no registry como orcamento) ------- */
export function Orcamento(): ReactNode {
  return <OrcamentoView />
}
