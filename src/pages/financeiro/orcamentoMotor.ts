/* ==================================================================== *
 *  Orçamento (FP&A) — MOTOR tributário e montagem da DRE orçada (Kanudos)
 *
 *  A planilha de budget é um SIMULADOR: uma base operacional única
 *  (receita, CMV, despesas, financeiro, CAPEX) e N cenários que mudam só
 *  a tributação (linha de Impostos) e a folha direta da fábrica (que varia
 *  por regime). Este módulo encoda isso: dado (base + premissas + regime),
 *  calcula a linha de Impostos e devolve a DRE completa do cenário.
 *
 *  As fórmulas de imposto foram reconciliadas AO CENTAVO contra a planilha
 *  "DRE Kanudos _ Budget 2027.xlsx" (abas DRE LP / Simples Puro / Simples H
 *  Com-Sem / LP-Com). Todas as alíquotas vêm de `premissas` (nada hardcoded
 *  — ver memory regras-negocio-auditavel-nao-hardcode); os defaults abaixo
 *  servem só para semear uma versão nova.
 * ==================================================================== */

export const MESES = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'] as const
export type Vetor12 = number[] // sempre length 12 (Jan..Dez)

export type RegimeId = 'lp' | 'simples_puro' | 'simples_h_com' | 'simples_h_sem' | 'lp_com'
export interface Regime { id: RegimeId; label: string; curto: string; reforma: boolean }
export const REGIMES: Regime[] = [
  { id: 'lp', label: 'Lucro Presumido', curto: 'LP', reforma: false },
  { id: 'simples_puro', label: 'Simples Nacional Puro', curto: 'Simples Puro', reforma: false },
  { id: 'simples_h_com', label: 'Simples Híbrido — Com Repasse', curto: 'Simples H (Com)', reforma: true },
  { id: 'simples_h_sem', label: 'Simples Híbrido — Sem Repasse', curto: 'Simples H (Sem)', reforma: true },
  { id: 'lp_com', label: 'Lucro Presumido 2027 (Reforma)', curto: 'LP Reforma', reforma: true },
]

/* ----------------------------- premissas ----------------------------- */
// Parâmetros editáveis do motor. Chaves estáveis (gravadas em fin_orcamento_premissas).
export interface Premissas {
  comissao_pct: number        // 0.07  — comissões sobre a receita
  mp_pct: number              // 0.2375 — MP e embalagem sobre a receita
  icms_pct: number            // 0.18  — ICMS débito (e crédito sobre a MP)
  simples_nominal: number     // 0.30  — alíquota nominal topo do Simples
  simples_parcela: number     // 720000 — parcela a deduzir (RBT12)
  simples_reducao_hibrido: number // 0.255 — redução do Simples no híbrido (IBS/CBS por fora)
  piscofins_pct: number       // 0.0365 — PIS/COFINS no LP (sobre receita líq. de ICMS)
  presuncao_irpj: number      // 0.08  — base presumida IRPJ
  irpj_pct: number            // 0.15
  irpj_adicional_pct: number  // 0.10  — adicional sobre o que exceder o teto
  irpj_adicional_teto: number // 20000 — teto mensal do adicional
  presuncao_csll: number      // 0.12  — base presumida CSLL
  csll_pct: number            // 0.09
  repasse_cbs_ibs: number     // 0.113 — crédito/repasse CBS-IBS sobre a MP (reforma)
  folha_direta_lp: number     // 60925 — Pessoal Direto fábrica/mês (regimes LP)
  folha_direta_simples: number// 49883 — Pessoal Direto fábrica/mês (regimes Simples)
}

export const PREMISSAS_PADRAO: Premissas = {
  comissao_pct: 0.07, mp_pct: 0.2375, icms_pct: 0.18,
  simples_nominal: 0.30, simples_parcela: 720000, simples_reducao_hibrido: 0.255,
  piscofins_pct: 0.0365, presuncao_irpj: 0.08, irpj_pct: 0.15,
  irpj_adicional_pct: 0.10, irpj_adicional_teto: 20000, presuncao_csll: 0.12, csll_pct: 0.09,
  repasse_cbs_ibs: 0.113, folha_direta_lp: 60925, folha_direta_simples: 49883,
}

// Rótulos para a tela de premissas (grupo + descrição amigável).
export const PREMISSAS_META: { chave: keyof Premissas; label: string; grupo: string; pct?: boolean }[] = [
  { chave: 'comissao_pct', label: 'Comissões sobre a receita', grupo: 'Receita', pct: true },
  { chave: 'mp_pct', label: 'MP e embalagem sobre a receita', grupo: 'Custos', pct: true },
  { chave: 'icms_pct', label: 'ICMS (débito e crédito s/ MP)', grupo: 'ICMS', pct: true },
  { chave: 'simples_nominal', label: 'Simples — alíquota nominal', grupo: 'Simples', pct: true },
  { chave: 'simples_parcela', label: 'Simples — parcela a deduzir (RBT12)', grupo: 'Simples' },
  { chave: 'simples_reducao_hibrido', label: 'Simples híbrido — redução', grupo: 'Simples', pct: true },
  { chave: 'piscofins_pct', label: 'PIS/COFINS (LP, s/ receita líq. ICMS)', grupo: 'Lucro Presumido', pct: true },
  { chave: 'presuncao_irpj', label: 'IRPJ — base presumida', grupo: 'Lucro Presumido', pct: true },
  { chave: 'irpj_pct', label: 'IRPJ — alíquota', grupo: 'Lucro Presumido', pct: true },
  { chave: 'irpj_adicional_pct', label: 'IRPJ — adicional', grupo: 'Lucro Presumido', pct: true },
  { chave: 'irpj_adicional_teto', label: 'IRPJ — teto do adicional (mês)', grupo: 'Lucro Presumido' },
  { chave: 'presuncao_csll', label: 'CSLL — base presumida', grupo: 'Lucro Presumido', pct: true },
  { chave: 'csll_pct', label: 'CSLL — alíquota', grupo: 'Lucro Presumido', pct: true },
  { chave: 'repasse_cbs_ibs', label: 'CBS/IBS — repasse/crédito s/ MP (reforma)', grupo: 'Reforma', pct: true },
  { chave: 'folha_direta_lp', label: 'Folha direta fábrica/mês (LP)', grupo: 'Folha' },
  { chave: 'folha_direta_simples', label: 'Folha direta fábrica/mês (Simples)', grupo: 'Folha' },
]

/* -------------------------- base operacional -------------------------- */
// Vetores mensais vindos do import (recalculados a partir dos meses, sem os
// totais anuais "drifted" da planilha). Receita/MP/comissão/folha/impostos são
// paramétricos (o motor calcula); o resto é a base fixa do cenário.
export interface BaseOperacional {
  receita: Vetor12          // Receitas (bruta, sem repasse)
  devolucoes: Vetor12       // Devoluções de vendas
  outrosCustos: Vetor12     // Custos diretos além de MP e folha (frete, gás, PJ…)
  despesasGA: Vetor12       // Total de Despesas Gerais e Administrativas
  financeiro: Vetor12       // Resultado Financeiro (empréstimos etc.)
  capex: Vetor12            // Máquinas e Equipamentos (CAPEX)
}

export const zero12 = (): Vetor12 => Array(12).fill(0)
const soma = (v: Vetor12) => v.reduce((s, x) => s + x, 0)
const add = (a: Vetor12, b: Vetor12): Vetor12 => a.map((x, i) => x + b[i])
const mul = (v: Vetor12, k: number): Vetor12 => v.map((x) => x * k)
const sub = (a: Vetor12, b: Vetor12): Vetor12 => a.map((x, i) => x - b[i])

/* ------------------------- motor de impostos ------------------------- *
 * Imposto do mês para um regime. `rec` = receita bruta base do mês (sem
 * repasse); `mp` = MP e embalagem do mês. Reconciliado ao centavo. */
export function impostosMes(regime: RegimeId, rec: number, mp: number, p: Premissas): number {
  const icmsLiq = rec * p.icms_pct - mp * p.icms_pct
  const irpjCsll = rec * p.presuncao_irpj * p.irpj_pct
    + Math.max(rec * p.presuncao_irpj - p.irpj_adicional_teto, 0) * p.irpj_adicional_pct
    + rec * p.presuncao_csll * p.csll_pct
  const aliqSimples = (base: number) => base * (p.simples_nominal - p.simples_parcela / (base * 12))
  switch (regime) {
    case 'lp':
      return (rec - rec * p.icms_pct) * p.piscofins_pct + icmsLiq + irpjCsll
    case 'simples_puro':
      return aliqSimples(rec) + icmsLiq
    case 'simples_h_com':
      return aliqSimples(rec) * (1 - p.simples_reducao_hibrido) + icmsLiq - mp * p.repasse_cbs_ibs
    case 'simples_h_sem': {
      const r2 = rec / (1 + p.repasse_cbs_ibs)
      const icms2 = r2 * p.icms_pct - mp * p.icms_pct
      return aliqSimples(r2) * (1 - p.simples_reducao_hibrido) + icms2 - mp * p.repasse_cbs_ibs
    }
    case 'lp_com':
      return icmsLiq + irpjCsll - mp * p.repasse_cbs_ibs
  }
}

const folhaDiretaMes = (regime: RegimeId, p: Premissas) =>
  regime === 'lp' || regime === 'lp_com' ? p.folha_direta_lp : p.folha_direta_simples

// CBS/IBS "por fora" absorvido como dedução: só no híbrido Sem Repasse (a
// empresa não embute no preço, então come o imposto). Nos demais é pass-through.
const cbsAbsorvidoMes = (regime: RegimeId, rec: number, p: Premissas) =>
  regime === 'simples_h_sem' ? (rec / (1 + p.repasse_cbs_ibs)) * p.repasse_cbs_ibs : 0

/* --------------------------- DRE do cenário --------------------------- */
export type TipoLinha = 'input' | 'calc' | 'subtotal' | 'resultado'
export interface LinhaDRE {
  chave: string
  label: string
  tipo: TipoLinha
  nivel: 0 | 1          // 1 = linha indentada (componente de um subtotal)
  valores: Vetor12
  anual: number
  pctRL?: number        // % sobre a Receita Líquida anual (linhas-chave)
}
export interface ResumoCenario {
  receita: number; impostos: number; cargaTrib: number
  receitaLiquida: number; lucroBruto: number; margemBruta: number
  ebitda: number; margemEbitda: number
  resultado: number; margem: number
}
export interface Cenario { regime: Regime; linhas: LinhaDRE[]; resumo: ResumoCenario }

/* Monta a DRE completa de um regime a partir da base + premissas. */
export function calcularCenario(base: BaseOperacional, p: Premissas, regime: RegimeId): Cenario {
  const receita = base.receita
  const comissoes = mul(receita, p.comissao_pct)
  const mp = mul(receita, p.mp_pct)
  const impostos = receita.map((r, i) => impostosMes(regime, r, mp[i], p))
  const cbsAbs = receita.map((r) => cbsAbsorvidoMes(regime, r, p))
  const folha = receita.map(() => folhaDiretaMes(regime, p))

  const deducoes = add(add(comissoes, base.devolucoes), impostos)
  const receitaLiq = sub(sub(receita, deducoes), cbsAbs)
  const cmv = add(add(mp, folha), base.outrosCustos)
  const lucroBruto = sub(receitaLiq, cmv)
  const ebitda = sub(lucroBruto, base.despesasGA)
  const resultado = sub(sub(ebitda, base.financeiro), base.capex)

  const rlAnual = soma(receitaLiq)
  const pct = (v: number) => (rlAnual !== 0 ? v / rlAnual : 0)
  const L = (chave: string, label: string, tipo: TipoLinha, nivel: 0 | 1, valores: Vetor12, comPct = false): LinhaDRE => ({
    chave, label, tipo, nivel, valores, anual: soma(valores), ...(comPct ? { pctRL: pct(soma(valores)) } : {}),
  })

  const linhas: LinhaDRE[] = [
    L('receita', 'Receitas', 'input', 0, receita),
    L('comissoes', 'Comissões', 'calc', 1, comissoes),
    L('devolucoes', 'Devoluções de vendas', 'input', 1, base.devolucoes),
    L('impostos', 'Impostos', 'calc', 1, impostos),
    L('cbs_absorvido', 'CBS/IBS absorvido', 'calc', 1, cbsAbs),
    L('receita_liquida', 'Receita Líquida', 'subtotal', 0, receitaLiq),
    L('mp', 'MP e embalagem', 'calc', 1, mp),
    L('folha_direta', 'Pessoal Direto (Fábrica)', 'calc', 1, folha),
    L('outros_custos', 'Outros custos diretos', 'input', 1, base.outrosCustos),
    L('cmv', 'Custos Diretos — CMV', 'subtotal', 0, cmv, true),
    L('lucro_bruto', 'Lucro Bruto', 'subtotal', 0, lucroBruto, true),
    L('despesas_ga', 'Despesas Gerais e Administrativas', 'input', 0, base.despesasGA, true),
    L('ebitda', 'EBITDA', 'resultado', 0, ebitda, true),
    L('financeiro', 'Resultado Financeiro', 'input', 0, base.financeiro),
    L('capex', 'Máquinas e Equipamentos (CAPEX)', 'input', 0, base.capex),
    L('resultado', 'Resultado', 'resultado', 0, resultado, true),
  ]

  const receitaAnual = soma(receita)
  const resultadoAnual = soma(resultado)
  const resumo: ResumoCenario = {
    receita: receitaAnual,
    impostos: soma(impostos),
    cargaTrib: receitaAnual !== 0 ? soma(impostos) / receitaAnual : 0,
    receitaLiquida: rlAnual,
    lucroBruto: soma(lucroBruto),
    margemBruta: pct(soma(lucroBruto)),
    ebitda: soma(ebitda),
    margemEbitda: pct(soma(ebitda)),
    resultado: resultadoAnual,
    margem: rlAnual !== 0 ? resultadoAnual / rlAnual : 0,
  }
  return { regime: REGIMES.find((r) => r.id === regime)!, linhas, resumo }
}

/* Todos os cenários de uma vez (para o Comparativo), já ordenados por Resultado. */
export function calcularTodos(base: BaseOperacional, p: Premissas): Cenario[] {
  return REGIMES.map((r) => calcularCenario(base, p, r.id)).sort((a, b) => b.resumo.resultado - a.resumo.resultado)
}

/* ---------------------- explicação da tributação ---------------------- *
 * Texto gerado a partir das PREMISSAS reais da versão (não hardcoded): se o
 * usuário mudar uma alíquota, a explicação acompanha. Usado na tela, por cenário. */
export interface ItemImposto { imposto: string; descricao: string }
export interface ExplicacaoRegime { resumo: string; itens: ItemImposto[]; nota?: string }

const pc = (v: number) => `${(v * 100).toLocaleString('pt-BR', { maximumFractionDigits: 2 })}%`
const rs = (v: number) => `R$ ${v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

export function explicarRegime(regime: RegimeId, p: Premissas): ExplicacaoRegime {
  const icms: ItemImposto = {
    imposto: 'ICMS',
    descricao: `${pc(p.icms_pct)} sobre a receita (débito), abatendo um crédito de ${pc(p.icms_pct)} sobre a matéria-prima.`,
  }
  const irpj: ItemImposto = {
    imposto: 'IRPJ',
    descricao: `${pc(p.irpj_pct)} sobre o lucro presumido (${pc(p.presuncao_irpj)} da receita), mais adicional de ${pc(p.irpj_adicional_pct)} sobre o que exceder ${rs(p.irpj_adicional_teto)}/mês.`,
  }
  const csll: ItemImposto = {
    imposto: 'CSLL',
    descricao: `${pc(p.csll_pct)} sobre a base presumida de ${pc(p.presuncao_csll)} da receita.`,
  }
  const creditoCbs: ItemImposto = {
    imposto: 'Crédito CBS/IBS',
    descricao: `crédito de ${pc(p.repasse_cbs_ibs)} sobre a matéria-prima, que reduz o imposto a pagar (regra da reforma).`,
  }
  const das = (reduzido: boolean, desinflada: boolean): ItemImposto => ({
    imposto: 'Simples Nacional (DAS)',
    descricao: `alíquota efetiva = ${pc(p.simples_nominal)} − (${rs(p.simples_parcela)} ÷ RBT12), onde RBT12 é a receita acumulada em 12 meses`
      + (reduzido ? `, com redução de ${pc(p.simples_reducao_hibrido)} (a fatia de CBS/IBS sai do DAS)` : '')
      + (desinflada ? `, calculada sobre a receita "desinflada" (÷ ${(1 + p.repasse_cbs_ibs).toLocaleString('pt-BR')})` : '') + '.',
  })

  switch (regime) {
    case 'lp':
      return {
        resumo: 'Lucro Presumido (regime atual, pré-reforma). Os tributos federais incidem sobre uma base presumida da receita, somados a PIS/COFINS e ICMS.',
        itens: [
          { imposto: 'PIS/COFINS', descricao: `${pc(p.piscofins_pct)} sobre a receita já líquida do ICMS.` },
          icms, irpj, csll,
        ],
      }
    case 'simples_puro':
      return {
        resumo: 'Simples Nacional "puro": um único imposto (DAS) com alíquota efetiva pela faixa de faturamento, somado ao ICMS.',
        itens: [das(false, false), icms],
      }
    case 'simples_h_com':
      return {
        resumo: 'Simples Híbrido na fase da reforma, COM repasse: a parcela de CBS/IBS sai do DAS e é cobrada por fora (do cliente), e a empresa toma crédito de CBS/IBS.',
        itens: [das(true, false), icms, creditoCbs],
        nota: 'Como o CBS/IBS é repassado ao preço, ele é pass-through: entra na receita e sai como dedução, sem afetar a margem.',
      }
    case 'simples_h_sem':
      return {
        resumo: 'Simples Híbrido na fase da reforma, SEM repasse: a empresa NÃO embute o CBS/IBS no preço — absorve o imposto.',
        itens: [das(true, true), { ...icms, descricao: `${pc(p.icms_pct)} sobre a receita desinflada, abatendo crédito de ${pc(p.icms_pct)} sobre a matéria-prima.` }, creditoCbs],
        nota: 'Por não repassar, o CBS/IBS é absorvido como dedução e reduz a Receita Líquida (e a margem).',
      }
    case 'lp_com':
      return {
        resumo: 'Lucro Presumido pós-reforma: sai o PIS/COFINS (substituído pelo novo sistema CBS/IBS) e entra o crédito de CBS/IBS sobre a matéria-prima. IRPJ, CSLL e ICMS seguem como no Presumido atual.',
        itens: [icms, irpj, csll, creditoCbs],
        nota: 'Em relação ao Lucro Presumido atual, o ganho vem de retirar o PIS/COFINS e passar a creditar CBS/IBS.',
      }
  }
}
