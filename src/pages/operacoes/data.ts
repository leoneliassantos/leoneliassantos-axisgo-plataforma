/* ================================================================== *
 *  Operações — Fluxo de Produção · camada de dados
 * ------------------------------------------------------------------ *
 *  Fala com o Supabase (tabelas op / op_produtos / op_produto_logo /
 *  op_produto_etapa / op_etapa_historico + cadastros clientes /
 *  uniformes / cores / fornecedores). Quando o Supabase não está
 *  configurado (modo DEMO), guarda tudo no localStorage do navegador,
 *  para dar para clicar e testar antes do banco estar ligado.
 * ================================================================== */
import { supabase, isSupabaseConfigured, fetchAllRows } from '../../lib/supabase'
import { cached, invalidate } from '../../lib/cache'

export type Prioridade = 'alta' | 'media' | 'baixa'
export type StatusProd = 'ok' | 'atrasado' | 'alerta' | 'aguardando'
export type TipoLogo = 'Bordado' | 'Silk' | 'DTF'

export interface Etapa {
  id: string
  ordem: number
  label: string
}

/** As 10 fases do fluxo (espelham a tabela op_etapas — usadas também no modo demo). */
export const ETAPAS: Etapa[] = [
  { id: 'pedido', ordem: 1, label: 'Pedido de Venda' },
  { id: 'ficha', ordem: 2, label: 'Ficha Técnica' },
  { id: 'modelagem', ordem: 3, label: 'Modelagem' },
  { id: 'compra', ordem: 4, label: 'Compra de MP' },
  { id: 'corte', ordem: 5, label: 'Corte' },
  { id: 'logo', ordem: 6, label: 'Aplicação de Logomarca' },
  { id: 'oficina', ordem: 7, label: 'Oficina' },
  { id: 'acabamento', ordem: 8, label: 'Acabamento' },
  { id: 'finalizada', ordem: 9, label: 'Produção Finalizada' },
  { id: 'entrega', ordem: 10, label: 'Saiu para Entrega' },
  { id: 'entregue', ordem: 11, label: 'Entregue/Finalizado' },
]

/** Etapas a partir das quais o item é considerado PRODUZIDO (Saiu para Entrega em diante). */
export const ETAPAS_PRODUZIDO = ['entrega', 'entregue']
/** true se o item já saiu da produção (ordem >= "Saiu para Entrega"). */
export function isProduzido(etapaId: string): boolean {
  return ETAPAS_PRODUZIDO.includes(etapaId)
}

/** Etapas em que a produção já está CONCLUÍDA ("Produção Finalizada" em diante). */
export const ETAPAS_PRODUCAO_CONCLUIDA = ['finalizada', 'entrega', 'entregue']
/** true quando o item já concluiu a produção (Produção Finalizada ou além).
 *  A partir daqui o item é considerado PRONTO e NÃO conta mais como atraso. */
export function isProducaoConcluida(etapaId: string): boolean {
  return ETAPAS_PRODUCAO_CONCLUIDA.includes(etapaId)
}

/** Cor de destaque por etapa (só visual, para o quadro/stepper). */
export const ETAPA_COR: Record<string, string> = {
  pedido: '#0e9488', ficha: '#3574c4', modelagem: '#6d4bd0', compra: '#1f9d6b',
  corte: '#c98a12', logo: '#e2670a', oficina: '#4a6b86', acabamento: '#c23c86',
  finalizada: '#189f57', entrega: '#0e9488', entregue: '#0f7a3d',
}

export const PRIO_LABEL: Record<Prioridade, string> = { alta: 'Alta', media: 'Média', baixa: 'Baixa' }
export const STATUS_LABEL: Record<StatusProd, string> = {
  ok: 'No prazo', atrasado: 'Atrasado', alerta: 'Alerta', aguardando: 'Aguardando',
}

/** Grade de tamanhos: tamanho -> quantidade de peças (só guarda os > 0). */
export type Grade = Record<string, number>
/** Tamanhos da grade, em duas linhas (espelham a tela). */
export const TAMANHOS_LINHA1 = ['PP', 'P', 'M', 'G', 'GG', 'EXG', 'SGG', 'E', 'TU']
export const TAMANHOS_LINHA2 = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12']
export const TAMANHOS_LINHA3 = ['E1', 'E2', 'E3', 'E4', 'E5']
export const TAMANHOS_LINHA4 = ['34', '36', '38', '40', '42', '44', '46', '48', '50', '52', '54', '56', '58', '60', '62', '64']
export const TAMANHOS = [...TAMANHOS_LINHA1, ...TAMANHOS_LINHA2, ...TAMANHOS_LINHA3, ...TAMANHOS_LINHA4]
/** Soma das peças distribuídas na grade. */
export function somaGrade(g: Grade): number {
  return Object.values(g || {}).reduce((s, n) => s + (Number(n) || 0), 0)
}

export interface Cadastro {
  id: string
  nome: string
  apelido?: string | null
  contato?: string | null
  bloqueado?: boolean
}

/** Status da conciliação/fechamento de um custo de fornecedor (oficina ou logomarca). */
export type StatusFechamento = 'aberto' | 'em_analise' | 'fechado'

/** Campos de conciliação/fechamento comuns a oficina e logomarca (preenchidos no fluxo de cobrança). */
export interface Fechamento {
  status?: StatusFechamento      // ausente = 'aberto'
  qtdCobrada?: number | null     // qtd que o fornecedor pôs no relatório de fechamento (conferência)
  valorUnitCobrado?: number | null // valor unitário que o fornecedor pôs no relatório
  valorCobrado?: number | null   // valor que o fornecedor cobra; agora = qtdCobrada × valorUnitCobrado (gravado p/ histórico)
  conciliadoPor?: string         // nome de quem enviou p/ análise
  conciliadoEm?: string          // timestamp ISO
  fechadoPor?: string            // nome de quem fez o fechamento oficial
  fechadoEm?: string             // timestamp ISO
}

/** Alterações de status para gravar (chaves presentes = colunas a atualizar; null = limpar). */
export interface FechamentoPatch {
  status: StatusFechamento
  conciliadoPor?: string | null
  conciliadoEm?: string | null
  fechadoPor?: string | null
  fechadoEm?: string | null
}

export interface LogoItem extends Fechamento {
  tipo: TipoLogo
  fornecedorId?: string | null
  fornecedorNome?: string
  mesFechamento: string    // 'YYYY-MM' | '' — mês em que a produção do fornecedor fecha
  dataEnvio: string        // 'YYYY-MM-DD' | '' — entrada (pode vir da movimentação do card)
  valorUnitario: number    // 0 = não informado
  cobrancaIgnorada: boolean // true = tirado da Cobrança (limpeza de legados), reversível
}

/** Entrada de logomarca para gravação (um tipo: Bordado/Silk/DTF). */
export interface LogoInput {
  tipo: TipoLogo
  fornecedorId: string | null
  mesFechamento: string
  dataEnvio: string
  valorUnitario: number
}

/** Dados da Oficina (facção) que costura o item — base para a cobrança do fornecedor. */
export interface Oficina extends Fechamento {
  fornecedorId: string | null
  fornecedorNome: string   // resolvido para exibição (vazio no load; a lista de fornecedores resolve na tela)
  mesFechamento: string    // 'YYYY-MM' | '' — mês em que a produção do fornecedor fecha
  dataEnvio: string        // 'YYYY-MM-DD' | '' — entrada na oficina (pode vir da movimentação do card)
  valorUnitario: number    // 0 = não informado
  cobrancaIgnorada: boolean // true = tirado da Cobrança (limpeza de legados), reversível
}

/** Entrada de Oficina para gravação (sem o nome resolvido). */
export interface OficinaInput {
  fornecedorId: string | null
  mesFechamento: string
  dataEnvio: string
  valorUnitario: number
}

export const OFICINA_VAZIA: Oficina = { fornecedorId: null, fornecedorNome: '', mesFechamento: '', dataEnvio: '', valorUnitario: 0, cobrancaIgnorada: false }

/** Dados de uma Nota Fiscal do pedido (aba Financeiro — só Admin/Diretoria). Um pedido pode ter várias (entrega parcial). */
export interface Nf {
  id: string
  numero: string
  dataEmissao: string   // 'YYYY-MM-DD' | ''
  valor: number
  fretePorMM: boolean    // frete por conta da MM
  freteEmpresa: string
  freteValor: number
}

export const NF_VAZIA: Nf = { id: '', numero: '', dataEmissao: '', valor: 0, fretePorMM: false, freteEmpresa: '', freteValor: 0 }

/** True se a NF tem algum dado preenchido. */
export function temNf(nf: Nf): boolean {
  return !!(nf.numero || nf.dataEmissao || nf.valor || nf.freteEmpresa || nf.freteValor)
}

export interface HistEntry {
  id?: string
  kind: 'mov' | 'obs'
  etapaDe?: string | null
  etapaPara?: string | null
  data: string // YYYY-MM-DD — data de ocorrência escolhida pelo usuário (pode ser retroativa)
  criadoEm: string // timestamp ISO — quando o registro foi de fato salvo no sistema
  texto?: string | null
  usuario?: string | null
}

export interface Produto {
  id: string
  opId: string
  uniformeId: string | null
  uniformeNome: string
  corId: string | null
  corNome: string
  tecidoId: string | null
  tecidoNome: string
  numeroProposta: string
  numeroPedido: string
  vendedor: string
  qtd: number
  valorUnitario: number // valor de venda por peça (0 = não informado)
  prioridade: Prioridade
  status: StatusProd // situação EFETIVA (automática ou manual) — usada em toda exibição/resumo
  situacaoAuto: boolean // true = situação calculada pela data de entrega; false = manual
  situacaoManual: StatusProd // valor manual escolhido (usado quando situacaoAuto = false)
  etapaId: string
  progresso: number
  responsavel: string
  previsaoEntrega: string // YYYY-MM-DD | ''
  observacao: string
  evento: boolean
  amostra: boolean
  grade: Grade
  oficina: Oficina
  logos: LogoItem[]
  datas: Record<string, string> // etapaId -> data conclusão
  historico: HistEntry[]
}

export interface Pedido {
  id: string
  clienteId: string
  clienteNome: string
  numeroProposta: string
  numeroPedido: string
  vendedor: string
  dataPedido: string // YYYY-MM-DD
  prioridade: Prioridade
  evento: boolean
  amostra: boolean
  dataEntrega: string // YYYY-MM-DD | '' — alimenta a previsão dos itens
  observacao: string
  nfs: Nf[]
  produtos: Produto[]
  excluido: boolean
  excluidoEm: string // YYYY-MM-DD | ''
  excluidoPor: string
}

export interface Cadastros {
  clientes: Cadastro[]
  uniformes: Cadastro[]
  cores: Cadastro[]
  tecidos: Cadastro[]
  fornecedores: Cadastro[]
}

export interface NovoProdutoInput {
  uniformeId: string | null
  corId: string | null
  tecidoId: string | null
  numeroProposta: string
  numeroPedido: string
  vendedor: string
  qtd: number
  valorUnitario: number
  prioridade: Prioridade
  previsaoEntrega: string
  observacao: string
  evento: boolean
  amostra: boolean
  grade: Grade
  oficina: OficinaInput
  logos: LogoInput[]
}

export interface NovoPedidoInput {
  clienteId: string
  numeroProposta: string
  numeroPedido: string
  vendedor: string
  dataPedido: string
  prioridade: Prioridade
  evento: boolean
  amostra: boolean
  dataEntrega: string
  observacao: string
  produtos: NovoProdutoInput[]
}

export const isDemo = !isSupabaseConfigured

/** ISO (YYYY-MM-DD) do dia de hoje, no fuso local. */
function hojeISOLocal(): string {
  const d = new Date()
  const p = (n: number) => `${n < 10 ? '0' : ''}${n}`
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** Dias entre hoje (00h local) e uma data ISO (alvo - hoje). Vazio → 0. */
function diasAte(iso: string): number {
  if (!iso) return 0
  const hoje = new Date()
  hoje.setHours(0, 0, 0, 0)
  const alvo = new Date(`${iso}T00:00:00`)
  return Math.round((alvo.getTime() - hoje.getTime()) / 86400000)
}

/** Nº de dias para disparar o "Alerta" automático antes da entrega. */
export const ALERTA_DIAS = 3

/**
 * Situação AUTOMÁTICA de um item pela previsão de entrega:
 * já em Produção Finalizada/entregue → No prazo; vencida → Atrasado;
 * faltando ≤ ALERTA_DIAS → Alerta; senão → No prazo. Sem data → No prazo.
 */
export function situacaoAutomatica(previsaoEntrega: string, etapaId: string): StatusProd {
  if (isProducaoConcluida(etapaId)) return 'ok'
  if (!previsaoEntrega) return 'ok'
  const dias = diasAte(previsaoEntrega)
  if (dias < 0) return 'atrasado'
  if (dias <= ALERTA_DIAS) return 'alerta'
  return 'ok'
}

/** Devolve a situação EFETIVA do item (automática quando situacaoAuto, senão a manual). */
export function situacaoEfetiva(p: { situacaoAuto: boolean; situacaoManual: StatusProd; previsaoEntrega: string; etapaId: string }): StatusProd {
  return p.situacaoAuto ? situacaoAutomatica(p.previsaoEntrega, p.etapaId) : p.situacaoManual
}

/** Texto explicativo da regra da situação (para tooltips). */
export const SITUACAO_REGRA =
  'Situação calculada pela previsão de entrega:\n' +
  '• Atrasado — a previsão já venceu e o item ainda não chegou à Produção Finalizada\n' +
  `• Alerta — faltam ${ALERTA_DIAS} dias ou menos para a entrega\n` +
  `• No prazo — mais de ${ALERTA_DIAS} dias, sem data, ou item já em Produção Finalizada\n` +
  'Pode ser definida manualmente no detalhe do item.'

/** Progresso (0-100) a partir da etapa atual. */
export function progressoDaEtapa(etapaId: string): number {
  const idx = ETAPAS.findIndex((e) => e.id === etapaId)
  if (idx < 0) return 0
  return Math.round((idx / (ETAPAS.length - 1)) * 100)
}

export function etapaLabel(id: string): string {
  return ETAPAS.find((e) => e.id === id)?.label ?? id
}

/* ================================================================== *
 *  Modo DEMO — localStorage
 * ================================================================== */
const DEMO_KEY = 'axg_operacoes_demo'
interface DemoDB extends Cadastros {
  pedidos: Pedido[]
}
function demoLoad(): DemoDB {
  const vazio: DemoDB = { clientes: [], uniformes: [], cores: [], tecidos: [], fornecedores: [], pedidos: [] }
  try {
    const raw = localStorage.getItem(DEMO_KEY)
    if (raw) return { ...vazio, ...(JSON.parse(raw) as Partial<DemoDB>) }
  } catch {
    /* ignore */
  }
  return vazio
}
function demoSave(db: DemoDB) {
  localStorage.setItem(DEMO_KEY, JSON.stringify(db))
}
const uid = () => (crypto?.randomUUID ? crypto.randomUUID() : `id-${Date.now()}-${Math.round(Math.random() * 1e6)}`)

/* ================================================================== *
 *  API pública
 * ================================================================== */

export async function loadCadastros(): Promise<Cadastros> {
  if (isDemo) {
    const db = demoLoad()
    return { clientes: db.clientes, uniformes: db.uniformes, cores: db.cores, tecidos: db.tecidos, fornecedores: db.fornecedores }
  }
  return cached<Cadastros>('cad:lista', 300_000, async () => {
    const [cli, uni, cor, tec, forn] = await Promise.all([
      supabase!.from('clientes').select('id, nome, apelido, contato, bloqueado').order('nome'),
      supabase!.from('uniformes').select('id, nome, bloqueado').order('nome'),
      supabase!.from('cores').select('id, nome, bloqueado').order('nome'),
      supabase!.from('tecidos').select('id, nome, bloqueado').order('nome'),
      supabase!.from('fornecedores').select('id, nome, bloqueado').order('nome'),
    ])
    const err = cli.error || uni.error || cor.error || tec.error || forn.error
    if (err) throw new Error(err.message)
    return {
      clientes: (cli.data as Cadastro[]) ?? [],
      uniformes: (uni.data as Cadastro[]) ?? [],
      cores: (cor.data as Cadastro[]) ?? [],
      tecidos: (tec.data as Cadastro[]) ?? [],
      fornecedores: (forn.data as Cadastro[]) ?? [],
    }
  })
}

export type TabelaCadastro = 'clientes' | 'uniformes' | 'cores' | 'tecidos' | 'fornecedores'

/** Colunas de leitura conforme a tabela (só clientes tem apelido/contato). */
function colunas(tabela: TabelaCadastro): string {
  return tabela === 'clientes' ? 'id, nome, apelido, contato, bloqueado' : 'id, nome, bloqueado'
}

export async function addCadastro(
  tabela: TabelaCadastro,
  nome: string,
  extra?: { apelido?: string; contato?: string },
): Promise<Cadastro> {
  invalidate('cad:')
  const nomeTrim = nome.trim()
  if (isDemo) {
    const db = demoLoad()
    const existente = db[tabela].find((c) => c.nome.toLowerCase() === nomeTrim.toLowerCase())
    if (existente) return existente
    const novo: Cadastro = { id: uid(), nome: nomeTrim, apelido: extra?.apelido ?? null, contato: extra?.contato ?? null, bloqueado: false }
    db[tabela] = [...db[tabela], novo].sort((a, b) => a.nome.localeCompare(b.nome))
    demoSave(db)
    return novo
  }
  const payload: Record<string, unknown> = { nome: nomeTrim }
  if (tabela === 'clientes') {
    payload.apelido = extra?.apelido ?? null
    payload.contato = extra?.contato ?? null
  }
  const { data, error } = await supabase!.from(tabela).insert(payload).select(colunas(tabela)).single()
  if (error) {
    // Nome duplicado (índice único): busca o existente para reaproveitar.
    const { data: achou } = await supabase!.from(tabela).select(colunas(tabela)).ilike('nome', nomeTrim).limit(1)
    if (achou && achou.length) return achou[0] as unknown as Cadastro
    throw new Error(error.message)
  }
  return data as unknown as Cadastro
}

/** Edita nome (e, para clientes, apelido/contato). */
export async function updateCadastro(
  tabela: TabelaCadastro,
  id: string,
  patch: { nome?: string; apelido?: string; contato?: string },
): Promise<void> {
  invalidate('cad:')
  if (isDemo) {
    const db = demoLoad()
    const item = db[tabela].find((c) => c.id === id)
    if (item) {
      if (patch.nome !== undefined) item.nome = patch.nome.trim()
      if (tabela === 'clientes') {
        if (patch.apelido !== undefined) item.apelido = patch.apelido || null
        if (patch.contato !== undefined) item.contato = patch.contato || null
      }
      db[tabela] = [...db[tabela]].sort((a, b) => a.nome.localeCompare(b.nome))
    }
    demoSave(db)
    return
  }
  const payload: Record<string, unknown> = {}
  if (patch.nome !== undefined) payload.nome = patch.nome.trim()
  if (tabela === 'clientes') {
    if (patch.apelido !== undefined) payload.apelido = patch.apelido || null
    if (patch.contato !== undefined) payload.contato = patch.contato || null
  }
  const { error } = await supabase!.from(tabela).update(payload).eq('id', id)
  if (error) throw new Error(error.message)
}

/** Bloqueia/desbloqueia um cadastro (nunca exclui). */
export async function setBloqueado(tabela: TabelaCadastro, id: string, bloqueado: boolean): Promise<void> {
  invalidate('cad:')
  if (isDemo) {
    const db = demoLoad()
    const item = db[tabela].find((c) => c.id === id)
    if (item) item.bloqueado = bloqueado
    demoSave(db)
    return
  }
  const { error } = await supabase!.from(tabela).update({ bloqueado }).eq('id', id)
  if (error) throw new Error(error.message)
}

/** Carrega os pedidos. Por padrão NÃO traz os excluídos (soft-deleted) — passe
 *  `incluirExcluidos: true` só na tela de Ordens de Produção, que precisa exibi-los
 *  com a opção de Reativar. */
export async function loadPedidos(opts?: { incluirExcluidos?: boolean }): Promise<Pedido[]> {
  if (isDemo) {
    return demoLoad().pedidos.filter((p) => opts?.incluirExcluidos || !p.excluido).map((ped) => {
      const legacyNf = (ped as unknown as { nf?: Nf }).nf
      return {
        ...ped,
        vendedor: ped.vendedor ?? '',
        excluido: !!ped.excluido, excluidoEm: ped.excluidoEm ?? '', excluidoPor: ped.excluidoPor ?? '',
        nfs: ped.nfs ?? (legacyNf && temNf(legacyNf) ? [{ ...NF_VAZIA, ...legacyNf, id: legacyNf.id || uid() }] : []),
        produtos: ped.produtos.map((p) => {
          const situacaoAuto = p.situacaoAuto ?? true
          const situacaoManual = p.situacaoManual ?? p.status ?? 'ok'
          return { ...p, vendedor: p.vendedor ?? '', valorUnitario: p.valorUnitario ?? 0, oficina: p.oficina ?? { ...OFICINA_VAZIA }, evento: !!p.evento, amostra: !!p.amostra, situacaoAuto, situacaoManual, status: situacaoEfetiva({ situacaoAuto, situacaoManual, previsaoEntrega: p.previsaoEntrega, etapaId: p.etapaId }) }
        }),
      }
    })
  }
  const incluir = !!opts?.incluirExcluidos
  // Cache entre navegações (invalidado nas escritas) + paginação (fetchAllRows)
  // para não truncar silenciosamente acima de ~1000 linhas. O histórico/linha do
  // tempo NÃO vem aqui — é pesado e só usado no card; carrega sob demanda (loadHistorico).
  return cached<Pedido[]>(`op:pedidos:${incluir ? 'all' : 'ativos'}`, 60_000, async () => {
  const [ops, prods, logos, datas, nfs] = await Promise.all([
    fetchAllRows<Record<string, unknown>>((from, to) => {
      const base = supabase!.from('op').select('id, cliente_id, numero_proposta, numero_pedido, vendedor, data_pedido, prioridade, evento, amostra, data_entrega, observacao, excluido, excluido_em, excluido_por, clientes(nome)').order('data_pedido', { ascending: false }).order('id')
      return (incluir ? base : base.eq('excluido', false)).range(from, to)
    }),
    fetchAllRows<Record<string, unknown>>((from, to) => supabase!.from('op_produtos').select('id, op_id, uniforme_id, cor_id, tecido_id, numero_proposta, numero_pedido, vendedor, qtd, valor_unitario, prioridade, status, situacao_auto, etapa_id, progresso, responsavel, previsao_entrega, observacao, evento, amostra, grade, oficina_fornecedor_id, oficina_mes_fechamento, oficina_data_envio, oficina_valor_unitario, oficina_status, oficina_valor_cobrado, oficina_qtd_cobrada, oficina_valor_unit_cobrado, oficina_conciliado_por, oficina_conciliado_em, oficina_fechado_por, oficina_fechado_em, oficina_cobranca_ignorada, uniformes(nome), cores(nome), tecidos(nome)').order('id').range(from, to)),
    fetchAllRows<Record<string, unknown>>((from, to) => supabase!.from('op_produto_logo').select('produto_id, tipo, fornecedor_id, mes_fechamento, data_envio, valor_unitario, status, valor_cobrado, qtd_cobrada, valor_unit_cobrado, conciliado_por, conciliado_em, fechado_por, fechado_em, cobranca_ignorada, fornecedores(nome)').order('produto_id').order('tipo').range(from, to)),
    fetchAllRows<Record<string, unknown>>((from, to) => supabase!.from('op_produto_etapa').select('produto_id, etapa_id, data_conclusao').order('produto_id').order('etapa_id').range(from, to)),
    fetchAllRows<Record<string, unknown>>((from, to) => supabase!.from('op_nf').select('id, op_id, numero, data_emissao, valor, frete_mm, frete_empresa, frete_valor').order('created_at').order('id').range(from, to)),
  ])
  const err = ops.error || prods.error || logos.error || datas.error || nfs.error
  if (err) throw new Error(err.message)

  const nfsByOp = new Map<string, Nf[]>()
  for (const n of (nfs.data ?? []) as Array<Record<string, unknown>>) {
    const arr = nfsByOp.get(n.op_id as string) ?? []
    arr.push({
      id: n.id as string, numero: (n.numero as string) ?? '', dataEmissao: dateOnly(n.data_emissao),
      valor: Number(n.valor) || 0, fretePorMM: !!n.frete_mm, freteEmpresa: (n.frete_empresa as string) ?? '', freteValor: Number(n.frete_valor) || 0,
    })
    nfsByOp.set(n.op_id as string, arr)
  }

  const logosByProd = new Map<string, LogoItem[]>()
  for (const l of (logos.data ?? []) as Array<Record<string, unknown>>) {
    const arr = logosByProd.get(l.produto_id as string) ?? []
    arr.push({
      tipo: l.tipo as TipoLogo, fornecedorId: (l.fornecedor_id as string) ?? null, fornecedorNome: rel(l.fornecedores),
      mesFechamento: (l.mes_fechamento as string) ?? '', dataEnvio: dateOnly(l.data_envio), valorUnitario: Number(l.valor_unitario) || 0,
      cobrancaIgnorada: !!l.cobranca_ignorada,
      status: (l.status as StatusFechamento) ?? 'aberto',
      valorCobrado: l.valor_cobrado != null ? Number(l.valor_cobrado) : null,
      qtdCobrada: l.qtd_cobrada != null ? Number(l.qtd_cobrada) : null,
      valorUnitCobrado: l.valor_unit_cobrado != null ? Number(l.valor_unit_cobrado) : null,
      conciliadoPor: (l.conciliado_por as string) ?? '', conciliadoEm: (l.conciliado_em as string) ?? '',
      fechadoPor: (l.fechado_por as string) ?? '', fechadoEm: (l.fechado_em as string) ?? '',
    })
    logosByProd.set(l.produto_id as string, arr)
  }
  const datasByProd = new Map<string, Record<string, string>>()
  for (const d of (datas.data ?? []) as Array<Record<string, unknown>>) {
    const m = datasByProd.get(d.produto_id as string) ?? {}
    if (d.data_conclusao) m[d.etapa_id as string] = dateOnly(d.data_conclusao)
    datasByProd.set(d.produto_id as string, m)
  }
  const prodsByOp = new Map<string, Produto[]>()
  for (const p of (prods.data ?? []) as Array<Record<string, unknown>>) {
    const arr = prodsByOp.get(p.op_id as string) ?? []
    const manual = (p.status as StatusProd) ?? 'ok'
    const auto = p.situacao_auto !== false // default: automático
    const etapa = (p.etapa_id as string) ?? 'pedido'
    const prev = dateOnly(p.previsao_entrega)
    arr.push({
      id: p.id as string, opId: p.op_id as string,
      uniformeId: (p.uniforme_id as string) ?? null, uniformeNome: rel(p.uniformes),
      corId: (p.cor_id as string) ?? null, corNome: rel(p.cores),
      tecidoId: (p.tecido_id as string) ?? null, tecidoNome: rel(p.tecidos),
      numeroProposta: (p.numero_proposta as string) ?? '', numeroPedido: (p.numero_pedido as string) ?? '',
      vendedor: (p.vendedor as string) ?? '',
      qtd: Number(p.qtd) || 0, valorUnitario: Number(p.valor_unitario) || 0, prioridade: (p.prioridade as Prioridade) ?? 'media',
      status: situacaoEfetiva({ situacaoAuto: auto, situacaoManual: manual, previsaoEntrega: prev, etapaId: etapa }),
      situacaoAuto: auto, situacaoManual: manual,
      etapaId: etapa,
      progresso: Number(p.progresso) || 0, responsavel: (p.responsavel as string) ?? '',
      previsaoEntrega: prev,
      observacao: (p.observacao as string) ?? '',
      evento: !!p.evento, amostra: !!p.amostra,
      grade: (p.grade as Grade) ?? {},
      oficina: {
        fornecedorId: (p.oficina_fornecedor_id as string) ?? null,
        fornecedorNome: '',
        mesFechamento: (p.oficina_mes_fechamento as string) ?? '',
        dataEnvio: dateOnly(p.oficina_data_envio),
        valorUnitario: Number(p.oficina_valor_unitario) || 0,
        cobrancaIgnorada: !!p.oficina_cobranca_ignorada,
        status: (p.oficina_status as StatusFechamento) ?? 'aberto',
        valorCobrado: p.oficina_valor_cobrado != null ? Number(p.oficina_valor_cobrado) : null,
        qtdCobrada: p.oficina_qtd_cobrada != null ? Number(p.oficina_qtd_cobrada) : null,
        valorUnitCobrado: p.oficina_valor_unit_cobrado != null ? Number(p.oficina_valor_unit_cobrado) : null,
        conciliadoPor: (p.oficina_conciliado_por as string) ?? '', conciliadoEm: (p.oficina_conciliado_em as string) ?? '',
        fechadoPor: (p.oficina_fechado_por as string) ?? '', fechadoEm: (p.oficina_fechado_em as string) ?? '',
      },
      logos: logosByProd.get(p.id as string) ?? [],
      datas: datasByProd.get(p.id as string) ?? {},
      historico: [], // carregado sob demanda ao abrir o card (loadHistorico)
    })
    prodsByOp.set(p.op_id as string, arr)
  }
  return ((ops.data ?? []) as Array<Record<string, unknown>>).map((o) => ({
    id: o.id as string, clienteId: o.cliente_id as string, clienteNome: rel(o.clientes),
    numeroProposta: (o.numero_proposta as string) ?? '', numeroPedido: (o.numero_pedido as string) ?? '',
    vendedor: (o.vendedor as string) ?? '',
    dataPedido: dateOnly(o.data_pedido),
    prioridade: (o.prioridade as Prioridade) ?? 'media',
    evento: !!o.evento, amostra: !!o.amostra,
    dataEntrega: dateOnly(o.data_entrega),
    observacao: (o.observacao as string) ?? '',
    excluido: !!o.excluido, excluidoEm: dateOnly(o.excluido_em), excluidoPor: (o.excluido_por as string) ?? '',
    nfs: nfsByOp.get(o.id as string) ?? [],
    produtos: prodsByOp.get(o.id as string) ?? [],
  }))
  })
}

/** Carrega o histórico/linha do tempo de UM produto — sob demanda, ao abrir o card
 *  (não vem no load geral porque é pesado e só o card usa). */
export async function loadHistorico(produtoId: string): Promise<HistEntry[]> {
  if (isDemo) {
    const prod = demoLoad().pedidos.flatMap((p) => p.produtos).find((p) => p.id === produtoId)
    return (prod?.historico ?? []) as HistEntry[]
  }
  return cached<HistEntry[]>(`op:hist:${produtoId}`, 60_000, async () => {
    const { data, error } = await supabase!.from('op_etapa_historico')
      .select('id, produto_id, kind, etapa_de, etapa_para, data, texto, usuario, created_at')
      .eq('produto_id', produtoId).order('created_at')
    if (error) throw new Error(error.message)
    return ((data ?? []) as Array<Record<string, unknown>>).map((h) => ({
      id: h.id as string, kind: h.kind as 'mov' | 'obs',
      etapaDe: (h.etapa_de as string) ?? null, etapaPara: (h.etapa_para as string) ?? null,
      data: dateOnly(h.data), criadoEm: (h.created_at as string) ?? '',
      texto: (h.texto as string) ?? null, usuario: (h.usuario as string) ?? null,
    }))
  })
}

/** Só a parte de data (YYYY-MM-DD) de um valor do banco. Preserva anos fora do
 *  padrão (ex.: erro de digitação 20026) para que a validação os detecte, em vez
 *  de cortar com slice(0,10) e corromper o dia. */
function dateOnly(v: unknown): string {
  if (!v) return ''
  return String(v).split('T')[0]
}

/** Monta o objeto Oficina (com nome resolvido) a partir do input + lista de fornecedores. */
function oficinaFromInput(o: OficinaInput, fornecedores: Cadastro[]): Oficina {
  return {
    fornecedorId: o.fornecedorId,
    fornecedorNome: fornecedores.find((f) => f.id === o.fornecedorId)?.nome ?? '',
    mesFechamento: o.mesFechamento,
    dataEnvio: o.dataEnvio,
    valorUnitario: o.valorUnitario,
    cobrancaIgnorada: false, // otimista; o valor real volta do banco no reload (o update não altera a coluna)
  }
}

/** Colunas da oficina para insert/update no Supabase. */
function oficinaColumns(o: OficinaInput): Record<string, unknown> {
  return {
    oficina_fornecedor_id: o.fornecedorId || null,
    oficina_mes_fechamento: o.mesFechamento || null,
    oficina_data_envio: o.dataEnvio || null,
    oficina_valor_unitario: o.valorUnitario || null,
  }
}

/** Monta um LogoItem (com nome resolvido) a partir do input + lista de fornecedores. */
function logoFromInput(l: LogoInput, fornecedores: Cadastro[]): LogoItem {
  return {
    tipo: l.tipo, fornecedorId: l.fornecedorId,
    fornecedorNome: fornecedores.find((f) => f.id === l.fornecedorId)?.nome,
    mesFechamento: l.mesFechamento, dataEnvio: l.dataEnvio, valorUnitario: l.valorUnitario,
    cobrancaIgnorada: false, // otimista; o valor real volta do banco no reload
  }
}

/** Linha da tabela op_produto_logo para insert no Supabase. */
function logoRow(produtoId: string, l: LogoInput): Record<string, unknown> {
  return {
    produto_id: produtoId, tipo: l.tipo, fornecedor_id: l.fornecedorId,
    mes_fechamento: l.mesFechamento || null, data_envio: l.dataEnvio || null, valor_unitario: l.valorUnitario || null,
  }
}

// ---------------------------------------------------------------------------
// Conciliação / fechamento de cobrança (oficina e logomarca)
// ---------------------------------------------------------------------------

/** Cobrança conferida de um item: qtd e valor unitário que o fornecedor pôs no
 *  relatório + o total (= qtd × unit). Null em todos = conferência limpa. */
export interface CobrancaInput { qtd: number | null; unit: number | null; total: number | null }

/** Salva a cobrança conferida da OFICINA (qtd + valor unitário + total do fornecedor). */
export async function setOficinaCobranca(produtoId: string, c: CobrancaInput): Promise<void> {
  invalidate('op:')
  if (!supabase) return
  const { error } = await supabase.from('op_produtos')
    .update({ oficina_qtd_cobrada: c.qtd, oficina_valor_unit_cobrado: c.unit, oficina_valor_cobrado: c.total })
    .eq('id', produtoId)
  if (error) throw new Error(error.message)
}

/** Salva a cobrança conferida da LOGOMARCA (tipo): qtd + valor unitário + total. */
export async function setLogoCobranca(produtoId: string, tipo: TipoLogo, c: CobrancaInput): Promise<void> {
  invalidate('op:')
  if (!supabase) return
  const { error } = await supabase.from('op_produto_logo')
    .update({ qtd_cobrada: c.qtd, valor_unit_cobrado: c.unit, valor_cobrado: c.total })
    .eq('produto_id', produtoId).eq('tipo', tipo)
  if (error) throw new Error(error.message)
}

/** Colunas de status (prefixadas) para op_produtos. Só inclui o que o patch traz. */
function oficinaStatusColumns(patch: FechamentoPatch): Record<string, unknown> {
  const c: Record<string, unknown> = { oficina_status: patch.status }
  if ('conciliadoPor' in patch) c.oficina_conciliado_por = patch.conciliadoPor ?? null
  if ('conciliadoEm' in patch) c.oficina_conciliado_em = patch.conciliadoEm ?? null
  if ('fechadoPor' in patch) c.oficina_fechado_por = patch.fechadoPor ?? null
  if ('fechadoEm' in patch) c.oficina_fechado_em = patch.fechadoEm ?? null
  return c
}

/** Atualiza o status de fechamento de vários itens de OFICINA de uma vez. */
export async function setOficinaFechamento(produtoIds: string[], patch: FechamentoPatch): Promise<void> {
  invalidate('op:')
  if (!supabase || produtoIds.length === 0) return
  const { error } = await supabase.from('op_produtos').update(oficinaStatusColumns(patch)).in('id', produtoIds)
  if (error) throw new Error(error.message)
}

/** Colunas de status (sem prefixo) para op_produto_logo. */
function logoStatusColumns(patch: FechamentoPatch): Record<string, unknown> {
  const c: Record<string, unknown> = { status: patch.status }
  if ('conciliadoPor' in patch) c.conciliado_por = patch.conciliadoPor ?? null
  if ('conciliadoEm' in patch) c.conciliado_em = patch.conciliadoEm ?? null
  if ('fechadoPor' in patch) c.fechado_por = patch.fechadoPor ?? null
  if ('fechadoEm' in patch) c.fechado_em = patch.fechadoEm ?? null
  return c
}

/** Atualiza o status de fechamento de várias aplicações de LOGOMARCA (chave produto_id+tipo). */
export async function setLogoFechamento(keys: Array<{ produtoId: string; tipo: TipoLogo }>, patch: FechamentoPatch): Promise<void> {
  invalidate('op:')
  if (!supabase || keys.length === 0) return
  const cols = logoStatusColumns(patch)
  const porTipo = new Map<TipoLogo, string[]>()
  for (const k of keys) porTipo.set(k.tipo, [...(porTipo.get(k.tipo) ?? []), k.produtoId])
  for (const [tipo, ids] of porTipo) {
    const { error } = await supabase.from('op_produto_logo').update(cols).eq('tipo', tipo).in('produto_id', ids)
    if (error) throw new Error(error.message)
  }
}

/** Ignora/restaura vários itens de OFICINA na Cobrança (limpeza de legados, reversível). */
export async function setOficinaIgnorada(produtoIds: string[], ignorada: boolean): Promise<void> {
  invalidate('op:')
  if (!supabase || produtoIds.length === 0) return
  const { error } = await supabase.from('op_produtos').update({ oficina_cobranca_ignorada: ignorada }).in('id', produtoIds)
  if (error) throw new Error(error.message)
}

/** Ignora/restaura várias aplicações de LOGOMARCA (chave produto_id+tipo) na Cobrança. */
export async function setLogoIgnorada(keys: Array<{ produtoId: string; tipo: TipoLogo }>, ignorada: boolean): Promise<void> {
  invalidate('op:')
  if (!supabase || keys.length === 0) return
  const porTipo = new Map<TipoLogo, string[]>()
  for (const k of keys) porTipo.set(k.tipo, [...(porTipo.get(k.tipo) ?? []), k.produtoId])
  for (const [tipo, ids] of porTipo) {
    const { error } = await supabase.from('op_produto_logo').update({ cobranca_ignorada: ignorada }).eq('tipo', tipo).in('produto_id', ids)
    if (error) throw new Error(error.message)
  }
}

/** Extrai o `nome` de um relacionamento do PostgREST (objeto ou array). */
function rel(v: unknown): string {
  if (!v) return ''
  if (Array.isArray(v)) return (v[0] as { nome?: string })?.nome ?? ''
  return (v as { nome?: string })?.nome ?? ''
}

export async function createPedido(input: NovoPedidoInput, cadastros: Cadastros): Promise<void> {
  invalidate('op:')
  if (isDemo) {
    const db = demoLoad()
    const cliente = db.clientes.find((c) => c.id === input.clienteId)
    const opId = uid()
    const produtos: Produto[] = input.produtos.map((p) => {
      const uni = db.uniformes.find((u) => u.id === p.uniformeId)
      const cor = db.cores.find((c) => c.id === p.corId)
      const tec = db.tecidos.find((t) => t.id === p.tecidoId)
      return {
        id: uid(), opId, uniformeId: p.uniformeId, uniformeNome: uni?.nome ?? '',
        corId: p.corId, corNome: cor?.nome ?? '', tecidoId: p.tecidoId, tecidoNome: tec?.nome ?? '',
        numeroProposta: p.numeroProposta || input.numeroProposta,
        numeroPedido: p.numeroPedido, vendedor: p.vendedor, qtd: p.qtd, valorUnitario: p.valorUnitario, prioridade: p.prioridade, status: 'ok', situacaoAuto: true, situacaoManual: 'ok',
        etapaId: 'pedido', progresso: progressoDaEtapa('pedido'), responsavel: '',
        previsaoEntrega: p.previsaoEntrega, observacao: p.observacao, evento: p.evento, amostra: p.amostra, grade: p.grade ?? {},
        oficina: oficinaFromInput(p.oficina, db.fornecedores),
        logos: p.logos.map((l) => logoFromInput(l, db.fornecedores)),
        datas: {}, historico: [],
      }
    })
    db.pedidos = [
      { id: opId, clienteId: input.clienteId, clienteNome: cliente?.nome ?? '', numeroProposta: input.numeroProposta, numeroPedido: input.numeroPedido, vendedor: input.vendedor, dataPedido: input.dataPedido, prioridade: input.prioridade, evento: input.evento, amostra: input.amostra, dataEntrega: input.dataEntrega, observacao: input.observacao, excluido: false, excluidoEm: '', excluidoPor: '', nfs: [], produtos },
      ...db.pedidos,
    ]
    demoSave(db)
    return
  }

  const { data: op, error: opErr } = await supabase!
    .from('op')
    .insert({ cliente_id: input.clienteId, numero_proposta: input.numeroProposta || null, numero_pedido: input.numeroPedido || null, vendedor: input.vendedor || null, data_pedido: input.dataPedido, prioridade: input.prioridade, evento: input.evento, amostra: input.amostra, data_entrega: input.dataEntrega || null, observacao: input.observacao || null })
    .select('id')
    .single()
  if (opErr) throw new Error(opErr.message)
  const opId = (op as { id: string }).id

  for (const p of input.produtos) {
    const { data: prod, error: pErr } = await supabase!
      .from('op_produtos')
      .insert({
        op_id: opId, uniforme_id: p.uniformeId, cor_id: p.corId, tecido_id: p.tecidoId,
        numero_proposta: p.numeroProposta || input.numeroProposta || null, numero_pedido: p.numeroPedido || input.numeroPedido || null,
        vendedor: p.vendedor || input.vendedor || null,
        qtd: p.qtd, valor_unitario: p.valorUnitario || null, prioridade: p.prioridade, status: 'ok', situacao_auto: true, etapa_id: 'pedido', progresso: progressoDaEtapa('pedido'),
        previsao_entrega: p.previsaoEntrega || null, observacao: p.observacao || null, evento: p.evento, amostra: p.amostra, grade: p.grade ?? {},
        ...oficinaColumns(p.oficina),
      })
      .select('id')
      .single()
    if (pErr) throw new Error(pErr.message)
    const prodId = (prod as { id: string }).id
    if (p.logos.length) {
      const { error: lErr } = await supabase!
        .from('op_produto_logo')
        .insert(p.logos.map((l) => logoRow(prodId, l)))
      if (lErr) throw new Error(lErr.message)
    }
  }
  // Silencia o parâmetro não usado fora do modo demo.
  void cadastros
}

/** Campos do pedido (cabeçalho da OP) que podem ser corrigidos depois de criado. */
export interface PedidoPatch {
  dataEntrega?: string
}

/** Atualiza dados do cabeçalho do pedido (ex.: corrigir a data de entrega). */
export async function updatePedido(opId: string, patch: PedidoPatch): Promise<void> {
  invalidate('op:')
  if (isDemo) {
    const db = demoLoad()
    const ped = db.pedidos.find((o) => o.id === opId)
    if (ped) {
      if (patch.dataEntrega !== undefined) ped.dataEntrega = patch.dataEntrega
    }
    demoSave(db)
    return
  }
  const row: Record<string, unknown> = {}
  if (patch.dataEntrega !== undefined) row.data_entrega = patch.dataEntrega || null
  if (Object.keys(row).length === 0) return
  const { error } = await supabase!.from('op').update(row).eq('id', opId)
  if (error) throw new Error(error.message)
}

const nfToRow = (nf: Omit<Nf, 'id'>) => ({
  numero: nf.numero || null,
  data_emissao: nf.dataEmissao || null,
  valor: nf.valor || null,
  frete_mm: nf.fretePorMM,
  frete_empresa: nf.fretePorMM ? (nf.freteEmpresa || null) : null,
  frete_valor: nf.fretePorMM ? (nf.freteValor || null) : null,
})

/** Lança uma nova Nota Fiscal do pedido (um pedido pode ter várias, p/ entrega parcial). */
export async function addNf(opId: string, nf: Omit<Nf, 'id'>): Promise<Nf> {
  if (isDemo) {
    const db = demoLoad()
    const ped = db.pedidos.find((o) => o.id === opId)
    const nova: Nf = { ...nf, id: uid() }
    if (ped) { ped.nfs = [...(ped.nfs ?? []), nova]; demoSave(db) }
    return nova
  }
  const { data, error } = await supabase!.from('op_nf').insert({ op_id: opId, ...nfToRow(nf) }).select('id').single()
  if (error) throw new Error(error.message)
  return { ...nf, id: data!.id as string }
}

/** Corrige os dados de uma Nota Fiscal já lançada. */
export async function updateNf(opId: string, nfId: string, nf: Omit<Nf, 'id'>): Promise<void> {
  invalidate('op:')
  if (isDemo) {
    const db = demoLoad()
    const ped = db.pedidos.find((o) => o.id === opId)
    if (ped) { ped.nfs = (ped.nfs ?? []).map((n) => (n.id === nfId ? { ...nf, id: nfId } : n)); demoSave(db) }
    return
  }
  const { error } = await supabase!.from('op_nf').update(nfToRow(nf)).eq('id', nfId)
  if (error) throw new Error(error.message)
}

/** Exclui uma Nota Fiscal lançada por engano. */
export async function deleteNf(opId: string, nfId: string): Promise<void> {
  invalidate('op:')
  if (isDemo) {
    const db = demoLoad()
    const ped = db.pedidos.find((o) => o.id === opId)
    if (ped) { ped.nfs = (ped.nfs ?? []).filter((n) => n.id !== nfId); demoSave(db) }
    return
  }
  const { error } = await supabase!.from('op_nf').delete().eq('id', nfId)
  if (error) throw new Error(error.message)
}

/** Acrescenta UM produto a uma OP já existente (complementar a OP). */
export async function addProduto(opId: string, p: NovoProdutoInput): Promise<void> {
  if (isDemo) {
    const db = demoLoad()
    const ped = db.pedidos.find((o) => o.id === opId)
    if (!ped) return
    const uni = db.uniformes.find((u) => u.id === p.uniformeId)
    const cor = db.cores.find((c) => c.id === p.corId)
    const tec = db.tecidos.find((t) => t.id === p.tecidoId)
    ped.produtos.push({
      id: uid(), opId, uniformeId: p.uniformeId, uniformeNome: uni?.nome ?? '',
      corId: p.corId, corNome: cor?.nome ?? '', tecidoId: p.tecidoId, tecidoNome: tec?.nome ?? '',
      numeroProposta: p.numeroProposta, numeroPedido: p.numeroPedido, vendedor: p.vendedor, qtd: p.qtd, valorUnitario: p.valorUnitario,
      prioridade: p.prioridade, status: 'ok', situacaoAuto: true, situacaoManual: 'ok', etapaId: 'pedido', progresso: progressoDaEtapa('pedido'),
      responsavel: '', previsaoEntrega: p.previsaoEntrega, observacao: p.observacao, evento: p.evento, amostra: p.amostra, grade: p.grade ?? {},
      oficina: oficinaFromInput(p.oficina, db.fornecedores),
      logos: p.logos.map((l) => logoFromInput(l, db.fornecedores)),
      datas: {}, historico: [],
    })
    demoSave(db)
    return
  }
  const { data: prod, error } = await supabase!
    .from('op_produtos')
    .insert({
      op_id: opId, uniforme_id: p.uniformeId, cor_id: p.corId, tecido_id: p.tecidoId,
      numero_proposta: p.numeroProposta || null, numero_pedido: p.numeroPedido || null, vendedor: p.vendedor || null,
      qtd: p.qtd, valor_unitario: p.valorUnitario || null, prioridade: p.prioridade, status: 'ok', situacao_auto: true, etapa_id: 'pedido', progresso: progressoDaEtapa('pedido'),
      previsao_entrega: p.previsaoEntrega || null, observacao: p.observacao || null, evento: p.evento, amostra: p.amostra, grade: p.grade ?? {},
      ...oficinaColumns(p.oficina),
    })
    .select('id')
    .single()
  if (error) throw new Error(error.message)
  const prodId = (prod as { id: string }).id
  if (p.logos.length) {
    const { error: lErr } = await supabase!
      .from('op_produto_logo')
      .insert(p.logos.map((l) => logoRow(prodId, l)))
    if (lErr) throw new Error(lErr.message)
  }
}

export interface ProdutoPatch {
  uniformeId?: string | null
  corId?: string | null
  tecidoId?: string | null
  numeroProposta?: string
  numeroPedido?: string
  vendedor?: string
  qtd?: number
  valorUnitario?: number
  prioridade?: Prioridade
  situacaoAuto?: boolean
  situacaoManual?: StatusProd
  responsavel?: string
  previsaoEntrega?: string
  observacao?: string
  evento?: boolean
  amostra?: boolean
  grade?: Grade
  oficina?: OficinaInput
}

export async function updateProduto(id: string, patch: ProdutoPatch): Promise<void> {
  invalidate('op:')
  if (isDemo) {
    const db = demoLoad()
    for (const ped of db.pedidos) {
      const prod = ped.produtos.find((p) => p.id === id)
      if (prod) {
        if (patch.uniformeId !== undefined) { prod.uniformeId = patch.uniformeId; prod.uniformeNome = db.uniformes.find((u) => u.id === patch.uniformeId)?.nome ?? '' }
        if (patch.corId !== undefined) { prod.corId = patch.corId; prod.corNome = db.cores.find((c) => c.id === patch.corId)?.nome ?? '' }
        if (patch.tecidoId !== undefined) { prod.tecidoId = patch.tecidoId; prod.tecidoNome = db.tecidos.find((t) => t.id === patch.tecidoId)?.nome ?? '' }
        if (patch.numeroProposta !== undefined) prod.numeroProposta = patch.numeroProposta
        if (patch.numeroPedido !== undefined) prod.numeroPedido = patch.numeroPedido
        if (patch.vendedor !== undefined) prod.vendedor = patch.vendedor
        if (patch.qtd !== undefined) prod.qtd = patch.qtd
        if (patch.valorUnitario !== undefined) prod.valorUnitario = patch.valorUnitario
        if (patch.prioridade !== undefined) prod.prioridade = patch.prioridade
        if (patch.situacaoAuto !== undefined) prod.situacaoAuto = patch.situacaoAuto
        if (patch.situacaoManual !== undefined) prod.situacaoManual = patch.situacaoManual
        if (patch.responsavel !== undefined) prod.responsavel = patch.responsavel
        if (patch.previsaoEntrega !== undefined) prod.previsaoEntrega = patch.previsaoEntrega
        if (patch.observacao !== undefined) prod.observacao = patch.observacao
        if (patch.evento !== undefined) prod.evento = patch.evento
        if (patch.amostra !== undefined) prod.amostra = patch.amostra
        if (patch.grade !== undefined) prod.grade = patch.grade
        if (patch.oficina !== undefined) prod.oficina = oficinaFromInput(patch.oficina, db.fornecedores)
        prod.status = situacaoEfetiva(prod) // recalcula a efetiva após a edição
        break
      }
    }
    demoSave(db)
    return
  }
  const payload: Record<string, unknown> = {}
  if (patch.uniformeId !== undefined) payload.uniforme_id = patch.uniformeId
  if (patch.corId !== undefined) payload.cor_id = patch.corId
  if (patch.tecidoId !== undefined) payload.tecido_id = patch.tecidoId
  if (patch.numeroProposta !== undefined) payload.numero_proposta = patch.numeroProposta || null
  if (patch.numeroPedido !== undefined) payload.numero_pedido = patch.numeroPedido || null
  if (patch.vendedor !== undefined) payload.vendedor = patch.vendedor || null
  if (patch.qtd !== undefined) payload.qtd = patch.qtd
  if (patch.valorUnitario !== undefined) payload.valor_unitario = patch.valorUnitario || null
  if (patch.prioridade !== undefined) payload.prioridade = patch.prioridade
  if (patch.situacaoAuto !== undefined) payload.situacao_auto = patch.situacaoAuto
  if (patch.situacaoManual !== undefined) payload.status = patch.situacaoManual
  if (patch.responsavel !== undefined) payload.responsavel = patch.responsavel || null
  if (patch.previsaoEntrega !== undefined) payload.previsao_entrega = patch.previsaoEntrega || null
  if (patch.observacao !== undefined) payload.observacao = patch.observacao || null
  if (patch.evento !== undefined) payload.evento = patch.evento
  if (patch.amostra !== undefined) payload.amostra = patch.amostra
  if (patch.grade !== undefined) payload.grade = patch.grade ?? {}
  if (patch.oficina !== undefined) Object.assign(payload, oficinaColumns(patch.oficina))
  const { error } = await supabase!.from('op_produtos').update(payload).eq('id', id)
  if (error) throw new Error(error.message)
}

/** Substitui as logomarcas de um produto (apaga as antigas e grava as novas). */
export async function setProdutoLogos(produtoId: string, logos: LogoInput[]): Promise<void> {
  invalidate('op:')
  if (isDemo) {
    const db = demoLoad()
    for (const ped of db.pedidos) {
      const prod = ped.produtos.find((p) => p.id === produtoId)
      if (prod) {
        prod.logos = logos.map((l) => logoFromInput(l, db.fornecedores))
        break
      }
    }
    demoSave(db)
    return
  }
  const del = await supabase!.from('op_produto_logo').delete().eq('produto_id', produtoId)
  if (del.error) throw new Error(del.error.message)
  if (logos.length) {
    const ins = await supabase!.from('op_produto_logo').insert(logos.map((l) => logoRow(produtoId, l)))
    if (ins.error) throw new Error(ins.error.message)
  }
}

/** Ordem (índice) de uma etapa no fluxo. -1 se desconhecida. */
function ordemEtapa(id: string): number {
  return ETAPAS.findIndex((e) => e.id === id)
}

/**
 * Move um item de etapa (para FRENTE ou para TRÁS). Registra SEMPRE o histórico
 * da movimentação (é o registro completo pedido). A linha do tempo acompanha o
 * sentido: avançar marca a etapa de origem como concluída; retroceder desfaz as
 * conclusões da etapa de destino em diante (o item ainda não as cumpriu de novo).
 */
export async function moveProduto(id: string, de: string, para: string, data: string, obs: string, usuario = ''): Promise<void> {
  invalidate('op:')
  const prog = progressoDaEtapa(para)
  const oDe = ordemEtapa(de)
  const oPara = ordemEtapa(para)
  const avanco = oPara > oDe
  // Ao retroceder, as etapas de "para" em diante deixam de estar concluídas.
  const etapasADesfazer = ETAPAS.filter((_, i) => i >= oPara).map((e) => e.id)

  if (isDemo) {
    const db = demoLoad()
    for (const ped of db.pedidos) {
      const prod = ped.produtos.find((p) => p.id === id)
      if (prod) {
        prod.etapaId = para
        prod.progresso = prog
        // Log SEMPRE (frente ou trás).
        prod.historico.push({ kind: 'mov', etapaDe: de, etapaPara: para, data, criadoEm: new Date().toISOString(), texto: obs || null, usuario: usuario || null })
        if (avanco) prod.datas[de] = data
        else for (const eid of etapasADesfazer) delete prod.datas[eid]
        // Entrada na Oficina preenche a Data de Envio da oficina (se ainda vazia).
        if (para === 'oficina') { prod.oficina = prod.oficina ?? { ...OFICINA_VAZIA }; if (!prod.oficina.dataEnvio) prod.oficina.dataEnvio = data }
        // Entrada na Aplicação de Logomarca preenche a Data de Envio das logos (se ainda vazia).
        if (para === 'logo') for (const l of prod.logos) { if (!l.dataEnvio) l.dataEnvio = data }
        break
      }
    }
    demoSave(db)
    return
  }
  // 1) O movimento em si.
  const up = await supabase!.from('op_produtos').update({ etapa_id: para, progresso: prog }).eq('id', id)
  if (up.error) throw new Error(up.error.message)
  // Entrada na Oficina preenche a Data de Envio da oficina, só se ainda estiver vazia.
  if (para === 'oficina') {
    const of = await supabase!.from('op_produtos').update({ oficina_data_envio: data }).eq('id', id).is('oficina_data_envio', null)
    if (of.error) throw new Error(of.error.message)
  }
  // Entrada na Aplicação de Logomarca preenche a Data de Envio das logos, só as ainda vazias.
  if (para === 'logo') {
    const lg = await supabase!.from('op_produto_logo').update({ data_envio: data }).eq('produto_id', id).is('data_envio', null)
    if (lg.error) throw new Error(lg.error.message)
  }
  // 2) O LOG — gravado antes do passo da linha do tempo, para nunca ser suprimido.
  const h = await supabase!.from('op_etapa_historico').insert({ produto_id: id, kind: 'mov', etapa_de: de, etapa_para: para, data, texto: obs || null, usuario: usuario || null })
  if (h.error) throw new Error(h.error.message)
  // 3) Linha do tempo (data de conclusão) coerente com o sentido.
  if (avanco) {
    const ed = await supabase!.from('op_produto_etapa').upsert({ produto_id: id, etapa_id: de, data_conclusao: data }, { onConflict: 'produto_id,etapa_id' })
    if (ed.error) throw new Error(ed.error.message)
  } else if (etapasADesfazer.length) {
    const ed = await supabase!.from('op_produto_etapa').delete().eq('produto_id', id).in('etapa_id', etapasADesfazer)
    if (ed.error) throw new Error(ed.error.message)
  }
}

export async function addObservacao(id: string, data: string, texto: string, usuario = ''): Promise<void> {
  if (isDemo) {
    const db = demoLoad()
    for (const ped of db.pedidos) {
      const prod = ped.produtos.find((p) => p.id === id)
      if (prod) { prod.historico.push({ kind: 'obs', data, criadoEm: new Date().toISOString(), texto, usuario: usuario || null }); break }
    }
    demoSave(db)
    return
  }
  const { error } = await supabase!.from('op_etapa_historico').insert({ produto_id: id, kind: 'obs', data, texto, usuario: usuario || null })
  if (error) throw new Error(error.message)
}

/** Exclui uma OP inteira (o pedido e seus itens somem do Fluxo/Ordens normais).
 *  É um soft-delete — os dados continuam no banco e a OP pode ser trazida de volta
 *  com `reativarPedido`. Aparece na tela Ordens de Produção com a situação "Excluído"
 *  enquanto não for reativada. */
export async function excluirPedido(opId: string, usuario?: string | null): Promise<void> {
  invalidate('op:')
  if (isDemo) {
    const db = demoLoad()
    const ped = db.pedidos.find((p) => p.id === opId)
    if (ped) { ped.excluido = true; ped.excluidoEm = hojeISOLocal(); ped.excluidoPor = usuario || ''; demoSave(db) }
    return
  }
  const { error } = await supabase!.from('op').update({ excluido: true, excluido_em: hojeISOLocal(), excluido_por: usuario || null }).eq('id', opId)
  if (error) throw new Error(error.message)
}

/** Reativa uma OP excluída por engano — volta a aparecer normalmente no Fluxo/Ordens. */
export async function reativarPedido(opId: string): Promise<void> {
  if (isDemo) {
    const db = demoLoad()
    const ped = db.pedidos.find((p) => p.id === opId)
    if (ped) { ped.excluido = false; ped.excluidoEm = ''; ped.excluidoPor = ''; demoSave(db) }
    return
  }
  const { error } = await supabase!.from('op').update({ excluido: false, excluido_em: null, excluido_por: null }).eq('id', opId)
  if (error) throw new Error(error.message)
}

/** Exclui um item/card criado por engano (não mexe nos outros itens do pedido). Irreversível. */
export async function deleteProduto(opId: string, produtoId: string): Promise<void> {
  invalidate('op:')
  if (isDemo) {
    const db = demoLoad()
    const ped = db.pedidos.find((p) => p.id === opId)
    if (ped) { ped.produtos = ped.produtos.filter((p) => p.id !== produtoId); demoSave(db) }
    return
  }
  for (const tabela of ['op_produto_logo', 'op_produto_etapa', 'op_etapa_historico'] as const) {
    const del = await supabase!.from(tabela).delete().eq('produto_id', produtoId)
    if (del.error) throw new Error(del.error.message)
  }
  const delProd = await supabase!.from('op_produtos').delete().eq('id', produtoId)
  if (delProd.error) throw new Error(delProd.error.message)
}
