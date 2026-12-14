/* ==================================================================== *
 *  Orçamento — PARSER da planilha de budget (aba "DRE" base) → base
 *  operacional + premissas, para semear uma versão orçamentária.
 *
 *  Lê SÓ os valores MENSAIS (colunas C..N = Jan..Dez) e recalcula os
 *  agregados — os totais anuais (coluna O) da planilha têm drift manual
 *  (ex.: CAPEX anual 9.000 ≠ soma dos meses 14.000). A tributação não é
 *  lida daqui: é recalculada pelo motor (orcamentoMotor) a partir das
 *  premissas. Linhas localizadas por RÓTULO (coluna B), nunca por índice.
 * ==================================================================== */
import type { BaseOperacional, Premissas, Vetor12 } from './orcamentoMotor'
import { PREMISSAS_PADRAO, zero12 } from './orcamentoMotor'

export interface ResultadoImport {
  base: BaseOperacional
  premissas: Premissas
  receitaAnual: number
}

const COL_JAN = 2 // coluna C (A=0, B=1, C=2)
const normHeader = (h: unknown) => (h ?? '').toString().toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim()
const num = (v: unknown): number => {
  if (typeof v === 'number') return v
  const t = (v ?? '').toString().trim().replace(/\s|R\$/g, '').replace(/\./g, '').replace(',', '.')
  const n = parseFloat(t)
  return isNaN(n) ? 0 : n
}

export async function parseOrcamentoFile(file: File): Promise<ResultadoImport> {
  const XLSX = await import('xlsx')
  const wb = XLSX.read(new Uint8Array(await file.arrayBuffer()), { type: 'array' })

  // Aba-base "DRE" (fallback: a primeira aba cujo nome contenha "DRE" sem outro sufixo).
  const nome = wb.SheetNames.find((s) => normHeader(s) === 'DRE')
    ?? wb.SheetNames.find((s) => normHeader(s).startsWith('DRE'))
  if (!nome) throw new Error('não encontrei a aba "DRE" (base) na planilha.')
  const aoa = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[nome], { header: 1, raw: true, defval: '' })

  // Lê os 12 meses (C..N) da PRIMEIRA linha cujo rótulo (col B) casa com o predicado.
  const linha = (pred: (label: string) => boolean, apartirDe = 0): Vetor12 | null => {
    for (let r = apartirDe; r < aoa.length; r++) {
      const label = normHeader((aoa[r] as unknown[])[1])
      if (label && pred(label)) {
        const row = aoa[r] as unknown[]
        return Array.from({ length: 12 }, (_, i) => num(row[COL_JAN + i]))
      }
    }
    return null
  }
  const exige = (v: Vetor12 | null, oque: string): Vetor12 => {
    if (!v) throw new Error(`não encontrei a linha "${oque}" na aba DRE. Confira se é a planilha de budget correta.`)
    return v
  }

  const receita = exige(linha((l) => l === 'RECEITAS'), 'Receitas')
  const devolucoes = linha((l) => l.includes('DEVOLUC')) ?? zero12()
  const mpBase = linha((l) => l.includes('MP E EMBALAGEM')) ?? zero12()
  const pessoalBase = linha((l) => l.startsWith('PESSOAL DIRETO')) ?? zero12()
  const cmvTotal = linha((l) => l.includes('CUSTOS DIRETOS')) ?? zero12()
  const lucroBruto = exige(linha((l) => l === 'LUCRO BRUTO'), 'Lucro Bruto')
  const ebitda = exige(linha((l) => l === 'EBITDA'), 'EBITDA')
  const financeiro = linha((l) => l.includes('RESULTADO FINANCEIRO')) ?? zero12()
  const capex = linha((l) => l.includes('MAQUINAS E EQUIPAMENTOS')) ?? zero12()

  // Agregados independentes de regime (recalculados dos meses):
  //  - Despesas G&A  = Lucro Bruto − EBITDA  (evita o rótulo duplicado de G&A)
  //  - Outros custos = CMV total − MP − Pessoal Direto (base)
  const despesasGA = lucroBruto.map((v, i) => v - ebitda[i])
  const outrosCustos = cmvTotal.map((v, i) => v - mpBase[i] - pessoalBase[i])

  const base: BaseOperacional = { receita, devolucoes, outrosCustos, despesasGA, financeiro, capex }
  // Premissas: os percentuais são constantes conhecidas (validadas) → defaults.
  const premissas: Premissas = { ...PREMISSAS_PADRAO }
  return { base, premissas, receitaAnual: receita.reduce((s, x) => s + x, 0) }
}
