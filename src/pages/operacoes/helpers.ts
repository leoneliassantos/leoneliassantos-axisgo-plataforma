import type { Pedido, Produto, StatusProd, Prioridade } from './data'
import { ETAPAS } from './data'

/** Última etapa do fluxo (Entregue/Finalizado). */
const ULTIMA_ETAPA = ETAPAS[ETAPAS.length - 1].id

/** ISO (YYYY-MM-DD) do dia de hoje, no fuso local. */
export function hojeISO(): string {
  const d = new Date()
  const p = (n: number) => `${n < 10 ? '0' : ''}${n}`
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** 'YYYY-MM-DD' → 'dd/mm'. Vazio devolve ''. */
export function fmtBR(iso: string): string {
  if (!iso) return ''
  const [, m, d] = iso.split('-')
  return d && m ? `${d}/${m}` : iso
}

/** Número → 'R$ 1.234,56'. */
export function fmtBRL(n: number): string {
  return (Number(n) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
}

/** 'YYYY-MM' → 'mm/aaaa'. Vazio devolve ''. */
export function fmtMesAno(ym: string): string {
  if (!ym) return ''
  const [y, m] = ym.split('-')
  return y && m ? `${m}/${y}` : ym
}

/** 'YYYY-MM-DD' → 'dd/mm/aaaa'. */
export function fmtBRfull(iso: string): string {
  if (!iso) return ''
  const [y, m, d] = iso.split('-')
  return d && m && y ? `${d}/${m}/${y}` : iso
}

/** Timestamp ISO (com hora, ex.: created_at) → 'dd/mm/aaaa às HH:MM' no fuso do navegador.
 *  É o momento em que o registro foi de fato salvo — diferente da data de ocorrência,
 *  que o usuário pode escolher retroativa. Vazio/inválido devolve ''. */
export function fmtBRDataHora(iso: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const p = (n: number) => `${n < 10 ? '0' : ''}${n}`
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} às ${p(d.getHours())}:${p(d.getMinutes())}`
}

/** Menor/maior ano aceito num campo de data (evita erros de digitação, ex.: ano 20026). */
export const ANO_MIN = 2000
export const ANO_MAX = 2100

/** Primeiro dia (ISO 'YYYY-MM-DD') do mês de uma data — padrão: mês corrente. */
export function inicioMes(iso: string = hojeISO()): string {
  return `${iso.slice(0, 8)}01`
}
/** Último dia (ISO 'YYYY-MM-DD') do mês de uma data — padrão: mês corrente. */
export function fimMes(iso: string = hojeISO()): string {
  const [y, m] = iso.split('-').map(Number)
  return `${iso.slice(0, 8)}${new Date(y, m, 0).getDate()}`
}
/** True quando a ISO é uma data real com ano de 4 dígitos dentro de [ANO_MIN, ANO_MAX]. */
export function dataValida(iso: string): boolean {
  if (!iso) return false
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso)
  if (!m) return false
  const ano = Number(m[1])
  if (ano < ANO_MIN || ano > ANO_MAX) return false
  return !Number.isNaN(new Date(`${iso}T00:00:00`).getTime())
}

/** Dias entre duas datas ISO (b - a). */
export function daysBetween(a: string, b: string): number {
  if (!a || !b) return 0
  const da = new Date(a).getTime()
  const db = new Date(b).getTime()
  return Math.round((db - da) / 86400000)
}

/** Nº(s) do Pedido pra exibir no resumo do painel: usa o do cabeçalho da OP
 *  quando preenchido; senão, os números distintos já informados nos itens
 *  (ex.: quando o Nº do Pedido só é conhecido depois e é lançado direto no
 *  card, sem editar o cabeçalho). Assim o painel sempre espelha o que foi
 *  cadastrado, seja na OP ou no item. */
export function numerosPedidoResumo(ped: Pedido): string {
  if (ped.numeroPedido) return ped.numeroPedido
  const distintos = [...new Set(ped.produtos.map((p) => p.numeroPedido).filter(Boolean))]
  return distintos.join(', ')
}

const PRIO_RANK: Record<Prioridade, number> = { alta: 3, media: 2, baixa: 1 }

export interface ResumoPedido {
  total: number
  totalPecas: number
  entregues: number
  atrasados: number
  alertas: number
  aguardando: number
  progresso: number
  situacao: StatusProd
  prioridade: Prioridade
}

/** Resumo do pedido derivado dos itens (situação NÃO é armazenada no banco). */
export function resumoPedido(ped: Pedido): ResumoPedido {
  const its = ped.produtos
  const total = its.length
  const totalPecas = its.reduce((s, i) => s + (i.qtd || 0), 0)
  const atrasados = its.filter((i) => i.status === 'atrasado').length
  const alertas = its.filter((i) => i.status === 'alerta').length
  const aguardando = its.filter((i) => i.status === 'aguardando').length
  const entregues = its.filter((i) => i.etapaId === ULTIMA_ETAPA).length
  const progresso = total ? Math.round(its.reduce((s, i) => s + (i.progresso || 0), 0) / total) : 0
  let situacao: StatusProd = 'ok'
  if (atrasados) situacao = 'atrasado'
  else if (aguardando) situacao = 'aguardando'
  else if (alertas) situacao = 'alerta'
  const rank = its.reduce((m, i) => Math.max(m, PRIO_RANK[i.prioridade] || 2), 0)
  const prioridade = (Object.keys(PRIO_RANK) as Prioridade[]).find((k) => PRIO_RANK[k] === rank) ?? 'media'
  return { total, totalPecas, entregues, atrasados, alertas, aguardando, progresso, situacao, prioridade }
}

/** Valor total do pedido = soma de (quantidade × valor unitário) de cada item. */
export function valorPedido(ped: Pedido): number {
  return ped.produtos.reduce((s, i) => s + (i.qtd || 0) * (i.valorUnitario || 0), 0)
}

/**
 * Dias que o item passou em cada etapa, derivado da movimentação dos cards.
 * Entrar numa etapa = data do movimento que trouxe o item para ela; sair = data
 * do movimento que o tirou. A etapa inicial usa a data do pedido como entrada; a
 * etapa atual conta até hoje (exceto a etapa final, que é o encerramento).
 */
export function temposPorEtapa(prod: Produto, dataInicial: string, hoje: string): Record<string, number> {
  const tempos: Record<string, number> = {}
  const add = (etapa: string, de: string, ate: string) => {
    if (!etapa || !de || !ate) return
    tempos[etapa] = (tempos[etapa] ?? 0) + Math.max(0, daysBetween(de, ate))
  }
  const moves = prod.historico
    .filter((h) => h.kind === 'mov' && h.etapaDe && h.etapaPara)
    .slice()
    .sort((a, b) => a.data.localeCompare(b.data))

  if (moves.length === 0) {
    if (prod.etapaId !== ULTIMA_ETAPA) add(prod.etapaId, dataInicial, hoje)
    return tempos
  }
  let etapaAtual = moves[0].etapaDe as string
  let entrou = dataInicial || moves[0].data
  for (const m of moves) {
    add(etapaAtual, entrou, m.data)
    etapaAtual = m.etapaPara as string
    entrou = m.data
  }
  // Etapa atual (ainda não saiu): conta até hoje, salvo se já é a etapa final.
  if (etapaAtual !== ULTIMA_ETAPA) add(etapaAtual, entrou, hoje)
  return tempos
}

/**
 * Data de entrada e de saída de cada etapa que o item já ocupou, a partir das
 * datas de conclusão gravadas por etapa (a mesma fonte que sempre alimentou a
 * linha do tempo — inclusive em cards antigos/importados, que podem não ter
 * histórico de movimentação completo). Saída de uma etapa e entrada da seguinte
 * são sempre a MESMA data. Cobre etapas puladas: a entrada da etapa de destino
 * usa a saída da última etapa realmente ocupada antes dela, não a pulada. Etapa
 * nunca ocupada não entra no resultado.
 */
export function datasPorEtapa(prod: Produto, dataInicial: string): Record<string, { entrada: string; saida?: string }> {
  const out: Record<string, { entrada: string; saida?: string }> = {}
  let entrada = dataInicial
  for (const e of ETAPAS) {
    const saida = prod.datas[e.id]
    if (saida) {
      out[e.id] = { entrada, saida }
      entrada = saida
    } else if (e.id === prod.etapaId) {
      out[e.id] = { entrada }
    }
  }
  return out
}

/** Etapa em que o item mais tempo ficou (o gargalo). Null se não houver dados. */
export function etapaGargalo(tempos: Record<string, number>): { etapaId: string; dias: number } | null {
  const ids = Object.keys(tempos)
  if (!ids.length) return null
  const etapaId = ids.reduce((a, b) => (tempos[b] > tempos[a] ? b : a))
  return { etapaId, dias: tempos[etapaId] }
}

/** Contagem de itens por etapa (para o mini-mapa da lista). */
export function contagemPorEtapa(ped: Pedido): Record<string, number> {
  const m: Record<string, number> = {}
  for (const e of ETAPAS) m[e.id] = 0
  for (const it of ped.produtos) m[it.etapaId] = (m[it.etapaId] ?? 0) + 1
  return m
}

/** Classe Tailwind do selo de status. */
export function statusClasse(s: StatusProd): string {
  switch (s) {
    case 'atrasado': return 'bg-neg/10 text-neg'
    case 'alerta': return 'bg-amber-500/12 text-amber-700'
    case 'aguardando': return 'bg-slate-500/12 text-slate-600'
    default: return 'bg-pos/10 text-pos'
  }
}

/** Cor do pontinho de prioridade. */
export function prioCor(p: Prioridade): string {
  return p === 'alta' ? '#e5484d' : p === 'media' ? '#f2a020' : '#93a1ac'
}

export function itemFiltraTexto(it: Produto, termo: string): boolean {
  if (!termo) return true
  const t = termo.toLowerCase()
  return [it.uniformeNome, it.corNome, it.numeroPedido, it.numeroProposta].join(' ').toLowerCase().includes(t)
}
