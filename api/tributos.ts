/**
 * AxisGo · Orçamento (FP&A) — endpoint serverless do SIMULADOR TRIBUTÁRIO oficial.
 *
 * Calcula CBS / IBS / IS pela Reforma (LC 214/2025) usando o pacote
 * `calculadora-rtc-core` (porte TypeScript do motor OFICIAL da Receita Federal,
 * MIT, com banco oficial embutido). Roda como função serverless no Vercel —
 * 100% dentro da stack da Kanudos (sem servidor/infra externa).
 *
 * FASE B: além do DÉBITO sobre a venda, calcula o CRÉDITO sobre os custos diretos
 * creditáveis (MP/insumos/embalagem/PJ — tudo EXCETO folha CLT, que não gera
 * crédito) e devolve o LÍQUIDO (débito − crédito). Esse líquido é o CBS/IBS que a
 * empresa absorve na reforma (sem repasse ao preço) — alimenta a DRE no lugar da
 * premissa aproximada de 11,3% (`repasse_cbs_ibs`).
 *
 * POST /api/tributos
 *   body: {
 *     municipio: number (IBGE),  uf: string,
 *     dhFatoGerador?: string (ISO),               // padrão: 2026 (fase piloto)
 *     aliquotasNominais?: { cbs, ibsEstadual, ibsMunicipal },  // exigido p/ fato gerador >= 2027
 *     itens:    [{ familia?, base: number, ncm, cst, cClassTrib }],  // DÉBITO (vendas)
 *     creditos?:[{ grupo?,  base: number, ncm, cst, cClassTrib }]    // CRÉDITO (custos creditáveis)
 *   }
 *   resposta: {
 *     ok, dhFatoGerador, municipio, uf,
 *     itens:[...],            // quebra do débito por item (retrocompatível)
 *     creditos:[...],         // quebra do crédito por item
 *     total:{                 // totais de DÉBITO (retrocompatível: base/cbs/ibs/tributos = débito)
 *       base, cbs, ibs, tributos,
 *       debito:{ base, cbs, ibs, total },
 *       credito:{ base, cbs, ibs, total },
 *       liquido:{ cbs, ibs, total },   // débito − crédito (piso 0 por componente)
 *     }
 *   } | { ok:false, erro }
 */
import { Calculadora } from 'calculadora-rtc-core'
import { createRequire } from 'node:module'
import path from 'node:path'

const require = createRequire(import.meta.url)
// o `exports` do pacote bloqueia subcaminhos; resolvo o main e subo até /db.
const DB_PATH = path.join(path.dirname(require.resolve('calculadora-rtc-core')), '..', 'db', 'calculadora.db')

let _calc: ReturnType<typeof Calculadora.create> | null = null
function engine() {
  if (!_calc) _calc = Calculadora.create(DB_PATH)
  return _calc
}

const num = (x: unknown, d = 0): number => {
  const n = Number(x)
  return Number.isFinite(n) ? n : d
}

type ParamsOperacao = {
  municipio: number
  uf: string
  dhFatoGerador: string
  aliq: { cbs: number; ibsEstadual: number; ibsMunicipal: number } | null
}

type ItemOut = {
  rotulo: string | null
  base: number
  cbs: { pct: number; valor: number }
  ibsUf: { pct: number; valor: number }
  ibsMun: { pct: number; valor: number }
  totalTributos: number
  memoria: string | null
}
type Totais = { base: number; cbs: number; ibs: number; tributos: number }

/* Roda o motor oficial sobre uma lista de itens (venda OU custo) e devolve a
 * quebra por item + os totais. `rotuloKey` escolhe de onde vem o rótulo
 * (familia p/ vendas, grupo p/ custos). */
function calcularLista(p: ParamsOperacao, itensIn: any[], rotuloKey: 'familia' | 'grupo'): { itens: ItemOut[]; total: Totais } {
  if (!itensIn.length) return { itens: [], total: { base: 0, cbs: 0, ibs: 0, tributos: 0 } }

  const itens = itensIn.map((it, i) => {
    const item: any = {
      numero: i + 1,
      ncm: String(it.ncm || '').replace(/\D/g, '') || null,
      cst: String(it.cst || '000'),
      cClassTrib: String(it.cClassTrib || '000001'),
      baseCalculo: num(it.base ?? it.baseCalculo, 0),
    }
    if (p.aliq) {
      item.aliquotasNominais = { cbs: p.aliq.cbs, ibsEstadual: p.aliq.ibsEstadual, ibsMunicipal: p.aliq.ibsMunicipal }
    }
    return item
  })

  const operacao = { id: 'orcamento-kanudos', versao: '1.0.0', dhFatoGerador: p.dhFatoGerador, municipio: p.municipio, uf: p.uf, tpDoc: 55, itens }
  const r: any = engine().calcularTributos(operacao)

  const out: ItemOut[] = (r?.objetos || []).map((o: any, i: number) => {
    const g = o?.tribCalc?.IBSCBS?.gIBSCBS || {}
    const cbs = num(g?.gCBS?.vCBS)
    const ibsUf = num(g?.gIBSUF?.vIBSUF)
    const ibsMun = num(g?.gIBSMun?.vIBSMun)
    const base = num(itensIn[i]?.base ?? itensIn[i]?.baseCalculo)
    return {
      rotulo: itensIn[i]?.[rotuloKey] ?? null,
      base,
      cbs: { pct: num(g?.gCBS?.pCBS), valor: cbs },
      ibsUf: { pct: num(g?.gIBSUF?.pIBSUF), valor: ibsUf },
      ibsMun: { pct: num(g?.gIBSMun?.pIBSMun), valor: ibsMun },
      totalTributos: cbs + ibsUf + ibsMun,
      memoria: g?.gCBS?.memoriaCalculo ?? null,
    }
  })

  const total = out.reduce(
    (a, x) => ({
      base: a.base + x.base,
      cbs: a.cbs + x.cbs.valor,
      ibs: a.ibs + x.ibsUf.valor + x.ibsMun.valor,
      tributos: a.tributos + x.totalTributos,
    }),
    { base: 0, cbs: 0, ibs: 0, tributos: 0 },
  )

  return { itens: out, total }
}

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') {
    res.status(405).json({ ok: false, erro: 'Use POST.' })
    return
  }
  try {
    const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {})
    const aliqIn = b.aliquotasNominais && typeof b.aliquotasNominais === 'object' ? b.aliquotasNominais : null
    const p: ParamsOperacao = {
      municipio: Number(b.municipio) || 3525102,
      uf: String(b.uf || 'SP'),
      dhFatoGerador: String(b.dhFatoGerador || '2026-06-15T12:00:00-03:00'),
      aliq: aliqIn ? { cbs: num(aliqIn.cbs), ibsEstadual: num(aliqIn.ibsEstadual), ibsMunicipal: num(aliqIn.ibsMunicipal) } : null,
    }

    const itensIn: any[] = Array.isArray(b.itens) ? b.itens : []
    const creditosIn: any[] = Array.isArray(b.creditos) ? b.creditos : []
    if (!itensIn.length) {
      res.status(400).json({ ok: false, erro: 'Informe ao menos um item em itens[].' })
      return
    }

    const deb = calcularLista(p, itensIn, 'familia')
    const cre = calcularLista(p, creditosIn, 'grupo')

    // Líquido absorvido = débito − crédito, com piso 0 por componente (crédito não
    // vira caixa; satura no débito). Isto é o CBS/IBS que a empresa come na reforma.
    const liqCbs = Math.max(deb.total.cbs - cre.total.cbs, 0)
    const liqIbs = Math.max(deb.total.ibs - cre.total.ibs, 0)

    res.status(200).json({
      ok: true,
      dhFatoGerador: p.dhFatoGerador,
      municipio: p.municipio,
      uf: p.uf,
      // `itens` mantém a forma antiga (campo `familia`) p/ não quebrar a tela da Fase A.
      itens: deb.itens.map((x) => ({ familia: x.rotulo, base: x.base, cbs: x.cbs, ibsUf: x.ibsUf, ibsMun: x.ibsMun, totalTributos: x.totalTributos, memoria: x.memoria })),
      creditos: cre.itens.map((x) => ({ grupo: x.rotulo, base: x.base, cbs: x.cbs, ibsUf: x.ibsUf, ibsMun: x.ibsMun, totalTributos: x.totalTributos, memoria: x.memoria })),
      total: {
        // retrocompatível: base/cbs/ibs/tributos = DÉBITO (o que a Fase A já lia).
        base: deb.total.base,
        cbs: deb.total.cbs,
        ibs: deb.total.ibs,
        tributos: deb.total.tributos,
        debito: { base: deb.total.base, cbs: deb.total.cbs, ibs: deb.total.ibs, total: deb.total.tributos },
        credito: { base: cre.total.base, cbs: cre.total.cbs, ibs: cre.total.ibs, total: cre.total.tributos },
        liquido: { cbs: liqCbs, ibs: liqIbs, total: liqCbs + liqIbs },
      },
    })
  } catch (e: any) {
    // Erros do motor (ex.: alíquotas nominais obrigatórias a partir de 2027)
    // voltam como ok:false p/ a tela mostrar a mensagem amigavelmente.
    res.status(200).json({ ok: false, erro: e?.message || String(e) })
  }
}
