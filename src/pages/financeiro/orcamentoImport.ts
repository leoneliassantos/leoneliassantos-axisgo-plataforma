/* ==================================================================== *
 *  Orçamento — PARSER da planilha de budget (aba "DRE" base) → DETALHE
 *  (contas conta a conta) + premissas, para semear uma versão.
 *
 *  Lê SÓ os valores MENSAIS (colunas C..N = Jan..Dez) — os totais anuais
 *  da planilha têm drift manual. A estrutura é reconhecida por RÓTULOS-âncora
 *  (template estável), não por índice de linha nem por fórmula (há contas-folha
 *  com fórmula de reajuste que não podem ser confundidas com subtotais).
 *  Subtotais e linhas calculadas (Comissões, Impostos, MP, Receita Líquida,
 *  EBITDA…) NÃO são importados — o motor recalcula. A folha é semeada (a aba
 *  base vem com Pessoal Direto zerado).
 * ==================================================================== */
import type { Premissas } from './orcamentoMotor'
import { PREMISSAS_PADRAO, FOLHA_SALARIO_PADRAO } from './orcamentoMotor'

export interface LinhaImport {
  bloco: string; grupo: string | null; linha_chave: string; label: string; ordem: number; mes: number; valor: number
}
export interface ResultadoImport {
  linhas: LinhaImport[]
  premissas: Premissas
  receitaAnual: number
  nContas: number
}

const COL_JAN = 2
const normHeader = (h: unknown) => (h ?? '').toString().toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim()
const slug = (s: string) => normHeader(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'conta'
const num = (v: unknown): number => {
  if (typeof v === 'number') return v
  const t = (v ?? '').toString().trim().replace(/\s|R\$/g, '').replace(/\./g, '').replace(',', '.')
  const n = parseFloat(t)
  return isNaN(n) ? 0 : n
}

// Subtotais / linhas calculadas que o motor recompõe (não importar).
const SKIP = new Set([
  'DEDUCOES', 'COMISSOES', 'IMPOSTOS', 'RECEITA LIQUIDA', 'MP E EMBALAGEM', 'LUCRO BRUTO', 'EBITDA',
  'MARGEM DO RESULTADO', 'CBS/IBS DESTACADOS NA NOTA (POR FORA)', 'PESSOAL DIRETO (FABRICA) 13 FUNCIONARIOS',
])
// Cabeçalhos de grupo dentro de Despesas G&A.
const GROUPS = new Set([
  'DESPESAS COM PESSOAL', 'SERVICOS PRESTADOS', 'COMERCIAL E MARKETING', 'MATERIAL DE CONSUMO',
  'OCUPACAO', 'MANUTENCAO DE VEICULOS', 'TAXAS E EMOLUMENTOS',
])

export async function parseOrcamentoFile(file: File): Promise<ResultadoImport> {
  const XLSX = await import('xlsx')
  const wb = XLSX.read(new Uint8Array(await file.arrayBuffer()), { type: 'array' })
  const nome = wb.SheetNames.find((s) => normHeader(s) === 'DRE') ?? wb.SheetNames.find((s) => normHeader(s).startsWith('DRE'))
  if (!nome) throw new Error('não encontrei a aba "DRE" (base) na planilha.')
  const aoa = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[nome], { header: 1, raw: true, defval: '' })

  const linhas: LinhaImport[] = []
  let bloco: string | null = null
  let grupo: string | null = null
  let ordem = 0
  let dgaSeen = false
  const gruposSeen = new Set<string>()
  const usadas = new Set<string>()

  const push = (b: string, g: string | null, label: string, row: unknown[]) => {
    let chave = slug(label)
    while (usadas.has(chave)) chave = `${chave}-${ordem}`
    usadas.add(chave)
    const o = ordem++
    for (let i = 0; i < 12; i++) linhas.push({ bloco: b, grupo: g, linha_chave: chave, label, ordem: o, mes: i + 1, valor: num(row[COL_JAN + i]) })
  }

  for (const row of aoa) {
    const label = ((row as unknown[])[1] ?? '').toString().trim()
    if (!label) continue
    const n = normHeader(label)
    if (n === 'RECEITAS') { bloco = 'receita'; grupo = null; push('receita', null, label, row as unknown[]); continue }
    if (n.startsWith('DEVOLUC')) { push('deducao', null, label, row as unknown[]); continue }
    if (n === 'CUSTOS DIRETOS - CMV') { bloco = 'custo'; grupo = 'Custos diretos'; continue }
    if (n === 'DESPESAS GERAIS E ADMINISTRATIVAS') {
      if (!dgaSeen) { bloco = 'despesa'; grupo = null; dgaSeen = true } else { grupo = 'Despesas Gerais e Administrativas' }
      continue
    }
    if (n === 'RESULTADO FINANCEIRO') { bloco = 'financeiro'; grupo = 'Financeiro'; continue }
    if (n === 'MAQUINAS E EQUIPAMENTOS') { bloco = 'capex'; grupo = 'Investimentos'; continue }
    if (n === 'RESULTADO') break
    if (SKIP.has(n)) continue
    if (GROUPS.has(n) && !gruposSeen.has(n)) { gruposSeen.add(n); grupo = label; continue }
    if (bloco) push(bloco, grupo, label, row as unknown[])
  }

  if (!linhas.some((l) => l.bloco === 'receita')) throw new Error('não encontrei a linha "Receitas" na aba DRE. Confira se é a planilha de budget correta.')

  // Folha: a aba base vem zerada. Semeia UM salário de exemplo (bloco folha guarda SALÁRIOS;
  // os encargos são calculados pelo motor). O Leon substitui pelas pessoas reais na tela.
  // grupo guarda o DESTINO da folha: 'custo' (CMV/fábrica) ou 'despesa' (SG&A).
  const o = ordem++
  for (let i = 0; i < 12; i++) linhas.push({ bloco: 'folha', grupo: 'custo', linha_chave: 'pessoal-direto-fabrica', label: 'Pessoal Direto (Fábrica) — substituir pelas pessoas', ordem: o, mes: i + 1, valor: FOLHA_SALARIO_PADRAO })

  const receitaAnual = linhas.filter((l) => l.bloco === 'receita').reduce((s, l) => s + l.valor, 0)
  const nContas = new Set(linhas.map((l) => l.linha_chave)).size
  return { linhas, premissas: { ...PREMISSAS_PADRAO }, receitaAnual, nContas }
}
