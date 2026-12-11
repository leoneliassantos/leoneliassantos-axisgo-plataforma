import { useCallback, useEffect, useMemo, useState } from 'react'
import { useAuth } from '../../auth/AuthContext'
import { podeVerValorFornecedor, podeConciliar, podeFecharOficial, podeReabrir } from '../../auth/types'
import { PainelOpcoes, BotaoOpcoes, SecaoPainel } from '../../components/PainelOpcoes'
import { Modal, BtnPrimary, BtnGhost } from './Modal'
import { fmtBRL, fmtBRfull, fmtMesAno, fmtBRDataHora, inicioMes, fimMes, ANO_MIN, ANO_MAX } from './helpers'
import {
  loadCadastros, loadPedidos, type Cadastros, type Pedido,
  type StatusFechamento, type FechamentoPatch,
} from './data'

/** Uma linha de cobrança — um item (oficina) ou uma aplicação (logomarca). */
export interface LinhaFechamento {
  key: string              // única: oficina = produtoId; logomarca = produtoId + '|' + tipo
  produtoId: string
  tipo?: string            // só logomarca (Bordado/Silk/DTF)
  fornecedorId: string | null
  fornecedor: string
  cliente: string
  peca: string
  qtd: number
  valorUnit: number
  valorTotal: number       // nosso valor = qtd × valorUnit
  mesFechamento: string
  dataEnvio: string
  dataPedido: string
  status: StatusFechamento
  ignorada: boolean        // true = tirado da Cobrança (limpeza de legados)
  valorCobrado: number | null      // total cobrado pelo fornecedor (= qtdCobrada × valorUnitCobrado)
  qtdCobrada: number | null        // qtd que o fornecedor pôs no relatório (conferência)
  valorUnitCobrado: number | null  // valor unitário que o fornecedor pôs no relatório
  conciliadoPor: string
  conciliadoEm: string
  fechadoPor: string
  fechadoEm: string
}

/** Liga a tela genérica à fonte concreta (oficina ou logomarca). */
export interface AdapterCobranca {
  eyebrow: string
  titulo: string
  subtitulo: string
  entidade: string            // 'Oficina' | 'Logomarca' (rótulo do botão/mensagens)
  temTipo: boolean            // mostra a coluna Tipo
  buscaPlaceholder: string
  exportSheet: string
  exportPrefixoArquivo: string
  montarLinhas: (pedidos: Pedido[], cadastros: Cadastros) => LinhaFechamento[]
  salvarCobranca: (linha: LinhaFechamento, c: { qtd: number | null; unit: number | null; total: number | null }) => Promise<void>
  salvarStatus: (linhas: LinhaFechamento[], patch: FechamentoPatch) => Promise<void>
  salvarIgnorar: (linhas: LinhaFechamento[], ignorada: boolean) => Promise<void>
}

type Acao = 'analise' | 'oficial' | 'reabrir' | 'ignorar' | 'restaurar'
type StatusFiltro = StatusFechamento | 'todos' | 'ignorados'

const STATUS_LABEL: Record<StatusFechamento, string> = {
  aberto: 'Aberto',
  em_analise: 'Em análise',
  fechado: 'Fechado',
}
const STATUS_CLASSE: Record<StatusFechamento, string> = {
  aberto: 'bg-paper text-muted border border-line',
  em_analise: 'bg-brand/10 text-brand border border-brand/30',
  fechado: 'bg-pos/10 text-pos border border-pos/30',
}

// Data de referência da cobrança = quando a peça foi ENVIADA para a oficina/logomarca
// (a cobrança acontece no envio, não na criação do pedido). A data de envio é
// obrigatória para o item aparecer (ver adapters), então sempre existe aqui.
const dataRef = (l: LinhaFechamento) => l.dataEnvio || l.dataPedido

export function CobrancaFechamento({ adapter }: { adapter: AdapterCobranca }) {
  const { user } = useAuth()
  const role = user?.role
  const canConciliar = role ? podeConciliar(role) : false
  const canOficial = role ? podeFecharOficial(role) : false
  const canReabrir = role ? podeReabrir(role) : false
  const canIgnorar = canConciliar // quem concilia pode limpar legados (ignorar/restaurar)

  const [loading, setLoading] = useState(true)
  const [erro, setErro] = useState<string | null>(null)
  const [cadastros, setCadastros] = useState<Cadastros>({ clientes: [], uniformes: [], cores: [], tecidos: [], fornecedores: [] })
  const [pedidos, setPedidos] = useState<Pedido[]>([])

  const [dataDe, setDataDe] = useState(inicioMes())
  const [dataAte, setDataAte] = useState(fimMes())
  const [fornecedorId, setFornecedorId] = useState('')
  const [statusFiltro, setStatusFiltro] = useState<StatusFiltro>('aberto')
  const [busca, setBusca] = useState('')
  const [painelAberto, setPainelAberto] = useState(false)

  const [sel, setSel] = useState<Set<string>>(new Set())
  const [cobrado, setCobrado] = useState<Record<string, { qtd: number | null; unit: number | null }>>({}) // overrides salvos nesta sessão
  const [draftQtd, setDraftQtd] = useState<Record<string, string>>({})      // qtd cobrada em edição
  const [draftUnit, setDraftUnit] = useState<Record<string, string>>({})    // valor unit. cobrado em edição
  const [modal, setModal] = useState<{ acao: Acao; linhas: LinhaFechamento[] } | null>(null)
  const [salvando, setSalvando] = useState(false)

  const carregar = useCallback(async () => {
    setLoading(true); setErro(null)
    try {
      const [cad, peds] = await Promise.all([loadCadastros(), loadPedidos()])
      setCadastros(cad); setPedidos(peds)
      setSel(new Set()); setCobrado({}); setDraftQtd({}); setDraftUnit({})
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Falha ao carregar.')
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => { carregar() }, [carregar])

  // Troca de filtro limpa a seleção (evita misturar itens de status diferentes).
  useEffect(() => { setSel(new Set()) }, [dataDe, dataAte, fornecedorId, statusFiltro, busca])

  const linhas = useMemo(() => adapter.montarLinhas(pedidos, cadastros), [pedidos, cadastros, adapter])

  // Qtd / valor unit. cobrados efetivos (override desta sessão tem prioridade sobre o carregado).
  const qtdCobradaDe = useCallback(
    (l: LinhaFechamento) => (l.key in cobrado ? cobrado[l.key].qtd : l.qtdCobrada),
    [cobrado],
  )
  const unitCobradoDe = useCallback(
    (l: LinhaFechamento) => (l.key in cobrado ? cobrado[l.key].unit : l.valorUnitCobrado),
    [cobrado],
  )
  // Valor cobrado = qtd × valor unit (quando ambos informados); senão o total gravado (legado).
  const valorCobradoDe = useCallback(
    (l: LinhaFechamento) => {
      const q = qtdCobradaDe(l), u = unitCobradoDe(l)
      return q != null && u != null ? q * u : l.valorCobrado
    },
    [qtdCobradaDe, unitCobradoDe],
  )

  const fornecedoresPresentes = useMemo(() => {
    const m = new Map<string, string>()
    for (const l of linhas) if (l.fornecedorId) m.set(l.fornecedorId, l.fornecedor)
    return [...m.entries()].map(([id, nome]) => ({ id, nome })).sort((a, b) => a.nome.localeCompare(b.nome))
  }, [linhas])

  const visiveis = useMemo(() => {
    const t = busca.trim().toLowerCase()
    return linhas
      .filter((l) => {
        const verIgnorados = statusFiltro === 'ignorados'
        // "Ignorados" mostra só os ignorados; os demais status escondem os ignorados.
        if (verIgnorados ? !l.ignorada : l.ignorada) return false
        const d = dataRef(l)
        if (dataDe && (!d || d < dataDe)) return false
        if (dataAte && (!d || d > dataAte)) return false
        if (fornecedorId && l.fornecedorId !== fornecedorId) return false
        if (!verIgnorados && statusFiltro !== 'todos' && l.status !== statusFiltro) return false
        if (t && ![l.fornecedor, l.cliente, l.peca, l.tipo ?? ''].join(' ').toLowerCase().includes(t)) return false
        return true
      })
      .sort((a, b) =>
        dataRef(b).localeCompare(dataRef(a)) ||
        b.mesFechamento.localeCompare(a.mesFechamento) ||
        b.dataPedido.localeCompare(a.dataPedido),
      )
  }, [linhas, dataDe, dataAte, fornecedorId, statusFiltro, busca])

  // A ação que o usuário atual pode aplicar a cada linha, conforme o status dela.
  const acaoDaLinha = useCallback((l: LinhaFechamento): Acao | null => {
    if (l.status === 'aberto' && canConciliar) return 'analise'
    if (l.status === 'em_analise' && canOficial) return 'oficial'
    if (l.status === 'fechado' && canReabrir) return 'reabrir'
    return null
  }, [canConciliar, canOficial, canReabrir])

  const selecionaveis = useMemo(() => visiveis.filter((l) => acaoDaLinha(l) || canIgnorar), [visiveis, acaoDaLinha, canIgnorar])
  const selecionadas = useMemo(() => visiveis.filter((l) => sel.has(l.key)), [visiveis, sel])

  const porAcao = (acao: Acao) => selecionadas.filter((l) => acaoDaLinha(l) === acao)

  const resumoSel = useMemo(() => {
    const nosso = selecionadas.reduce((s, l) => s + l.valorTotal, 0)
    const cobr = selecionadas.reduce((s, l) => s + (valorCobradoDe(l) ?? 0), 0)
    return { qtd: selecionadas.length, nosso, cobrado: cobr, dif: cobr - nosso }
  }, [selecionadas, valorCobradoDe])

  const totais = useMemo(() => {
    const valor = visiveis.reduce((s, l) => s + l.valorTotal, 0)
    const cobrado = visiveis.reduce((s, l) => s + (valorCobradoDe(l) ?? 0), 0)
    const pecas = visiveis.reduce((s, l) => s + l.qtd, 0)
    const forn = new Set(visiveis.map((l) => l.fornecedor)).size
    return { valor, cobrado, dif: cobrado - valor, pecas, itens: visiveis.length, forn }
  }, [visiveis, valorCobradoDe])

  function toggle(key: string) {
    setSel((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n })
  }
  function toggleTodos() {
    const todas = selecionaveis.map((l) => l.key)
    const marcadas = todas.every((k) => sel.has(k))
    setSel(marcadas ? new Set() : new Set(todas))
  }

  const parseNum = (s: string | undefined, atual: number | null): number | null => {
    if (s === undefined) return atual                 // campo não editado nesta sessão
    return s.trim() === '' ? null : (Number(s.replace(',', '.')) || 0)
  }
  async function salvarCobranca(l: LinhaFechamento) {
    const qtd = parseNum(draftQtd[l.key], qtdCobradaDe(l))
    const unit = parseNum(draftUnit[l.key], unitCobradoDe(l))
    setDraftQtd((d) => { const n = { ...d }; delete n[l.key]; return n })
    setDraftUnit((d) => { const n = { ...d }; delete n[l.key]; return n })
    if (qtd === qtdCobradaDe(l) && unit === unitCobradoDe(l)) return   // nada mudou
    const total = qtd != null && unit != null ? qtd * unit : null
    try {
      await adapter.salvarCobranca(l, { qtd, unit, total })
      setCobrado((c) => ({ ...c, [l.key]: { qtd, unit } }))
    } catch {
      setErro('Falha ao salvar a cobrança conferida.')
    }
  }

  async function executar() {
    if (!modal) return
    setSalvando(true)
    try {
      if (modal.acao === 'ignorar' || modal.acao === 'restaurar') {
        await adapter.salvarIgnorar(modal.linhas, modal.acao === 'ignorar')
      } else {
        const nome = user?.nome || 'Usuário'
        const agora = new Date().toISOString()
        const patch: FechamentoPatch =
          modal.acao === 'analise' ? { status: 'em_analise', conciliadoPor: nome, conciliadoEm: agora }
          : modal.acao === 'oficial' ? { status: 'fechado', fechadoPor: nome, fechadoEm: agora }
          : { status: 'aberto', conciliadoPor: null, conciliadoEm: null, fechadoPor: null, fechadoEm: null }
        await adapter.salvarStatus(modal.linhas, patch)
      }
      setModal(null)
      await carregar()
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Falha ao salvar.')
    } finally {
      setSalvando(false)
    }
  }

  async function exportar() {
    const XLSX = await import('xlsx')
    const dados = visiveis.map((l) => {
      const vc = valorCobradoDe(l)
      const qCob = qtdCobradaDe(l)
      const uCob = unitCobradoDe(l)
      return {
        Fornecedor: l.fornecedor,
        Cliente: l.cliente,
        Peça: l.peca,
        ...(adapter.temTipo ? { Tipo: l.tipo ?? '' } : {}),
        'Qtde de peças': l.qtd,
        'Valor unitário': l.valorUnit,
        'Nosso valor': l.valorTotal,
        'Qtd cobrada': qCob ?? '',
        'Valor unit. cobrado': uCob ?? '',
        'Valor cobrado': vc ?? '',
        Diferença: vc != null ? vc - l.valorTotal : '',
        Status: STATUS_LABEL[l.status],
        'Conciliado por': l.conciliadoPor,
        'Fechado por': l.fechadoPor,
        'Mês de fechamento': fmtMesAno(l.mesFechamento),
        'Data de envio': fmtBRfull(l.dataEnvio),
        'Data do pedido': fmtBRfull(l.dataPedido),
      }
    })
    const ws = XLSX.utils.json_to_sheet(dados)
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, adapter.exportSheet)
    const periodo = dataDe === dataAte ? fmtBRfull(dataDe) : `${fmtBRfull(dataDe) || '...'} a ${fmtBRfull(dataAte) || '...'}`
    XLSX.writeFile(wb, `${adapter.exportPrefixoArquivo} - ${periodo}.xlsx`.replace(/\//g, '-'))
  }

  if (user && !podeVerValorFornecedor(user.role))
    return <div className="mx-auto mt-10 max-w-lg rounded-xl border border-line bg-surface p-6 text-center text-muted">Seu perfil não tem acesso ao relatório de cobrança.</div>
  if (loading) return <div className="py-20 text-center text-muted">Carregando…</div>
  if (erro) return <div className="mx-auto mt-10 max-w-lg rounded-xl border border-neg/30 bg-neg/5 p-5 text-center text-neg">{erro}</div>

  const th = 'sticky top-0 z-10 bg-paper px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-wide text-muted'
  const td = 'px-3 py-2.5 text-sm text-ink'
  const inp = 'rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink focus:border-ink/40 focus:outline-none'
  const colSpanInfo = 3 + (adapter.temTipo ? 1 : 0) + 1 // checkbox + fornecedor + cliente + peça (+ tipo)
  const filtrosAtivos = (fornecedorId ? 1 : 0) + (busca.trim() ? 1 : 0) + (statusFiltro !== 'aberto' ? 1 : 0)

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="text-[12px] font-semibold uppercase tracking-[0.14em] text-muted">{adapter.eyebrow}</div>
          <h1 className="mt-1 font-serif text-2xl font-semibold text-ink">{adapter.titulo}</h1>
          <p className="mt-1 text-sm text-muted">{adapter.subtitulo}</p>
        </div>
        <BotaoOpcoes onClick={() => setPainelAberto(true)} ativos={filtrosAtivos} />
      </div>

      <PainelOpcoes aberto={painelAberto} onClose={() => setPainelAberto(false)}>
        <SecaoPainel titulo="Filtros">
          <div>
            <p className="mb-1.5 text-[12px] font-medium text-muted">Período (data de envio)</p>
            <div className="flex items-center gap-1.5">
              <input type="date" className={inp} value={dataDe} min={`${ANO_MIN}-01-01`} max={`${ANO_MAX}-12-31`} onChange={(e) => setDataDe(e.target.value)} />
              <span className="text-[12px] text-muted">a</span>
              <input type="date" className={inp} value={dataAte} min={`${ANO_MIN}-01-01`} max={`${ANO_MAX}-12-31`} onChange={(e) => setDataAte(e.target.value)} />
            </div>
            <button type="button" onClick={() => { setDataDe(''); setDataAte('') }} className="mt-1.5 text-[12px] font-semibold text-brand hover:underline">Todo o período</button>
          </div>
          <div>
            <p className="mb-1.5 text-[12px] font-medium text-muted">Fornecedor</p>
            <select className={`${inp} w-full`} value={fornecedorId} onChange={(e) => setFornecedorId(e.target.value)}>
              <option value="">Todos</option>
              {fornecedoresPresentes.map((f) => <option key={f.id} value={f.id}>{f.nome}</option>)}
            </select>
          </div>
          <div>
            <p className="mb-1.5 text-[12px] font-medium text-muted">Status</p>
            <select className={`${inp} w-full`} value={statusFiltro} onChange={(e) => setStatusFiltro(e.target.value as StatusFiltro)}>
              <option value="aberto">Abertos</option>
              <option value="em_analise">Em análise</option>
              <option value="fechado">Fechados</option>
              <option value="todos">Todos</option>
              {canIgnorar && <option value="ignorados">Ignorados</option>}
            </select>
          </div>
          <div>
            <p className="mb-1.5 text-[12px] font-medium text-muted">Buscar</p>
            <input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder={adapter.buscaPlaceholder} className={`${inp} w-full`} />
          </div>
        </SecaoPainel>
        <SecaoPainel titulo="Exportar">
          <button type="button" onClick={exportar} disabled={visiveis.length === 0} className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-ink px-3 py-2.5 text-[13px] font-bold text-surface transition hover:bg-ink/90 disabled:opacity-40">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3v12m0 0 4-4m-4 4-4-4" /><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" /></svg>
            Exportar para Excel
          </button>
        </SecaoPainel>
      </PainelOpcoes>

      {/* Resumo */}
      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Kpi label="Valor total (nosso)" valor={fmtBRL(totais.valor)} destaque />
        <Kpi label={adapter.temTipo ? 'Aplicações' : 'Itens'} valor={String(totais.itens)} />
        <Kpi label="Peças" valor={totais.pecas.toLocaleString('pt-BR')} />
        <Kpi label="Fornecedores" valor={String(totais.forn)} />
      </div>

      {/* Barra de ação (aparece com seleção) */}
      {selecionadas.length > 0 && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-brand/30 bg-brand/5 px-4 py-3">
          <div className="text-sm text-ink">
            <b>{resumoSel.qtd}</b> selecionado(s) · Nosso <b className="tabular-nums">{fmtBRL(resumoSel.nosso)}</b> · Cobrado <b className="tabular-nums">{fmtBRL(resumoSel.cobrado)}</b> · Diferença{' '}
            <b className={`tabular-nums ${resumoSel.dif > 0 ? 'text-neg' : resumoSel.dif < 0 ? 'text-pos' : 'text-muted'}`}>{fmtBRL(resumoSel.dif)}</b>
          </div>
          <div className="flex flex-wrap gap-2">
            {statusFiltro === 'ignorados' ? (
              canIgnorar && (
                <button type="button" disabled={selecionadas.length === 0} onClick={() => setModal({ acao: 'restaurar', linhas: selecionadas })}
                  className="rounded-lg bg-ink px-3 py-2 text-sm font-semibold text-surface transition hover:bg-ink/90 disabled:opacity-40">Restaurar para a Cobrança</button>
              )
            ) : (
              <>
                {canConciliar && (
                  <button type="button" disabled={porAcao('analise').length === 0} onClick={() => setModal({ acao: 'analise', linhas: porAcao('analise') })}
                    className="rounded-lg bg-ink px-3 py-2 text-sm font-semibold text-surface transition hover:bg-ink/90 disabled:opacity-40">Fechar {adapter.entidade}</button>
                )}
                {canOficial && (
                  <button type="button" disabled={porAcao('oficial').length === 0} onClick={() => setModal({ acao: 'oficial', linhas: porAcao('oficial') })}
                    className="rounded-lg bg-pos px-3 py-2 text-sm font-semibold text-white transition hover:brightness-110 disabled:opacity-40">Fechamento oficial</button>
                )}
                {canReabrir && (
                  <button type="button" disabled={porAcao('reabrir').length === 0} onClick={() => setModal({ acao: 'reabrir', linhas: porAcao('reabrir') })}
                    className="rounded-lg border border-line px-3 py-2 text-sm font-semibold text-ink transition hover:bg-paper disabled:opacity-40">Reabrir</button>
                )}
                {canIgnorar && (
                  <button type="button" disabled={selecionadas.length === 0} onClick={() => setModal({ acao: 'ignorar', linhas: selecionadas })}
                    className="rounded-lg border border-line px-3 py-2 text-sm font-semibold text-muted transition hover:bg-paper disabled:opacity-40" title="Tirar da Cobrança (limpeza de legados). Reversível em Status → Ignorados.">Ignorar</button>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {visiveis.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-line bg-surface p-12 text-center text-muted">
          Nenhuma cobrança {dataDe || dataAte || busca || fornecedorId ? 'com esse filtro' : 'neste status'}.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-line bg-surface">
          <table className="w-full border-collapse">
            <thead>
              <tr>
                <th className={`${th} w-10`}>
                  <input type="checkbox" aria-label="Selecionar todos" className="accent-ink" disabled={selecionaveis.length === 0}
                    ref={(el) => { if (el) el.indeterminate = selecionadas.length > 0 && selecionadas.length < selecionaveis.length }}
                    checked={selecionaveis.length > 0 && selecionaveis.every((l) => sel.has(l.key))} onChange={toggleTodos} />
                </th>
                <th className={th}>Fornecedor</th>
                <th className={th}>Cliente</th>
                <th className={th}>Peça</th>
                {adapter.temTipo && <th className={th}>Tipo</th>}
                <th className={`${th} text-right`}>Qtde</th>
                <th className={`${th} text-right`}>Valor unitário</th>
                <th className={`${th} text-right`}>Nosso valor</th>
                <th className={`${th} text-right`}>Qtd cobrada</th>
                <th className={`${th} text-right`}>Valor unit. cobrado</th>
                <th className={`${th} text-right`}>Valor cobrado</th>
                <th className={`${th} text-right`}>Diferença</th>
                <th className={th}>Status</th>
              </tr>
            </thead>
            <tbody>
              {visiveis.map((l) => {
                const podeAgir = acaoDaLinha(l) !== null || canIgnorar
                const editavel = l.status === 'aberto' && canConciliar
                const vc = valorCobradoDe(l)
                const qCob = qtdCobradaDe(l)
                const uCob = unitCobradoDe(l)
                const dif = vc != null ? vc - l.valorTotal : null
                const tip = l.status === 'fechado' ? `Fechado por ${l.fechadoPor || '—'} em ${fmtBRDataHora(l.fechadoEm) || '—'}`
                  : l.status === 'em_analise' ? `Conciliado por ${l.conciliadoPor || '—'} em ${fmtBRDataHora(l.conciliadoEm) || '—'}`
                  : 'Aberto — aguardando conciliação'
                return (
                  <tr key={l.key} className={`border-t border-line-2 hover:bg-paper ${sel.has(l.key) ? 'bg-brand/5' : ''}`}>
                    <td className={td}>
                      {podeAgir
                        ? <input type="checkbox" className="accent-ink" checked={sel.has(l.key)} onChange={() => toggle(l.key)} aria-label={`Selecionar ${l.peca}`} />
                        : <span className="block h-4 w-4" />}
                    </td>
                    <td className={`${td} font-medium`}>{l.fornecedor}</td>
                    <td className={td}>{l.cliente}</td>
                    <td className={td}>{l.peca}</td>
                    {adapter.temTipo && <td className={td}>{l.tipo}</td>}
                    <td className={`${td} tnum text-right`}>{l.qtd.toLocaleString('pt-BR')}</td>
                    <td className={`${td} tnum text-right`}>{fmtBRL(l.valorUnit)}</td>
                    <td className={`${td} tnum text-right`}>{fmtBRL(l.valorTotal)}</td>
                    {/* Qtd cobrada pelo fornecedor (editável). Vermelho se diferir da nossa qtd. */}
                    <td className={`${td} text-right`}>
                      {editavel ? (
                        <input type="number" min={0} step="1" inputMode="numeric"
                          className="w-20 rounded-lg border border-line bg-surface px-2 py-1 text-right text-sm tabular-nums focus:border-ink/40 focus:outline-none"
                          placeholder="—"
                          value={draftQtd[l.key] !== undefined ? draftQtd[l.key] : (qCob != null ? String(qCob) : '')}
                          onChange={(e) => setDraftQtd((d) => ({ ...d, [l.key]: e.target.value }))}
                          onBlur={() => salvarCobranca(l)} />
                      ) : (
                        <span className={`tabular-nums ${qCob != null && qCob !== l.qtd ? 'font-semibold text-neg' : ''}`} title={qCob != null && qCob !== l.qtd ? `Diferente da nossa quantidade (${l.qtd.toLocaleString('pt-BR')})` : undefined}>{qCob != null ? qCob.toLocaleString('pt-BR') : '—'}</span>
                      )}
                    </td>
                    {/* Valor unitário cobrado pelo fornecedor (editável). Vermelho se diferir do nosso. */}
                    <td className={`${td} text-right`}>
                      {editavel ? (
                        <input type="number" min={0} step="0.01" inputMode="decimal"
                          className="w-24 rounded-lg border border-line bg-surface px-2 py-1 text-right text-sm tabular-nums focus:border-ink/40 focus:outline-none"
                          placeholder="0,00"
                          value={draftUnit[l.key] !== undefined ? draftUnit[l.key] : (uCob != null ? String(uCob) : '')}
                          onChange={(e) => setDraftUnit((d) => ({ ...d, [l.key]: e.target.value }))}
                          onBlur={() => salvarCobranca(l)} />
                      ) : (
                        <span className={`tabular-nums ${uCob != null && Math.abs(uCob - l.valorUnit) > 0.005 ? 'font-semibold text-neg' : ''}`} title={uCob != null && Math.abs(uCob - l.valorUnit) > 0.005 ? `Diferente do nosso valor unitário (${fmtBRL(l.valorUnit)})` : undefined}>{uCob != null ? fmtBRL(uCob) : '—'}</span>
                      )}
                    </td>
                    {/* Valor cobrado = qtd × valor unit cobrados (automático, não editável). */}
                    <td className={`${td} tnum text-right`}>
                      <span className="font-medium tabular-nums">{vc != null ? fmtBRL(vc) : '—'}</span>
                    </td>
                    <td className={`${td} tnum text-right ${dif == null ? 'text-muted' : dif > 0 ? 'text-neg' : dif < 0 ? 'text-pos' : 'text-muted'}`}>
                      {dif == null ? '—' : fmtBRL(dif)}
                    </td>
                    <td className={td}>
                      <span title={tip} className={`cursor-help whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ${STATUS_CLASSE[l.status]}`}>{STATUS_LABEL[l.status]}</span>
                    </td>
                  </tr>
                )
              })}
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-line bg-paper">
                <td className={`${td} font-semibold`} colSpan={colSpanInfo}>Total ({totais.itens})</td>
                <td className={`${td} tnum text-right font-semibold`}>{totais.pecas.toLocaleString('pt-BR')}</td>
                <td className={td}></td>
                <td className={`${td} tnum text-right font-semibold`}>{fmtBRL(totais.valor)}</td>
                <td className={td}></td>
                <td className={td}></td>
                <td className={`${td} tnum text-right font-semibold`}>{fmtBRL(totais.cobrado)}</td>
                <td className={`${td} tnum text-right font-semibold ${totais.dif > 0 ? 'text-neg' : totais.dif < 0 ? 'text-pos' : 'text-muted'}`}>{fmtBRL(totais.dif)}</td>
                <td className={td}></td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}

      {modal && (
        <Modal
          title={modal.acao === 'analise' ? `Fechar ${adapter.entidade} — enviar para análise`
            : modal.acao === 'oficial' ? 'Fechamento oficial'
            : modal.acao === 'reabrir' ? 'Reabrir cobrança'
            : modal.acao === 'ignorar' ? 'Ignorar da Cobrança'
            : 'Restaurar para a Cobrança'}
          onClose={() => setModal(null)}
          footer={<>
            <BtnGhost type="button" onClick={() => setModal(null)} disabled={salvando}>Cancelar</BtnGhost>
            <BtnPrimary type="button" onClick={executar} disabled={salvando}>{salvando ? 'Salvando…' : 'Confirmar'}</BtnPrimary>
          </>}
        >
          <p className="text-sm text-ink">
            {modal.acao === 'analise' && <>Você vai conciliar e enviar <b>{modal.linhas.length}</b> item(ns) para <b>análise da Diretoria</b>.</>}
            {modal.acao === 'oficial' && <>Você vai dar o <b>fechamento oficial</b> em <b>{modal.linhas.length}</b> item(ns). Esse é o valor que será pago.</>}
            {modal.acao === 'reabrir' && <>Você vai <b>reabrir</b> <b>{modal.linhas.length}</b> item(ns), voltando ao status <b>Aberto</b> (os registros de conciliação/fechamento serão limpos).</>}
            {modal.acao === 'ignorar' && <>Você vai <b>tirar da Cobrança</b> <b>{modal.linhas.length}</b> item(ns) (limpeza de legados). Eles somem da tela, <b>não são apagados</b> do pedido, e podem voltar depois em <b>Status → Ignorados</b>.</>}
            {modal.acao === 'restaurar' && <>Você vai <b>trazer de volta</b> <b>{modal.linhas.length}</b> item(ns) para a Cobrança.</>}
          </p>
          <div className="mt-3 rounded-lg border border-line bg-paper px-3 py-2 text-sm">
            <div className="flex justify-between"><span className="text-muted">Nosso valor</span><b className="tabular-nums">{fmtBRL(modal.linhas.reduce((s, l) => s + l.valorTotal, 0))}</b></div>
            <div className="flex justify-between"><span className="text-muted">Valor cobrado</span><b className="tabular-nums">{fmtBRL(modal.linhas.reduce((s, l) => s + (valorCobradoDe(l) ?? 0), 0))}</b></div>
          </div>
        </Modal>
      )}
    </div>
  )
}

function Kpi({ label, valor, destaque }: { label: string; valor: string; destaque?: boolean }) {
  return (
    <div className={`rounded-xl border px-4 py-3 ${destaque ? 'border-brand/30 bg-brand/5' : 'border-line bg-surface'}`}>
      <div className="text-[11px] uppercase tracking-wide text-muted">{label}</div>
      <div className={`mt-0.5 font-serif text-xl font-semibold tabular-nums ${destaque ? 'text-brand' : 'text-ink'}`}>{valor}</div>
    </div>
  )
}
