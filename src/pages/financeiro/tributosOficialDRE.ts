/**
 * Orçamento (FP&A) — Fase B: cálculo do CBS/IBS LÍQUIDO oficial (débito − crédito)
 * que alimenta a DRE dos regimes de reforma (substitui a aproximação de 11,3%).
 *
 * Carrega a config fiscal (município/UF + família fiscal de-para em
 * fin_tributos_config / fin_tributos_depara), monta a operação de VENDA (débito
 * sobre a receita bruta orçada) e os CUSTOS creditáveis (crédito), chama o
 * endpoint serverless /api/tributos (motor oficial da Receita Federal) e devolve
 * o líquido anual. O endpoint é linear na base, então o líquido anual é suficiente
 * para o motor ratear por mês (∝ receita) — ver calcularCenario.
 *
 * ⚠️ Premissas desta 1ª integração (a refinar nos passos 3 e 4):
 *  - DÉBITO: 100% da receita na família fiscal primária (passo 3 = split por mix;
 *    hoje imaterial pois as 3 famílias da Kanudos têm a mesma classificação/alíquota).
 *  - CRÉDITO: só a MATÉRIA-PRIMA/EMBALAGEM (mp_pct da receita), que é claramente
 *    creditável. Folha é toda CLT (não credita). "Outros custos diretos" ficam de
 *    fora até o passo 4 (marcador "gera crédito" por grupo) — conservador: não
 *    superestima crédito (logo não subestima imposto).
 *  - Cenário: reforma PLENA (fato gerador 2027) com alíquotas nominais de referência
 *    (8,8% CBS / 17,7% IBS) — editáveis no futuro; a confirmar com o contador.
 */
import { supabase } from '../../lib/supabase'

// Alíquotas nominais de referência da reforma plena (mesmas do cartão da Fase A).
export const ALIQ_CBS_PADRAO = 8.8
export const ALIQ_IBS_PADRAO = 17.7
const MUNICIPIO_PADRAO = 3525102 // Jandira/SP
const UF_PADRAO = 'SP'

export interface LiquidoOficial {
  ok: boolean
  erro?: string
  liquidoAnual: number        // CBS/IBS líquido (débito − crédito) do ano
  debitoAnual: number
  creditoAnual: number
  familia: string | null      // família fiscal usada no débito
  baseDebito: number          // receita bruta anual
  baseCredito: number         // base creditável (MP) anual
}

export interface ParamsLiquidoOficial {
  receitaBrutaAnual: number
  mpAnual: number             // matéria-prima/embalagem anual (base creditável)
  cbsNominal?: number
  ibsNominal?: number
}

/* Busca a família fiscal primária + a config de município/UF no Supabase. */
async function carregarConfigFiscal(): Promise<{
  municipio: number; uf: string
  familia: { familia: string; ncm: string; cst: string; cclasstrib: string } | null
}> {
  if (!supabase) return { municipio: MUNICIPIO_PADRAO, uf: UF_PADRAO, familia: null }
  const [d, c] = await Promise.all([
    supabase.from('fin_tributos_depara').select('familia, ncm, cst, cclasstrib').eq('ativo', true).order('ordem').limit(1),
    supabase.from('fin_tributos_config').select('municipio_ibge, uf').eq('id', 1).maybeSingle(),
  ])
  const fam = (d.data?.[0] as { familia: string; ncm: string; cst: string; cclasstrib: string } | undefined) ?? null
  const cfg = c.data as { municipio_ibge: string; uf: string } | null
  return {
    municipio: cfg ? Number(cfg.municipio_ibge) || MUNICIPIO_PADRAO : MUNICIPIO_PADRAO,
    uf: cfg?.uf || UF_PADRAO,
    familia: fam,
  }
}

/* Calcula o CBS/IBS líquido oficial (débito − crédito) do ano para a DRE. */
export async function carregarLiquidoOficialDRE(p: ParamsLiquidoOficial): Promise<LiquidoOficial> {
  const vazio: LiquidoOficial = { ok: false, liquidoAnual: 0, debitoAnual: 0, creditoAnual: 0, familia: null, baseDebito: 0, baseCredito: 0 }
  if (!(p.receitaBrutaAnual > 0)) return { ...vazio, erro: 'Sem receita orçada.' }
  try {
    const { municipio, uf, familia } = await carregarConfigFiscal()
    if (!familia) return { ...vazio, erro: 'Cadastre a família fiscal (rode fin-tributos-depara.sql).' }
    const item = { ncm: familia.ncm, cst: familia.cst, cClassTrib: familia.cclasstrib }
    const body = {
      municipio, uf,
      dhFatoGerador: '2027-06-15T12:00:00-03:00',
      aliquotasNominais: { cbs: p.cbsNominal ?? ALIQ_CBS_PADRAO, ibsEstadual: p.ibsNominal ?? ALIQ_IBS_PADRAO, ibsMunicipal: 0 },
      itens: [{ familia: familia.familia, base: p.receitaBrutaAnual, ...item }],
      creditos: p.mpAnual > 0 ? [{ grupo: 'MP e embalagem', base: p.mpAnual, ...item }] : [],
    }
    const r = await fetch('/api/tributos', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }).then((x) => x.json())
    if (!r?.ok) return { ...vazio, erro: r?.erro || 'Falha no cálculo oficial.' }
    const t = r.total || {}
    return {
      ok: true,
      liquidoAnual: Number(t.liquido?.total) || 0,
      debitoAnual: Number(t.debito?.total) || 0,
      creditoAnual: Number(t.credito?.total) || 0,
      familia: familia.familia,
      baseDebito: p.receitaBrutaAnual,
      baseCredito: p.mpAnual,
    }
  } catch (e) {
    return { ...vazio, erro: e instanceof Error ? e.message : 'Não consegui falar com o motor de cálculo.' }
  }
}
