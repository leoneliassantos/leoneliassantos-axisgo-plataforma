/**
 * Orçamento (FP&A) — Simulador tributário OFICIAL da Reforma (CBS/IBS/IS).
 *
 * Cartão opt-in (só Kanudos, via VITE_ORC_TRIBUTOS_REFORMA=1) que chama o
 * endpoint serverless /api/tributos (motor oficial da Receita Federal) e mostra
 * o tributo sobre o consumo da receita orçada, por família de produto (de-para
 * em fin_tributos_depara). Fase A: prova de ponta a ponta. Validar antes de usar.
 */
import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../../lib/supabase'

type Depara = { id: number; familia: string; descricao: string | null; ncm: string; cst: string; cclasstrib: string }
type Config = { municipio_ibge: string; uf: string }
type ItemResp = {
  familia: string | null; base: number
  cbs: { pct: number; valor: number }
  ibsUf: { pct: number; valor: number }
  ibsMun: { pct: number; valor: number }
  totalTributos: number; memoria: string | null
}
type Resp = { ok: boolean; erro?: string; dhFatoGerador?: string; itens?: ItemResp[]; total?: { base: number; cbs: number; ibs: number; tributos: number } }

const reais = (n: number) => (Number.isFinite(n) ? n : 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
const pct = (n: number) => `${(Number.isFinite(n) ? n : 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`

export default function TributosOficial({ receitaAnual }: { receitaAnual: number }) {
  const [depara, setDepara] = useState<Depara[]>([])
  const [cfg, setCfg] = useState<Config | null>(null)
  const [familiaId, setFamiliaId] = useState<number | null>(null)
  const [cenario, setCenario] = useState<'plena' | 'piloto'>('plena')
  const [cbsNom, setCbsNom] = useState('10.4')  // alíquota EFETIVA da reforma 2027 (CBS carrega o total; IBS 0)
  const [ibsNom, setIbsNom] = useState('0')
  const [res, setRes] = useState<Resp | null>(null)
  const [erro, setErro] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [carregando, setCarregando] = useState(true)

  useEffect(() => {
    let vivo = true
    ;(async () => {
      if (!supabase) { setCarregando(false); return }
      const [d, c] = await Promise.all([
        supabase.from('fin_tributos_depara').select('id, familia, descricao, ncm, cst, cclasstrib').eq('ativo', true).order('ordem'),
        supabase.from('fin_tributos_config').select('municipio_ibge, uf').eq('id', 1).maybeSingle(),
      ])
      if (!vivo) return
      const rows = (d.data ?? []) as Depara[]
      setDepara(rows)
      setFamiliaId((prev) => prev ?? (rows[0]?.id ?? null))
      setCfg((c.data as Config) ?? null)
      setCarregando(false)
    })()
    return () => { vivo = false }
  }, [])

  const calcular = useCallback(async () => {
    const fam = depara.find((f) => f.id === familiaId)
    if (!fam) { setErro('Cadastre ao menos uma família fiscal (rode fin-tributos-depara.sql).'); return }
    setLoading(true); setErro(null); setRes(null)
    try {
      const body: Record<string, unknown> = {
        municipio: cfg ? Number(cfg.municipio_ibge) : 3525102,
        uf: cfg?.uf ?? 'SP',
        itens: [{ familia: fam.familia, base: receitaAnual, ncm: fam.ncm, cst: fam.cst, cClassTrib: fam.cclasstrib }],
      }
      if (cenario === 'plena') {
        body.dhFatoGerador = '2027-06-15T12:00:00-03:00'
        body.aliquotasNominais = { cbs: Number(cbsNom) || 0, ibsEstadual: Number(ibsNom) || 0, ibsMunicipal: 0 }
      }
      const r = (await fetch('/api/tributos', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      }).then((x) => x.json())) as Resp
      if (!r.ok) { setErro(r.erro || 'Falha no cálculo.'); } else { setRes(r) }
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Não consegui falar com o motor de cálculo.')
    } finally {
      setLoading(false)
    }
  }, [depara, familiaId, cfg, receitaAnual, cenario, cbsNom, ibsNom])

  const it = res?.itens?.[0]
  const tot = res?.total
  const efetiva = tot && tot.base > 0 ? (tot.tributos / tot.base) * 100 : 0

  if (!supabase) return null

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-line bg-surface p-4 shadow-card">
      <div className="flex flex-wrap items-center gap-2">
        <span className="grid h-7 w-7 place-items-center rounded-lg bg-ink text-[13px] font-bold text-white">∑</span>
        <div className="mr-auto">
          <div className="text-[14px] font-bold text-ink">Simulador tributário oficial — Reforma (CBS/IBS/IS)</div>
          <div className="text-[11px] text-muted">Motor oficial da Receita Federal (LC 214/2025) sobre a receita orçada.</div>
        </div>
        <span className="rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-700">Beta · validar</span>
      </div>

      {carregando ? (
        <div className="py-4 text-[12px] text-muted">Carregando configuração fiscal…</div>
      ) : depara.length === 0 ? (
        <div className="rounded-lg border border-dashed border-line px-3 py-3 text-[12px] text-muted">
          Nenhuma família fiscal cadastrada. Rode <code>fin-tributos-depara.sql</code> no Supabase da Kanudos.
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1 text-[11px] font-semibold text-muted">
              Família de receita
              <select value={familiaId ?? ''} onChange={(e) => setFamiliaId(Number(e.target.value))}
                className="rounded-md border border-line bg-paper px-2 py-1.5 text-[12px] font-medium text-ink">
                {depara.map((f) => <option key={f.id} value={f.id}>{f.familia} (NCM {f.ncm})</option>)}
              </select>
            </label>

            <label className="flex flex-col gap-1 text-[11px] font-semibold text-muted">
              Cenário
              <select value={cenario} onChange={(e) => setCenario(e.target.value as 'plena' | 'piloto')}
                className="rounded-md border border-line bg-paper px-2 py-1.5 text-[12px] font-medium text-ink">
                <option value="plena">Reforma plena (2027+)</option>
                <option value="piloto">Fase piloto (2026)</option>
              </select>
            </label>

            {cenario === 'plena' && (
              <>
                <label className="flex flex-col gap-1 text-[11px] font-semibold text-muted">
                  CBS nominal %
                  <input value={cbsNom} onChange={(e) => setCbsNom(e.target.value)} inputMode="decimal"
                    className="w-20 rounded-md border border-line bg-paper px-2 py-1.5 text-[12px] tabular-nums text-ink" />
                </label>
                <label className="flex flex-col gap-1 text-[11px] font-semibold text-muted">
                  IBS nominal %
                  <input value={ibsNom} onChange={(e) => setIbsNom(e.target.value)} inputMode="decimal"
                    className="w-20 rounded-md border border-line bg-paper px-2 py-1.5 text-[12px] tabular-nums text-ink" />
                </label>
              </>
            )}

            <button onClick={calcular} disabled={loading || !(receitaAnual > 0)}
              className="rounded-lg bg-ink px-3 py-2 text-[12px] font-bold text-white shadow-brand transition hover:brightness-125 disabled:opacity-50">
              {loading ? 'Calculando…' : 'Calcular tributos'}
            </button>
          </div>

          <div className="text-[11px] text-muted">
            Base = receita bruta anual orçada <b className="text-ink tabular-nums">{reais(receitaAnual)}</b>
            {cfg && <> · município IBGE <b className="text-ink">{cfg.municipio_ibge}</b>/{cfg.uf}</>}
          </div>

          {erro && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-700">{erro}</div>
          )}

          {it && tot && (
            <>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {[
                  { k: 'CBS', pct: it.cbs.pct, v: it.cbs.valor },
                  { k: 'IBS (UF+Mun)', pct: it.ibsUf.pct + it.ibsMun.pct, v: it.ibsUf.valor + it.ibsMun.valor },
                  { k: 'Total tributos', pct: efetiva, v: tot.tributos, forte: true },
                  { k: 'Alíquota efetiva', pctOnly: efetiva },
                ].map((c) => (
                  <div key={c.k} className="rounded-lg border border-line bg-paper px-3 py-2">
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-muted">{c.k}</div>
                    {'pctOnly' in c ? (
                      <div className="text-[16px] font-bold tabular-nums text-ink">{pct(c.pctOnly as number)}</div>
                    ) : (
                      <>
                        <div className={`text-[15px] font-bold tabular-nums ${c.forte ? 'text-ink' : 'text-ink'}`}>{reais(c.v as number)}</div>
                        <div className="text-[10px] tabular-nums text-muted">{pct(c.pct as number)}</div>
                      </>
                    )}
                  </div>
                ))}
              </div>
              {it.memoria && (
                <p className="rounded-lg bg-paper px-3 py-2 text-[11px] leading-relaxed text-muted">
                  <b className="text-ink">Memória de cálculo (oficial):</b> {it.memoria}
                </p>
              )}
            </>
          )}

          <p className="text-[10.5px] leading-relaxed text-muted">
            ⚠️ <b>Fase A (prova de conceito).</b> Cálculo pelo motor oficial, mas a <b>classificação tributária</b> (cClassTrib)
            começa como “tributação integral” — se os produtos tiverem redução de alíquota para alimentos, confirme o código
            com o contador (muda o imposto). As alíquotas nominais da reforma plena são editáveis acima (padrão de referência,
            a confirmar). Considera 100% da receita na família selecionada.
          </p>
        </>
      )}
    </div>
  )
}
