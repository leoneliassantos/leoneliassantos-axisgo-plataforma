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

// Todos os cenários são SEM repasse de CBS/IBS (a empresa absorve o imposto na reforma).
export type RegimeId = 'lp' | 'lucro_real' | 'simples_puro' | 'simples_h_sem' | 'lp_sem'
export interface Regime { id: RegimeId; label: string; curto: string; reforma: boolean }
export const REGIMES: Regime[] = [
  { id: 'lp', label: 'Lucro Presumido', curto: 'LP', reforma: false },
  { id: 'lucro_real', label: 'Lucro Real', curto: 'Lucro Real', reforma: false },
  { id: 'simples_puro', label: 'Simples Nacional Puro', curto: 'Simples Puro', reforma: false },
  { id: 'simples_h_sem', label: 'Simples Híbrido (Reforma)', curto: 'Simples Híbrido', reforma: true },
  { id: 'lp_sem', label: 'Lucro Presumido (Reforma)', curto: 'LP Reforma', reforma: true },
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
  pis_cofins_real: number     // 0.0925 — PIS/COFINS não-cumulativo no Lucro Real (crédito sobre a MP)
  presuncao_irpj: number      // 0.08  — base presumida IRPJ
  irpj_pct: number            // 0.15
  irpj_adicional_pct: number  // 0.10  — adicional sobre o que exceder o teto
  irpj_adicional_teto: number // 20000 — teto mensal do adicional
  presuncao_csll: number      // 0.12  — base presumida CSLL
  csll_pct: number            // 0.09
  repasse_cbs_ibs: number     // 0.104 — CBS/IBS reforma: alíquota EFETIVA 2027 (dirige o cálculo oficial e a desinflação)
  // FOLHA. Provisões (13º, férias) formam a "base com provisões" = salário × (1 + 13º + férias).
  // Os encargos incidem sobre ESSA base (compõem). FGTS em todos; INSS/RAT/Terceiros só LP/Real
  // (no Simples o CPP está no DAS). Fator = (1+13º+férias) × (1 + encargos do regime).
  decimo_pct: number          // 0.0833 — 13º (1/12)
  ferias_pct: number          // 0.1111 — férias + 1/3
  fgts_pct: number            // 0.08   — FGTS (todos os regimes)
  patronal_pct: number        // 0.20   — INSS patronal/CPP (só LP / Lucro Real)
  rat_pct: number             // 0.03   — RAT (só LP / Lucro Real)
  fap: number                 // 1.0    — multiplicador FAP sobre o RAT
  terceiros_pct: number       // 0.058  — Terceiros/Sistema S (só LP / Lucro Real)
  dias_uteis: number          // 22     — dias úteis/mês (benefícios por dia, ex. VT)
}

export const PREMISSAS_PADRAO: Premissas = {
  comissao_pct: 0.07, mp_pct: 0.2375, icms_pct: 0.18,
  simples_nominal: 0.30, simples_parcela: 720000, simples_reducao_hibrido: 0.255,
  piscofins_pct: 0.0365, pis_cofins_real: 0.0925, presuncao_irpj: 0.08, irpj_pct: 0.15,
  irpj_adicional_pct: 0.10, irpj_adicional_teto: 20000, presuncao_csll: 0.12, csll_pct: 0.09,
  repasse_cbs_ibs: 0.104,
  decimo_pct: 0.083333, ferias_pct: 0.111111, fgts_pct: 0.08, patronal_pct: 0.20, rat_pct: 0.03, fap: 1.0, terceiros_pct: 0.058,
  dias_uteis: 22,
}
// Salário mensal semeado no import (a aba "DRE" base vem com Pessoal Direto zerado). ~39.142
// reproduz, com os encargos comuns, a folha-base de 49.883 que estava na planilha.
export const FOLHA_SALARIO_PADRAO = 39142

// Rótulos para a tela de premissas (grupo + descrição amigável).
export const PREMISSAS_META: { chave: keyof Premissas; label: string; grupo: string; pct?: boolean }[] = [
  { chave: 'comissao_pct', label: 'Comissões sobre a receita', grupo: 'Receita', pct: true },
  { chave: 'mp_pct', label: 'MP e embalagem sobre a receita', grupo: 'Custos', pct: true },
  { chave: 'icms_pct', label: 'ICMS (débito e crédito s/ MP)', grupo: 'ICMS', pct: true },
  { chave: 'simples_nominal', label: 'Simples — alíquota nominal', grupo: 'Simples', pct: true },
  { chave: 'simples_parcela', label: 'Simples — parcela a deduzir (RBT12)', grupo: 'Simples' },
  { chave: 'simples_reducao_hibrido', label: 'Simples híbrido — redução', grupo: 'Simples', pct: true },
  { chave: 'piscofins_pct', label: 'PIS/COFINS (LP, s/ receita líq. ICMS)', grupo: 'Lucro Presumido', pct: true },
  { chave: 'pis_cofins_real', label: 'PIS/COFINS não-cumulativo (Lucro Real)', grupo: 'Lucro Real', pct: true },
  { chave: 'presuncao_irpj', label: 'IRPJ — base presumida', grupo: 'Lucro Presumido', pct: true },
  { chave: 'irpj_pct', label: 'IRPJ — alíquota', grupo: 'Lucro Presumido', pct: true },
  { chave: 'irpj_adicional_pct', label: 'IRPJ — adicional', grupo: 'Lucro Presumido', pct: true },
  { chave: 'irpj_adicional_teto', label: 'IRPJ — teto do adicional (mês)', grupo: 'Lucro Presumido' },
  { chave: 'presuncao_csll', label: 'CSLL — base presumida', grupo: 'Lucro Presumido', pct: true },
  { chave: 'csll_pct', label: 'CSLL — alíquota', grupo: 'Lucro Presumido', pct: true },
  { chave: 'repasse_cbs_ibs', label: 'CBS/IBS reforma — alíquota efetiva (2027)', grupo: 'Reforma', pct: true },
  { chave: 'decimo_pct', label: '13º — provisão (1/12)', grupo: 'Folha', pct: true },
  { chave: 'ferias_pct', label: 'Férias + 1/3 — provisão (1/9)', grupo: 'Folha', pct: true },
  { chave: 'fgts_pct', label: 'FGTS (todos os regimes)', grupo: 'Folha', pct: true },
  { chave: 'patronal_pct', label: 'INSS patronal/CPP (só LP e Lucro Real)', grupo: 'Folha', pct: true },
  { chave: 'rat_pct', label: 'RAT (só LP e Lucro Real)', grupo: 'Folha', pct: true },
  { chave: 'fap', label: 'FAP — multiplicador do RAT', grupo: 'Folha' },
  { chave: 'terceiros_pct', label: 'Terceiros/Sistema S (só LP e Lucro Real)', grupo: 'Folha', pct: true },
  { chave: 'dias_uteis', label: 'Dias úteis/mês (benefícios por dia, ex. VT)', grupo: 'Folha' },
]

/* -------------------------- base operacional -------------------------- */
// Vetores mensais vindos do import (recalculados a partir dos meses, sem os
// totais anuais "drifted" da planilha). Receita/MP/comissão/folha/impostos são
// paramétricos (o motor calcula); o resto é a base fixa do cenário.
export interface BaseOperacional {
  receita: Vetor12          // Receitas (bruta, sem repasse)
  devolucoes: Vetor12       // Devoluções de vendas
  folhaCusto: Vetor12       // Folha-base roteada p/ CUSTOS (Pessoal Direto / fábrica) — salários, sem encargo
  folhaDespesa: Vetor12     // Folha-base roteada p/ SG&A (Despesas com Pessoal) — salários, sem encargo
  beneficioCusto: Vetor12   // Benefícios (VT/VR/cesta…) roteados p/ CUSTOS — valor direto, SEM encargo
  beneficioDespesa: Vetor12 // Benefícios roteados p/ SG&A — valor direto, SEM encargo
  outrosCustos: Vetor12     // Custos diretos além de MP e folha (frete, gás, PJ…)
  despesasGA: Vetor12       // Despesas Gerais e Administrativas (contas; a folha-SG&A é somada à parte)
  financeiro: Vetor12       // Resultado Financeiro (empréstimos etc.)
  capex: Vetor12            // Máquinas e Equipamentos (CAPEX)
}

// destino da folha de uma pessoa (gravado em grupo da linha): 'custo' (CMV) | 'despesa' (SG&A)
export type DestinoFolha = 'custo' | 'despesa'

export const zero12 = (): Vetor12 => Array(12).fill(0)

// Linha crua vinda do banco (fin_orcamento_linhas). bloco novo (detalhe) OU, em versões
// antigas, só agregados por linha_chave. baseDeLinhas aceita os dois formatos.
export interface LinhaBanco { bloco?: string | null; grupo?: string | null; linha_chave?: string | null; mes: number; valor: number }

/* Agrega o DETALHE (ou os agregados antigos) na BaseOperacional que o motor consome. */
export function baseDeLinhas(linhas: LinhaBanco[]): BaseOperacional {
  const acc: Record<string, Vetor12> = {
    receita: zero12(), devolucoes: zero12(), folhaCusto: zero12(), folhaDespesa: zero12(),
    beneficioCusto: zero12(), beneficioDespesa: zero12(), custo: zero12(),
    despesa: zero12(), financeiro: zero12(), capex: zero12(),
  }
  for (const l of linhas) {
    const m = Number(l.mes) - 1
    if (m < 0 || m > 11) continue
    const v = Number(l.valor) || 0
    const b = (l.bloco || '').toString()
    const ch = (l.linha_chave || '').toString()
    const paraDespesa = (l.grupo || '').toString() === 'despesa'
    // formato novo (detalhe por bloco)
    if (b === 'receita') acc.receita[m] += v
    else if (b === 'deducao') acc.devolucoes[m] += v
    else if (b === 'folha') { if (paraDespesa) acc.folhaDespesa[m] += v; else acc.folhaCusto[m] += v }
    else if (b === 'beneficio') { if (paraDespesa) acc.beneficioDespesa[m] += v; else acc.beneficioCusto[m] += v }
    else if (b === 'custo') acc.custo[m] += v
    else if (b === 'despesa') acc.despesa[m] += v
    else if (b === 'financeiro') acc.financeiro[m] += v
    else if (b === 'capex') acc.capex[m] += v
    // formato antigo (agregados por linha_chave, sem bloco)
    else if (ch === 'receita') acc.receita[m] += v
    else if (ch === 'devolucoes') acc.devolucoes[m] += v
    else if (ch === 'outros_custos') acc.custo[m] += v
    else if (ch === 'despesas_ga') acc.despesa[m] += v
    else if (ch === 'financeiro') acc.financeiro[m] += v
    else if (ch === 'capex') acc.capex[m] += v
  }
  return {
    receita: acc.receita, devolucoes: acc.devolucoes, folhaCusto: acc.folhaCusto, folhaDespesa: acc.folhaDespesa,
    beneficioCusto: acc.beneficioCusto, beneficioDespesa: acc.beneficioDespesa,
    outrosCustos: acc.custo, despesasGA: acc.despesa, financeiro: acc.financeiro, capex: acc.capex,
  }
}

/* ---- modelo estruturado (detalhe editável) p/ folha com quantidade e benefícios atribuídos ---- */
export interface MetaBeneficio { unidade?: 'mes' | 'dia'; desconto_pct?: number; aplicaveis?: string[] }
export interface LinhaDetalhe {
  bloco: string; grupo?: string | null; linha_chave: string
  quantidade?: number; valores: Vetor12; meta?: MetaBeneficio | null
}

/* Monta a BaseOperacional a partir do DETALHE estruturado:
 *  - salários: folha bruta = quantidade × salário unitário (célula), por destino (grupo custo/despesa);
 *  - benefícios: distribuídos sobre os cargos marcados (meta.aplicaveis) — por pessoa, com desconto
 *    (ex. VT: min(valor, salário_unit × desconto_pct)) e unidade 'dia' × dias_uteis; roteados pelo
 *    destino do CARGO. Os demais blocos somam direto (receita/custo/despesa/financeiro/capex). */
export function montarBase(linhas: LinhaDetalhe[], p: Premissas): BaseOperacional {
  const acc: Record<string, Vetor12> = {
    receita: zero12(), devolucoes: zero12(), folhaCusto: zero12(), folhaDespesa: zero12(),
    beneficioCusto: zero12(), beneficioDespesa: zero12(), custo: zero12(), despesa: zero12(), financeiro: zero12(), capex: zero12(),
  }
  // cargos (p/ distribuir benefícios): chave → { qtd, unit[], destino }
  const cargos = new Map<string, { qtd: number; unit: Vetor12; destino: 'custo' | 'despesa' }>()
  for (const l of linhas) {
    const b = (l.bloco || '').toString()
    const destino: 'custo' | 'despesa' = (l.grupo || '').toString() === 'despesa' ? 'despesa' : 'custo'
    const qtd = l.quantidade == null ? 1 : Number(l.quantidade) || 0
    if (b === 'folha') {
      const alvo = destino === 'despesa' ? acc.folhaDespesa : acc.folhaCusto
      for (let i = 0; i < 12; i++) alvo[i] += qtd * (Number(l.valores[i]) || 0)
      cargos.set(l.linha_chave, { qtd, unit: l.valores.map((v) => Number(v) || 0), destino })
    } else if (b === 'receita') for (let i = 0; i < 12; i++) acc.receita[i] += Number(l.valores[i]) || 0
    else if (b === 'deducao') for (let i = 0; i < 12; i++) acc.devolucoes[i] += Number(l.valores[i]) || 0
    else if (b === 'custo') for (let i = 0; i < 12; i++) acc.custo[i] += Number(l.valores[i]) || 0
    else if (b === 'despesa') for (let i = 0; i < 12; i++) acc.despesa[i] += Number(l.valores[i]) || 0
    else if (b === 'financeiro') for (let i = 0; i < 12; i++) acc.financeiro[i] += Number(l.valores[i]) || 0
    else if (b === 'capex') for (let i = 0; i < 12; i++) acc.capex[i] += Number(l.valores[i]) || 0
  }
  // benefícios: distribui sobre os cargos marcados
  for (const l of linhas) {
    if ((l.bloco || '') !== 'beneficio') continue
    const meta = l.meta || {}
    const porDia = meta.unidade === 'dia'
    const desc = Number(meta.desconto_pct) || 0
    const aplic = meta.aplicaveis || []
    for (const chave of aplic) {
      const cargo = cargos.get(chave); if (!cargo) continue
      const alvo = cargo.destino === 'despesa' ? acc.beneficioDespesa : acc.beneficioCusto
      for (let i = 0; i < 12; i++) {
        const valorMensal = (Number(l.valores[i]) || 0) * (porDia ? p.dias_uteis : 1)
        const desconto = Math.min(valorMensal, cargo.unit[i] * desc)
        alvo[i] += cargo.qtd * (valorMensal - desconto)
      }
    }
  }
  return {
    receita: acc.receita, devolucoes: acc.devolucoes, folhaCusto: acc.folhaCusto, folhaDespesa: acc.folhaDespesa,
    beneficioCusto: acc.beneficioCusto, beneficioDespesa: acc.beneficioDespesa,
    outrosCustos: acc.custo, despesasGA: acc.despesa, financeiro: acc.financeiro, capex: acc.capex,
  }
}
const soma = (v: Vetor12) => v.reduce((s, x) => s + x, 0)
const add = (a: Vetor12, b: Vetor12): Vetor12 => a.map((x, i) => x + b[i])
const mul = (v: Vetor12, k: number): Vetor12 => v.map((x) => x * k)
const sub = (a: Vetor12, b: Vetor12): Vetor12 => a.map((x, i) => x - b[i])

/* ------------------------- motor de impostos ------------------------- *
 * Imposto do mês para um regime. `rec` = receita bruta base do mês (sem
 * repasse); `mp` = MP e embalagem do mês. Reconciliado ao centavo. */
// Impostos SOBRE A RECEITA (Presumido/Simples/Reforma). O Lucro Real tributa o
// lucro efetivo e é calculado em calcularCenario (precisa da DRE inteira).
// `cbsIbsOficial`: quando true (Fase B — modo oficial), o CRÉDITO aproximado de
// CBS/IBS sobre a MP (`− mp × repasse_cbs_ibs`) NÃO entra aqui — o CBS/IBS líquido
// (débito−crédito) oficial é aplicado inteiro na linha "CBS/IBS absorvido" em
// calcularCenario. A desinflação da receita (rd) segue usando `repasse_cbs_ibs`
// porque, por decisão (swap cirúrgico), as bases de ICMS/Simples/IRPJ dos cenários
// de reforma permanecem exatamente como reconciliadas.
export function impostosMes(regime: RegimeId, rec: number, mp: number, p: Premissas, cbsIbsOficial = false): number {
  const icmsLiq = rec * p.icms_pct - mp * p.icms_pct
  const irpjCsllPresumido = (r: number) => r * p.presuncao_irpj * p.irpj_pct
    + Math.max(r * p.presuncao_irpj - p.irpj_adicional_teto, 0) * p.irpj_adicional_pct
    + r * p.presuncao_csll * p.csll_pct
  const aliqSimples = (base: number) => base * (p.simples_nominal - p.simples_parcela / (base * 12))
  const creditoMpAprox = cbsIbsOficial ? 0 : mp * p.repasse_cbs_ibs
  switch (regime) {
    case 'lp':
      return (rec - rec * p.icms_pct) * p.piscofins_pct + icmsLiq + irpjCsllPresumido(rec)
    case 'simples_puro':
      return aliqSimples(rec) + icmsLiq
    case 'simples_h_sem': {
      const rd = rec / (1 + p.repasse_cbs_ibs)   // receita "desinflada" (CBS/IBS absorvido)
      return aliqSimples(rd) * (1 - p.simples_reducao_hibrido) + (rd * p.icms_pct - mp * p.icms_pct) - creditoMpAprox
    }
    case 'lp_sem': {
      const rd = rec / (1 + p.repasse_cbs_ibs)   // LP pós-reforma SEM repasse (análogo ao híbrido): sem PIS/COFINS, com crédito CBS/IBS
      return (rd * p.icms_pct - mp * p.icms_pct) + irpjCsllPresumido(rd) - creditoMpAprox
    }
    case 'lucro_real':
      return 0   // calculado em calcularCenario (depende do lucro antes do IR)
  }
}

// base.folha guarda SALÁRIOS. O custo de folha = salário × fator do regime, onde o fator
// compõe as provisões (13º+férias) e os encargos SOBRE a base com provisões:
//   fator = (1 + 13º + férias) × (1 + encargos do regime)
//   encargos LP/Real = FGTS + INSS patronal + RAT×FAP + Terceiros ; Simples = só FGTS (CPP no DAS).
const regimeSimples = (regime: RegimeId) => regime === 'simples_puro' || regime === 'simples_h_sem'
const encargosRegime = (regime: RegimeId, p: Premissas) =>
  regimeSimples(regime) ? p.fgts_pct : p.fgts_pct + p.patronal_pct + p.rat_pct * p.fap + p.terceiros_pct
const fatorFolha = (regime: RegimeId, p: Premissas) => (1 + p.decimo_pct + p.ferias_pct) * (1 + encargosRegime(regime, p))

export interface ResumoFolha {
  salario: number; decimo: number; ferias: number; baseProv: number
  fgts: number; inss: number; rat: number; terceiros: number
  beneficio: number; custoSimples: number; custoLpReal: number
}
/* Decompõe o custo da folha (provisões + encargos s/ base + benefícios) para a tela.
 * Modelo da planilha "Custo Folha Produção LP x Simples". Benefícios sem encargos. */
export function resumoFolha(salario: number, beneficio: number, p: Premissas): ResumoFolha {
  const decimo = salario * p.decimo_pct, ferias = salario * p.ferias_pct
  const baseProv = salario + decimo + ferias
  const fgts = baseProv * p.fgts_pct, inss = baseProv * p.patronal_pct, rat = baseProv * p.rat_pct * p.fap, terceiros = baseProv * p.terceiros_pct
  const custoSimples = baseProv + fgts + beneficio
  const custoLpReal = baseProv + fgts + inss + rat + terceiros + beneficio
  return { salario, decimo, ferias, baseProv, fgts, inss, rat, terceiros, beneficio, custoSimples, custoLpReal }
}

// CBS/IBS "por fora" absorvido como dedução: nos cenários SEM repasse da reforma
// (a empresa não embute no preço, então come o imposto).
const cbsAbsorvidoMes = (regime: RegimeId, rec: number, p: Premissas) =>
  regime === 'simples_h_sem' || regime === 'lp_sem' ? (rec / (1 + p.repasse_cbs_ibs)) * p.repasse_cbs_ibs : 0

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
  receita: number; impostos: number; cbsAbsorvido: number; cargaTrib: number
  receitaLiquida: number; lucroBruto: number; margemBruta: number
  ebitda: number; margemEbitda: number
  resultado: number; margem: number
}
export interface Cenario { regime: Regime; linhas: LinhaDRE[]; resumo: ResumoCenario }

/* Fase B — CBS/IBS LÍQUIDO oficial (débito−crédito) do ano, vindo do endpoint
 * /api/tributos (motor oficial da Receita Federal). Quando informado, substitui a
 * aproximação da premissa `repasse_cbs_ibs` (alíquota efetiva 2027) nos cenários de REFORMA (só eles). */
export interface TributoOficialReforma { liquidoAnual: number }

/* Monta a DRE completa de um regime a partir da base + premissas.
 * `oficial` (opcional): CBS/IBS líquido oficial p/ os regimes de reforma. */
export function calcularCenario(base: BaseOperacional, p: Premissas, regime: RegimeId, oficial?: TributoOficialReforma | null): Cenario {
  const receita = base.receita
  const comissoes = mul(receita, p.comissao_pct)
  const mp = mul(receita, p.mp_pct)
  // Folha: custo = salário × (1 + encargos comuns + patronal do regime). Roteada por destino:
  // folhaCusto entra no CMV (Pessoal Direto); folhaDespesa entra em Despesas G&A (SG&A).
  const folhaFator = fatorFolha(regime, p)
  // custo de pessoal = salário × fator (provisões + encargos por regime) + benefícios (valor direto, sem encargo)
  const folhaCusto = base.folhaCusto.map((s, i) => s * folhaFator + base.beneficioCusto[i])
  const folhaDespesa = base.folhaDespesa.map((s, i) => s * folhaFator + base.beneficioDespesa[i])
  const cmv = add(add(mp, folhaCusto), base.outrosCustos)
  const despesasGA = add(base.despesasGA, folhaDespesa)

  // CBS/IBS absorvido (reforma, sem repasse). Default: aproximação da premissa.
  // Fase B (swap cirúrgico): se vier `oficial` e o regime for de reforma, usa o
  // LÍQUIDO oficial rateado por mês proporcional à receita (motor oficial é linear
  // na base) e o crédito aproximado sai da linha "Impostos" (flag em impostosMes).
  const ehReforma = REGIMES.find((r) => r.id === regime)?.reforma ?? false
  const usaOficial = !!oficial && ehReforma
  const receitaAnualBruta = soma(receita)
  const cbsAbs = usaOficial
    ? receita.map((r) => (receitaAnualBruta > 0 ? oficial!.liquidoAnual * (r / receitaAnualBruta) : 0))
    : receita.map((r) => cbsAbsorvidoMes(regime, r, p))

  const impostos = receita.map((rec, i) => {
    if (regime !== 'lucro_real') return impostosMes(regime, rec, mp[i], p, usaOficial)
    // Lucro Real: tributa o LUCRO EFETIVO (não a presunção). PIS/COFINS não-cumulativo
    // com crédito sobre a MP; IRPJ/CSLL sobre o lucro antes do IR (depende da DRE inteira).
    const pisCofins = p.pis_cofins_real * (rec - mp[i])
    const icms = rec * p.icms_pct - mp[i] * p.icms_pct
    const lucroAntesIR = rec - comissoes[i] - base.devolucoes[i] - pisCofins - icms - cmv[i] - despesasGA[i] - base.financeiro[i]
    const baseIR = Math.max(lucroAntesIR, 0)
    const irpj = baseIR * p.irpj_pct + Math.max(baseIR - p.irpj_adicional_teto, 0) * p.irpj_adicional_pct
    return pisCofins + icms + irpj + baseIR * p.csll_pct
  })

  const deducoes = add(add(comissoes, base.devolucoes), impostos)
  const receitaLiq = sub(sub(receita, deducoes), cbsAbs)
  const lucroBruto = sub(receitaLiq, cmv)
  const ebitda = sub(lucroBruto, despesasGA)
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
    L('folha_direta', 'Pessoal Direto (Fábrica)', 'calc', 1, folhaCusto),
    L('outros_custos', 'Outros custos diretos', 'input', 1, base.outrosCustos),
    L('cmv', 'Custos Diretos — CMV', 'subtotal', 0, cmv, true),
    L('lucro_bruto', 'Lucro Bruto', 'subtotal', 0, lucroBruto, true),
    L('despesas_ga', 'Despesas Gerais e Administrativas', 'input', 0, despesasGA, true),
    L('ebitda', 'EBITDA', 'resultado', 0, ebitda, true),
    L('financeiro', 'Resultado Financeiro', 'input', 0, base.financeiro),
    L('capex', 'Máquinas e Equipamentos (CAPEX)', 'input', 0, base.capex),
    L('resultado', 'Resultado', 'resultado', 0, resultado, true),
  ]

  const receitaAnual = soma(receita)
  const resultadoAnual = soma(resultado)
  // Carga tributária = carga TOTAL sobre a receita: linha "Impostos" (ICMS/Simples/
  // IRPJ…) + o CBS/IBS absorvido (que mora em linha separada da DRE). Sem somar o
  // absorvido, os cenários de reforma pareciam ter a MENOR carga tendo o PIOR
  // resultado. cbsAbs é 0 nos regimes não-reforma, então eles não mudam.
  const cbsAbsAnual = soma(cbsAbs)
  const resumo: ResumoCenario = {
    receita: receitaAnual,
    impostos: soma(impostos),
    cbsAbsorvido: cbsAbsAnual,
    cargaTrib: receitaAnual !== 0 ? (soma(impostos) + cbsAbsAnual) / receitaAnual : 0,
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

/* Todos os cenários de uma vez (para o Comparativo), já ordenados por Resultado.
 * `oficial` (opcional) alimenta o CBS/IBS líquido oficial nos cenários de reforma. */
export function calcularTodos(base: BaseOperacional, p: Premissas, oficial?: TributoOficialReforma | null): Cenario[] {
  return REGIMES.map((r) => calcularCenario(base, p, r.id, oficial)).sort((a, b) => b.resumo.resultado - a.resumo.resultado)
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
    case 'lucro_real':
      return {
        resumo: 'Lucro Real: tributa o LUCRO EFETIVO (não a presunção). PIS/COFINS no regime não-cumulativo (com crédito sobre insumos), e IRPJ/CSLL sobre o lucro contábil antes do IR.',
        itens: [
          { imposto: 'PIS/COFINS (não-cumulativo)', descricao: `${pc(p.pis_cofins_real)} sobre a receita, creditando ${pc(p.pis_cofins_real)} sobre a matéria-prima.` },
          icms,
          { imposto: 'IRPJ', descricao: `${pc(p.irpj_pct)} sobre o lucro antes do IR, mais adicional de ${pc(p.irpj_adicional_pct)} sobre o que exceder ${rs(p.irpj_adicional_teto)}/mês.` },
          { imposto: 'CSLL', descricao: `${pc(p.csll_pct)} sobre o lucro antes do IR.` },
        ],
        nota: 'Diferente dos demais, aqui o IRPJ/CSLL dependem do lucro efetivo — então despesas, folha e resultado financeiro impactam diretamente o imposto.',
      }
    case 'simples_puro':
      return {
        resumo: 'Simples Nacional "puro": um único imposto (DAS) com alíquota efetiva pela faixa de faturamento, somado ao ICMS.',
        itens: [das(false, false), icms],
      }
    case 'simples_h_sem':
      return {
        resumo: 'Simples Híbrido na fase da reforma (sem repasse): a parcela de CBS/IBS sai do DAS e a empresa NÃO embute o imposto no preço — absorve o CBS/IBS, tomando crédito sobre a matéria-prima.',
        itens: [das(true, true), { ...icms, descricao: `${pc(p.icms_pct)} sobre a receita desinflada, abatendo crédito de ${pc(p.icms_pct)} sobre a matéria-prima.` }, creditoCbs],
        nota: 'Por não repassar, o CBS/IBS é absorvido como dedução e reduz a Receita Líquida (e a margem).',
      }
    case 'lp_sem':
      return {
        resumo: 'Lucro Presumido pós-reforma (sem repasse): sai o PIS/COFINS (substituído pelo CBS/IBS) e entra o crédito de CBS/IBS sobre a matéria-prima. A empresa absorve o CBS/IBS (não repassa ao preço). IRPJ, CSLL e ICMS seguem a lógica do Presumido.',
        itens: [{ ...icms, descricao: `${pc(p.icms_pct)} sobre a receita desinflada, abatendo crédito de ${pc(p.icms_pct)} sobre a matéria-prima.` }, irpj, csll, creditoCbs],
        nota: 'Construído por analogia ao Simples Híbrido sem repasse (não havia este cenário na planilha) — vale conferir o número.',
      }
  }
}
