import { createContext, useContext, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

/**
 * Barra de topo do módulo: UMA única linha que junta, à esquerda, o conteúdo de
 * contexto (título da página ou as abas do hub) e, à direita, as ações do módulo
 * (ex.: o botão "Opções"). Elimina a linha extra que existia só para o botão,
 * devolvendo altura para os gráficos.
 *
 * As páginas empurram suas ações para a barra com <AcoesModulo> (via portal),
 * então o botão mora onde faz sentido visualmente sem precisar que o pai conheça
 * o estado de filtros/painel do filho.
 */

const SlotCtx = createContext<HTMLElement | null>(null)

export function BarraModulo({ left, children }: { left?: ReactNode; children: ReactNode }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null)
  return (
    <SlotCtx.Provider value={slot}>
      <div className="flex flex-col gap-2">
        <div className="flex min-h-9 flex-none items-center gap-2">
          {left}
          <div ref={setSlot} className="ml-auto flex items-center gap-2" />
        </div>
        {children}
      </div>
    </SlotCtx.Provider>
  )
}

/**
 * Renderiza as ações do módulo na BarraModulo (via portal para o slot da direita).
 * Fora de uma BarraModulo, cai num fallback inline alinhado à direita — assim as
 * páginas funcionam mesmo sem a barra (compatível com o rollout gradual).
 */
export function AcoesModulo({ children }: { children: ReactNode }) {
  const slot = useContext(SlotCtx)
  if (slot) return createPortal(children, slot)
  return <div className="flex flex-none items-center justify-end gap-2">{children}</div>
}
