import { useState, type ReactNode } from 'react'
import { FluxoCaixa } from './FluxoCaixa'
import { Indicadores } from './Indicadores'
import { RealOrcado } from './RealOrcado'
import { BarraModulo } from '../../components/BarraModulo'

// Sub-aba opt-in (só para quem tem base orçada): VITE_FLUXO_REAL_ORCADO=1
const TEM_REAL_ORCADO = (import.meta.env.VITE_FLUXO_REAL_ORCADO as string | undefined)?.trim() === '1'

/* ================================================================== *
 *  Hub do Fluxo de Caixa: agrupa o Demonstrativo e os Indicadores
 *  ESPECÍFICOS do fluxo de caixa numa mesma aba, com sub-abas. Deixa
 *  claro que aqueles indicadores são do fluxo de caixa (e abre o padrão
 *  para DRE, Rentabilidade etc. terem seus próprios indicadores depois).
 * ================================================================== */

type Aba = 'demonstrativo' | 'indicadores' | 'realorcado'

export function FluxoCaixaHub() {
  const [aba, setAba] = useState<Aba>('demonstrativo')
  const abas = (
    <div className="inline-flex items-center gap-1 rounded-xl border border-line bg-surface p-0.5 shadow-card">
      <SubTab ativo={aba === 'demonstrativo'} onClick={() => setAba('demonstrativo')}>
        <IconFluxo />
        Demonstrativo
      </SubTab>
      <SubTab ativo={aba === 'indicadores'} onClick={() => setAba('indicadores')}>
        <IconGrafico />
        Indicadores
      </SubTab>
      {TEM_REAL_ORCADO && (
        <SubTab ativo={aba === 'realorcado'} onClick={() => setAba('realorcado')}>
          <IconBalanca />
          Real × Orçado
        </SubTab>
      )}
    </div>
  )
  return (
    <BarraModulo left={abas}>
      {aba === 'demonstrativo' ? <FluxoCaixa /> : aba === 'realorcado' && TEM_REAL_ORCADO ? <RealOrcado /> : <Indicadores />}
    </BarraModulo>
  )
}

function SubTab({ ativo, onClick, children }: { ativo: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={ativo}
      className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-1.5 text-[13px] font-bold transition ${
        ativo ? 'bg-ink text-white shadow-brand' : 'text-muted hover:bg-paper hover:text-ink'
      }`}
    >
      {children}
    </button>
  )
}

function IconFluxo() {
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 6h18M3 12h18M3 18h18" />
    </svg>
  )
}
function IconGrafico() {
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 3v18h18" />
      <path d="M7 14l3-3 3 3 5-6" />
    </svg>
  )
}
function IconBalanca() {
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 3v18M7 21h10M3 7h18M3 7l3 6H0l3-6Zm18 0l3 6h-6l3-6Z" />
    </svg>
  )
}
