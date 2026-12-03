import { useEffect, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

/**
 * Painel lateral ("slide-over" à direita) que reúne, num só lugar, tudo que
 * antes ficava espalhado na toolbar: filtros, upload de bases e guia. Aberto
 * por um único botão "Opções", libera a largura da tela para os gráficos.
 *
 * Padrão do Core (ver memory `leon-modais-sem-fechar-fora`): fecha SÓ pelo
 * X do cabeçalho ou pelo botão "Fechar" — nunca ao clicar no fundo nem no Esc.
 */

/** Botão que abre o painel. Mostra um badge com a quantidade de filtros ativos. */
export function BotaoOpcoes({
  onClick,
  ativos = 0,
  label = 'Opções',
  className = '',
}: {
  onClick: () => void
  /** Nº de filtros ativos — vira um badge; 0 esconde o badge. */
  ativos?: number
  label?: string
  className?: string
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      className={`inline-flex items-center gap-2 rounded-lg border border-line bg-surface px-4 py-2.5 text-[13px] font-bold text-ink transition hover:bg-paper ${className}`}
    >
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        <path d="M4 6h16M7 6a2 2 0 104 0 2 2 0 00-4 0zM4 12h16M13 12a2 2 0 104 0 2 2 0 00-4 0zM4 18h16M9 18a2 2 0 104 0 2 2 0 00-4 0z" />
      </svg>
      {label}
      {ativos > 0 && (
        <span className="grid h-5 min-w-5 place-items-center rounded-full bg-brand px-1.5 text-[11px] font-bold text-white">
          {ativos}
        </span>
      )}
    </button>
  )
}

/** Título de uma seção dentro do painel (ex.: "Filtros", "Atualizar bases", "Guia"). */
export function SecaoPainel({ titulo, children }: { titulo: string; children: ReactNode }) {
  return (
    <section className="mb-5 last:mb-0">
      <p className="mb-2 text-[11px] font-bold uppercase tracking-wider text-muted">{titulo}</p>
      <div className="flex flex-col gap-2">{children}</div>
    </section>
  )
}

export function PainelOpcoes({
  aberto,
  onClose,
  titulo = 'Opções',
  children,
}: {
  aberto: boolean
  onClose: () => void
  titulo?: string
  children: ReactNode
}) {
  // Trava o scroll do fundo enquanto o painel está aberto.
  useEffect(() => {
    if (!aberto) return
    const anterior = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = anterior
    }
  }, [aberto])

  if (!aberto) return null

  return createPortal(
    <div className="fixed inset-0 z-[80]">
      {/* Fundo escurecido — de propósito NÃO fecha ao clicar (só o X/Fechar fecham). */}
      <div className="absolute inset-0 bg-black/30" aria-hidden />
      <aside
        role="dialog"
        aria-label={titulo}
        className="absolute right-0 top-0 bottom-0 flex w-[min(92vw,420px)] flex-col bg-surface shadow-brand"
      >
        <div className="flex flex-none items-center justify-between gap-4 border-b border-line px-5 py-4">
          <div className="flex items-center gap-2 font-semibold text-ink">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
              <path d="M4 6h16M7 6a2 2 0 104 0 2 2 0 00-4 0zM4 12h16M13 12a2 2 0 104 0 2 2 0 00-4 0zM4 18h16M9 18a2 2 0 104 0 2 2 0 00-4 0z" />
            </svg>
            {titulo}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar"
            className="shrink-0 rounded-md p-1.5 text-muted transition hover:bg-paper hover:text-ink"
          >
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor">
              <path d="M6 6l12 12M18 6L6 18" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>

        <div className="flex-none border-t border-line px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="w-full rounded-lg bg-ink px-4 py-2.5 text-sm font-semibold text-white transition hover:brightness-125"
          >
            Fechar
          </button>
        </div>
      </aside>
    </div>,
    document.body,
  )
}
