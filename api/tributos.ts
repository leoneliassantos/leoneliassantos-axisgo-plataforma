/**
 * AxisGo · Orçamento (FP&A) — endpoint serverless do SIMULADOR TRIBUTÁRIO oficial.
 *
 * Calcula CBS / IBS / IS pela Reforma (LC 214/2025) usando o pacote
 * `calculadora-rtc-core` (porte TypeScript do motor OFICIAL da Receita Federal,
 * MIT, com banco oficial embutido). Roda como função serverless no Vercel —
 * 100% dentro da stack da Kanudos (sem servidor/infra externa).
 *
 * POST /api/tributos
 *   body: {
 *     municipio: number (IBGE),  uf: string,
 *     dhFatoGerador?: string (ISO),               // padrão: 2026 (fase piloto)
 *     aliquotasNominais?: { cbs, ibsEstadual, ibsMunicipal },  // exigido p/ fato gerador >= 2027
 *     itens: [{ familia?, base: number, ncm, cst, cClassTrib }]
 *   }
 *   resposta: { ok, dhFatoGerador, municipio, uf, itens:[...], total:{...} } | { ok:false, erro }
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

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') {
    res.status(405).json({ ok: false, erro: 'Use POST.' })
    return
  }
  try {
    const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {})
    const municipio = Number(b.municipio) || 3525102
    const uf = String(b.uf || 'SP')
    const dhFatoGerador = String(b.dhFatoGerador || '2026-06-15T12:00:00-03:00')
    const aliq = b.aliquotasNominais && typeof b.aliquotasNominais === 'object' ? b.aliquotasNominais : null
    const itensIn: any[] = Array.isArray(b.itens) ? b.itens : []
    if (!itensIn.length) {
      res.status(400).json({ ok: false, erro: 'Informe ao menos um item em itens[].' })
      return
    }

    const itens = itensIn.map((it, i) => {
      const item: any = {
        numero: i + 1,
        ncm: String(it.ncm || '').replace(/\D/g, '') || null,
        cst: String(it.cst || '000'),
        cClassTrib: String(it.cClassTrib || '000001'),
        baseCalculo: num(it.base ?? it.baseCalculo, 0),
      }
      if (aliq) {
        item.aliquotasNominais = {
          cbs: num(aliq.cbs),
          ibsEstadual: num(aliq.ibsEstadual),
          ibsMunicipal: num(aliq.ibsMunicipal),
        }
      }
      return item
    })

    const operacao = { id: 'orcamento-kanudos', versao: '1.0.0', dhFatoGerador, municipio, uf, tpDoc: 55, itens }
    const r: any = engine().calcularTributos(operacao)

    const out = (r?.objetos || []).map((o: any, i: number) => {
      const g = o?.tribCalc?.IBSCBS?.gIBSCBS || {}
      const cbs = num(g?.gCBS?.vCBS)
      const ibsUf = num(g?.gIBSUF?.vIBSUF)
      const ibsMun = num(g?.gIBSMun?.vIBSMun)
      const base = num(itensIn[i]?.base ?? itensIn[i]?.baseCalculo)
      return {
        familia: itensIn[i]?.familia ?? null,
        base,
        cbs: { pct: num(g?.gCBS?.pCBS), valor: cbs },
        ibsUf: { pct: num(g?.gIBSUF?.pIBSUF), valor: ibsUf },
        ibsMun: { pct: num(g?.gIBSMun?.pIBSMun), valor: ibsMun },
        totalTributos: cbs + ibsUf + ibsMun,
        memoria: g?.gCBS?.memoriaCalculo ?? null,
      }
    })

    const total = out.reduce(
      (a: any, x: any) => ({
        base: a.base + x.base,
        cbs: a.cbs + x.cbs.valor,
        ibs: a.ibs + x.ibsUf.valor + x.ibsMun.valor,
        tributos: a.tributos + x.totalTributos,
      }),
      { base: 0, cbs: 0, ibs: 0, tributos: 0 },
    )

    res.status(200).json({ ok: true, dhFatoGerador, municipio, uf, itens: out, total })
  } catch (e: any) {
    // Erros do motor (ex.: alíquotas nominais obrigatórias a partir de 2027)
    // voltam como ok:false p/ a tela mostrar a mensagem amigavelmente.
    res.status(200).json({ ok: false, erro: e?.message || String(e) })
  }
}
